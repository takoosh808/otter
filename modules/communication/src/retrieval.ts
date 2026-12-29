import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { Transaction } from "./database.js";
import type { Member } from "./contracts.js";
import {
  decision,
  type Decision,
  type KnowledgeCommand,
} from "./knowledge-contracts.js";

const vector = z.record(z.string(), z.number().finite());
type Vector = z.infer<typeof vector>;
const model = "word-trigram-v1";

function normalize(text: string): string[] {
  return (
    text
      .normalize("NFKC")
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}
function embedding(words: string[]): Vector {
  const features = new Map<string, number>();
  for (const word of new Set(words)) {
    features.set("word:" + word, 2);
    const padded = "^" + word + "$";
    for (let i = 0; i + 2 < padded.length; i++)
      features.set("tri:" + padded.slice(i, i + 3), 1);
  }
  const magnitude = Math.sqrt(
    [...features.values()].reduce((sum, v) => sum + v * v, 0),
  );
  return Object.fromEntries(
    [...features].map(([key, value]) => [key, value / magnitude]),
  );
}
function similarity(left: Vector, right: Vector) {
  return Object.entries(left).reduce(
    (score, [key, value]) => score + value * (right[key] ?? 0),
    0,
  );
}
function terms(record: Decision) {
  return normalize(
    [
      record.title,
      record.rationale,
      ...record.components,
      ...record.evidence,
      ...record.maintainers,
    ].join(" "),
  );
}
export function indexDecision(
  db: Transaction,
  version: number,
  record: Decision,
) {
  const words = terms(record);
  db.run(
    "INSERT INTO knowledge_fts(rowid,terms) VALUES(?,?)",
    version,
    words.join(" "),
  );
  db.run(
    "INSERT INTO knowledge_vectors VALUES(?,?,?)",
    version,
    model,
    JSON.stringify(embedding(words)),
  );
}
function fingerprint(data: unknown) {
  return createHash("sha256").update(JSON.stringify(data)).digest("hex");
}
function remember<T>(map: Map<string, T>, key: string, value: T) {
  if (map.size >= 128) {
    const oldest = map.keys().next();
    if (!oldest.done) map.delete(oldest.value);
  }
  map.set(key, value);
}
const rankings = new Map<string, string[]>();
const sessions = new Map<
  string,
  { scope: string; revisions: ReadonlyMap<string, number> }
>();
export function scopeOf(actor: Member) {
  return [actor.org, actor.project, actor.user];
}
export function search(db: Transaction, actor: Member, query: string) {
  const normalized = normalize(query);
  const identifier = normalized.length > 1 && !/\s/u.test(query);
  const phrase = normalized.join(" ");
  const words = [...new Set(normalized)];
  if (!words.length) return [];
  const scope = scopeOf(actor);
  const indexed =
    identifier &&
    decision.shape.id.safeParse(query).success &&
    words.length === normalized.length;
  const candidates = indexed
    ? undefined
    : db.all(
        "SELECT id,version FROM knowledge_visible WHERE org=? AND project=? AND viewer=? AND status='approved' ORDER BY version DESC",
        ...scope,
      );
  const key = candidates && fingerprint([scope, model, query, candidates]);
  let ranked = key ? rankings.get(key) : undefined;
  if (!ranked) {
    const matches = db.all(
      "SELECT k.version FROM knowledge_fts JOIN knowledge_visible k ON k.version=knowledge_fts.rowid WHERE k.org=? AND k.project=? AND k.viewer=? AND k.status='approved' AND knowledge_fts MATCH ?",
      ...scope,
      indexed
        ? '"' + phrase + '"'
        : words.map((word) => '"' + word + '"').join(" OR "),
    );
    const matched = new Set(matches.map((row) => row["version"]));
    const features = embedding(words);
    const visibleVectors =
      "SELECT k.version,k.data,v.model,v.features FROM knowledge_visible k JOIN knowledge_vectors v ON k.version=v.version WHERE k.org=? AND k.project=? AND k.viewer=? AND k.status='approved'";
    const rows = indexed
      ? db.all(
          `${visibleVectors} AND k.version IN (SELECT value FROM json_each(?) UNION ALL SELECT version FROM knowledge_visible WHERE org=? AND project=? AND viewer=? AND status='approved' AND id=?) ORDER BY k.version DESC`,
          ...scope,
          JSON.stringify([...matched]),
          ...scope,
          query,
        )
      : db.all(`${visibleVectors} ORDER BY k.version DESC`, ...scope);
    const scores = rows.map((row) => {
      const record = decision.parse(JSON.parse(String(row["data"])));
      if (record.id === query) return { id: record.id, score: 5 };
      const tokens = terms(record);
      if (
        identifier &&
        !(" " + tokens.join(" ") + " ").includes(" " + phrase + " ")
      )
        return { id: record.id, score: 0 };
      let encoded: Vector;
      if (row["model"] === model)
        encoded = vector.parse(JSON.parse(String(row["features"])));
      else {
        encoded = embedding(tokens);
        db.run(
          "UPDATE knowledge_vectors SET features=?,model=? WHERE version=?",
          JSON.stringify(encoded),
          model,
          row["version"] ?? null,
        );
      }
      const cosine = similarity(features, encoded);
      const exact = [
        record.id,
        record.title,
        ...record.components,
        ...record.evidence,
      ].some((value) => normalize(value).join("") === words.join(""));
      const hits = words.filter((word) => tokens.includes(word)).length;
      const score = exact
        ? 4
        : matched.has(row["version"])
          ? 1 + hits / words.length + cosine
          : cosine >= 0.3
            ? cosine
            : 0;
      return { id: record.id, score };
    });
    ranked = scores
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)
      .map((item) => item.id);
    if (key) remember(rankings, key, ranked);
  }
  return ranked.flatMap((id) => {
    const row = db.get(
      "SELECT data FROM knowledge_visible WHERE org=? AND project=? AND viewer=? AND status='approved' AND id=?",
      ...scope,
      id,
    );
    return row ? [decision.parse(JSON.parse(String(row["data"])))] : [];
  });
}
export function sync(
  db: Transaction,
  actor: Member,
  peers: ReadonlySet<string>,
  input: Extract<KnowledgeCommand, { op: "sync_knowledge" }>,
) {
  const scope = fingerprint([scopeOf(actor), [...peers].sort()]);
  const previous = input.session ? sessions.get(input.session) : undefined;
  const prior = previous?.scope === scope ? previous.revisions : undefined;
  const records = db
    .all(
      "SELECT id,revision,data FROM knowledge_visible WHERE org=? AND project=? AND viewer=? AND status='approved' ORDER BY version DESC",
      ...scopeOf(actor),
    )
    .map((row) => ({
      id: String(row["id"]),
      revision: Number(row["revision"]),
      data: row["data"],
    }));
  const current = new Map(records.map((d) => [d.id, d.revision]));
  const confirmed =
    input.retainedAll === true ||
    (input.retained !== undefined &&
      input.retained.length === prior?.size &&
      new Set(input.retained.map((ref) => ref.id)).size === prior.size &&
      input.retained.every((ref) => prior.get(ref.id) === ref.revision));
  const reset =
    !prior || !confirmed || [...prior.keys()].some((id) => !current.has(id));
  const session = randomUUID();
  const changed = reset
    ? records
    : records.filter((record) => prior?.get(record.id) !== record.revision);
  remember(sessions, session, {
    scope,
    revisions: prior && !reset && !changed.length ? prior : current,
  });
  return {
    session,
    reset,
    decisions: changed.map((record) =>
      decision.parse(JSON.parse(String(record.data))),
    ),
  };
}
