import { randomUUID } from "node:crypto";
import type { Transaction } from "./database.js";
import type { Member } from "./contracts.js";
import {
  decision,
  knowledgeCommand,
  knowledgeTools,
  type Decision,
  type KnowledgeCommand,
} from "./knowledge-contracts.js";
import { indexDecision, scopeOf, search, sync } from "./retrieval.js";

export { knowledgeSql } from "./knowledge-schema.js";
function requireAccess(ok: unknown): asserts ok {
  if (!ok) throw Error("Invalid, unauthorized or stale knowledge request");
}
const verification = {
  proposed: "evidence-backed",
  approved: "human-approved",
  rejected: "disputed",
  changes_requested: "disputed",
  superseded: "superseded",
} satisfies Record<Decision["status"], string>;

function save(db: Transaction, actor: Member, value: Decision, action: string) {
  const record = decision.parse(value);
  const scope = [actor.org, actor.project, record.id];
  const result = db.run(
    "INSERT INTO knowledge_versions(org,project,id,revision,status,verification,actor,action,at,data) VALUES(?,?,?,?,?,?,?,?,?,?)",
    ...scope,
    record.revision,
    record.status,
    verification[record.status],
    actor.user,
    action,
    record.updatedAt,
    JSON.stringify(record),
  );
  const version = Number(result.lastInsertRowid);
  db.run(
    "INSERT INTO knowledge_heads VALUES(?,?,?,?) ON CONFLICT(org,project,id) DO UPDATE SET version=excluded.version",
    ...scope,
    version,
  );
  for (const viewer of record.audience)
    db.run("INSERT INTO knowledge_audience VALUES(?,?)", version, viewer);
  if (record.status === "approved") {
    for (const component of record.components)
      for (const owner of record.maintainers)
        db.run(
          "INSERT INTO knowledge_owners VALUES(?,?,?)",
          version,
          component,
          owner,
        );
    indexDecision(db, version, record);
  }
  return record;
}
function read(db: Transaction, actor: Member, id: string) {
  const row = db.get(
    "SELECT data FROM knowledge_visible WHERE org=? AND project=? AND viewer=? AND id=?",
    ...scopeOf(actor),
    id,
  );
  requireAccess(row);
  return decision.parse(JSON.parse(String(row["data"])));
}
function predecessor(
  db: Transaction,
  actor: Member,
  peers: ReadonlySet<string>,
  audience: string[],
  id: string,
) {
  const prior = read(db, actor, id);
  const eligible = prior.audience.filter((name) => peers.has(name));
  requireAccess(
    prior.status === "approved" &&
      eligible.length === audience.length &&
      eligible.every((name) => audience.includes(name)),
  );
  return prior;
}
function validateAudience(
  actor: Member,
  peers: ReadonlySet<string>,
  record: Decision,
) {
  requireAccess(
    record.audience.includes(actor.user) &&
      record.audience.includes(record.author) &&
      record.audience.every((name) => peers.has(name)) &&
      record.maintainers.every((name) => peers.has(name)),
  );
}
function propose(
  db: Transaction,
  actor: Member,
  peers: ReadonlySet<string>,
  human: boolean,
  input: Extract<KnowledgeCommand, { op: "propose_decision" }>,
) {
  const { op, id, revision, ...content } = input;
  requireAccess(Boolean(id) === Boolean(revision));
  const current = id ? read(db, actor, id) : undefined;
  if (current) {
    requireAccess(
      (human || current.author === actor.user) &&
        current.revision === revision &&
        (content.predecessor === undefined ||
          current.predecessor === content.predecessor) &&
        (current.status === "proposed" ||
          current.status === "changes_requested"),
    );
  }
  const draft: Decision = {
    ...content,
    predecessor: current?.predecessor ?? content.predecessor,
    id: current?.id ?? randomUUID(),
    revision: (current?.revision ?? 0) + 1,
    status: "proposed",
    author: current?.author ?? actor.user,
    updatedAt: new Date().toISOString(),
  };
  validateAudience(actor, peers, draft);
  if (draft.predecessor)
    predecessor(db, actor, peers, draft.audience, draft.predecessor);
  return { decision: save(db, actor, draft, current ? "edit" : op) };
}
function review(
  db: Transaction,
  actor: Member,
  peers: ReadonlySet<string>,
  input: Extract<KnowledgeCommand, { op: "review_decision" }>,
) {
  const current = read(db, actor, input.id);
  requireAccess(
    current.status === "proposed" && current.revision === input.revision,
  );
  const status = {
    approve: "approved",
    reject: "rejected",
    request_changes: "changes_requested",
  } as const;
  const updatedAt = new Date().toISOString();
  if (input.action === "approve") {
    validateAudience(actor, peers, current);
    if (current.predecessor) {
      const prior = predecessor(
        db,
        actor,
        peers,
        current.audience,
        current.predecessor,
      );
      save(
        db,
        actor,
        { ...prior, status: "superseded", updatedAt },
        "supersede",
      );
    }
  }
  return {
    decision: save(
      db,
      actor,
      { ...current, status: status[input.action], updatedAt, note: input.note },
      input.action,
    ),
  };
}
function visible(db: Transaction, actor: Member, all: boolean) {
  return db
    .all(
      "SELECT data FROM knowledge_visible WHERE org=? AND project=? AND viewer=? AND (?=1 OR status='approved') ORDER BY version DESC",
      ...scopeOf(actor),
      Number(all),
    )
    .map((row) => decision.parse(JSON.parse(String(row["data"]))));
}
function simulate(
  db: Transaction,
  actor: Member,
  peers: ReadonlySet<string>,
  user: string,
) {
  const rows = db.all(
    "SELECT DISTINCT o.component,o.user FROM knowledge_visible v JOIN knowledge_owners o ON v.version=o.version WHERE v.org=? AND v.project=? AND v.viewer=? AND v.status='approved' ORDER BY o.component,o.user",
    ...scopeOf(actor),
  );
  const graph = new Map<string, Set<string>>();
  for (const row of rows) {
    const component = String(row["component"]);
    const owners = graph.get(component) ?? new Set<string>();
    owners.add(String(row["user"]));
    graph.set(component, owners);
  }
  const impacts = [];
  for (const [component, owners] of graph) {
    if (!owners.has(user)) continue;
    const remaining = [...owners].filter(
      (name) => name !== user && peers.has(name),
    );
    impacts.push({
      component,
      remaining,
      risk:
        remaining.length === 0
          ? "No remaining approved maintainer"
          : remaining.length === 1
            ? "One remaining maintainer"
            : "Multiple remaining maintainers",
      transfer:
        remaining.length === 0
          ? "Assign a maintainer and verify a handoff."
          : "Have " +
            remaining[0] +
            " verify the handoff using approved evidence.",
    });
  }
  return { impacts };
}
type ReadAction = Extract<
  KnowledgeCommand["op"],
  "get_knowledge" | "search_knowledge" | "sync_knowledge"
>;
function recordReads(
  db: Transaction,
  actor: Member,
  human: boolean,
  action: ReadAction,
  records: Decision[],
) {
  const at = new Date().toISOString();
  for (const record of records) {
    if (record.status !== "approved") continue;
    const result = db.run(
      "INSERT INTO knowledge_access(version,reader,action,client,at) SELECT version,viewer,?,?,? FROM knowledge_visible WHERE org=? AND project=? AND viewer=? AND id=? AND revision=? AND status='approved'",
      action,
      human ? "human" : "agent",
      at,
      ...scopeOf(actor),
      record.id,
      record.revision,
    );
    requireAccess(result.changes === 1);
  }
}
export function knowledge(
  db: Transaction,
  actor: Member,
  peers: ReadonlySet<string>,
  human: boolean,
  input: unknown,
): Record<string, unknown> {
  const c = knowledgeCommand.parse(input);
  requireAccess(
    peers.has(actor.user) && (human || Object.hasOwn(knowledgeTools, c.op)),
  );
  switch (c.op) {
    case "propose_decision":
      return propose(db, actor, peers, human, c);
    case "review_decision":
      return review(db, actor, peers, c);
    case "get_knowledge": {
      const record = read(db, actor, c.id);
      requireAccess(human || record.status === "approved");
      recordReads(db, actor, human, c.op, [record]);
      return { decision: record };
    }
    case "search_knowledge": {
      const decisions = search(db, actor, c.query);
      recordReads(db, actor, human, c.op, decisions);
      return { decisions };
    }
    case "sync_knowledge": {
      const result = sync(actor, peers, visible(db, actor, false), c);
      recordReads(db, actor, human, c.op, result.decisions);
      return result;
    }
    case "dashboard": {
      const activity = db.all(
        `SELECT user,action,at,id FROM (
SELECT a.actor AS user,a.action,a.at,a.id,a.version AS sequence
FROM knowledge_versions a JOIN knowledge_visible v ON a.org=v.org AND a.project=v.project AND a.id=v.id
JOIN knowledge_audience r ON a.version=r.version AND r.viewer=v.viewer
WHERE v.org=? AND v.project=? AND v.viewer=?
UNION ALL
SELECT x.reader,x.action,x.at,v.id,x.rowid FROM knowledge_access x
JOIN knowledge_versions a ON a.version=x.version
JOIN knowledge_visible v ON v.org=a.org AND v.project=a.project AND v.id=a.id
JOIN knowledge_audience r ON r.version=a.version AND r.viewer=v.viewer
WHERE v.org=? AND v.project=? AND v.viewer=?
AND (x.reader=v.viewer OR json_extract(a.data,'$.author')=v.viewer)
) ORDER BY at DESC, sequence DESC`,
        ...scopeOf(actor),
        ...scopeOf(actor),
      );
      return { decisions: visible(db, actor, true), activity };
    }
    case "simulate_absence":
      return simulate(db, actor, peers, c.user);
  }
}
