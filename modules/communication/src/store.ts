import { knowledge } from "./knowledge.js";
import { humanTools, knowledgeTools } from "./knowledge-contracts.js";
import { openDatabase, type Transaction } from "./database.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  command,
  plan,
  turnLimit,
  matchFields,
  type Member,
} from "./contracts.js";
const record = plan.extend({
  task: z.string(),
  owner: z.string(),
  revision: z.number(),
  active: z.boolean(),
});
const event = z.strictObject({
  event: z.string(),
  sender: z.string(),
  recipient: z.string(),
  task: z.string(),
  content: z.string(),
  status: z.enum(["queued", "delivered", "acknowledged"]),
  disagreement: z.boolean(),
});
function requireAccess(ok: unknown): asserts ok {
  if (!ok) throw Error("Access denied or stale request");
}
function advance(
  db: Transaction,
  scope: readonly string[],
  e: z.infer<typeof event>,
  status: "delivered" | "acknowledged",
) {
  const previous = status === "delivered" ? "queued" : "delivered";
  const update = db.run(
    "UPDATE events SET data=? WHERE org=? AND project=? AND sender=? AND id=? AND json_extract(data,'$.status')=?",
    JSON.stringify({ ...e, status }),
    ...scope,
    e.sender,
    e.event,
    previous,
  );
  requireAccess(update.changes === 1);
  e.status = status;
}

function execute(
  db: Transaction,
  org: string,
  project: string,
  user: string,
  peers: ReadonlySet<string>,
  maxTurns: z.infer<typeof turnLimit>,
  c: z.infer<typeof command>,
  allowNewMessage = true,
  includeDismissed = false,
): Record<string, unknown> {
  const allowed = (name: string) => peers.has(name);
  const scope = [org, project];
  const needsReview = (peer: string, limit: z.infer<typeof turnLimit>) => {
    const args = [...scope, user, peer, ...scope, peer, user];
    return Boolean(
      db.get(
        "SELECT 1 FROM events WHERE org=? AND project=? AND sender=? AND recipient=? AND json_extract(data,'$.disagreement')=1 UNION ALL SELECT 1 FROM events WHERE org=? AND project=? AND sender=? AND recipient=? AND json_extract(data,'$.disagreement')=1 LIMIT 1",
        ...args,
      ) ||
      db.get(
        "SELECT 1 FROM events WHERE org=? AND project=? AND sender=? AND recipient=? UNION ALL SELECT 1 FROM events WHERE org=? AND project=? AND sender=? AND recipient=? LIMIT 1 OFFSET ?",
        ...args,
        limit - 1,
      ),
    );
  };
  const putTask = (t: z.infer<typeof record>) =>
    db.run(
      "INSERT INTO tasks VALUES(?,?,?,?,?) ON CONFLICT(org,project,id) DO UPDATE SET active=excluded.active,data=excluded.data",
      ...scope,
      t.task,
      Number(t.active),
      JSON.stringify(t),
    );
  const enqueue = (e: z.infer<typeof event> & { status: "queued" }) =>
    db.run(
      "INSERT INTO events VALUES(?,?,?,?,?,?)",
      ...scope,
      e.sender,
      e.event,
      e.recipient,
      JSON.stringify(e),
    );
  const messages = (condition: string, ...params: string[]) =>
    db
      .all(
        `SELECT data FROM events WHERE org=? AND project=? AND (${condition}) ORDER BY rowid`,
        ...scope,
        ...params,
      )
      .map((r) => event.parse(JSON.parse(String(r["data"]))));

  if (c.op === "acknowledge") {
    const [e] = messages(
      "sender=? AND id=? AND recipient=?",
      c.sender,
      c.event,
      user,
    );
    requireAccess(e && allowed(e.sender) && e.status !== "queued");
    if (e.status !== "acknowledged") {
      advance(db, scope, e, "acknowledged");
    }
    return { status: e.status };
  }
  if (c.op === "register_task") {
    const { op, ...fields } = c;
    const t = {
      ...fields,
      task: randomUUID(),
      revision: 1,
      owner: user,
      active: true,
    };
    putTask(t);
    return { task: t.task, revision: 1, operation: op };
  }
  const row = db.get(
    "SELECT data FROM tasks WHERE org=? AND project=? AND id=?",
    ...scope,
    c.task,
  );
  requireAccess(row);
  const t = record.parse(JSON.parse(String(row["data"])));
  requireAccess(t.owner === user);
  if (c.op === "send_message") {
    requireAccess(allowed(c.recipient) && c.recipient !== user);
    const [prev] = messages("sender=? AND id=?", user, c.event);
    if (prev) {
      requireAccess(
        prev.content === c.content &&
          prev.recipient === c.recipient &&
          prev.task === c.task &&
          prev.disagreement === c.disagreement,
      );
      return { status: prev.status };
    }
    requireAccess(t.active && allowNewMessage);
    if (needsReview(c.recipient, maxTurns))
      return { status: "human review required" };
    const { op, ...fields } = c;
    enqueue({ ...fields, sender: user, status: "queued" });
    return {
      operation: op,
      status: "queued",
      humanReview: needsReview(c.recipient, maxTurns),
    };
  }
  if ("revision" in c) requireAccess(t.active && t.revision === c.revision);
  if (c.op === "update_task" || c.op === "complete_task") {
    if (c.op === "complete_task") t.active = false;
    else {
      const fields = plan.strip().parse(c);
      Object.assign(t, fields);
    }
    t.revision++;
    putTask(t);
    return { task: t.task, revision: t.revision };
  }
  const key = (o: typeof t) =>
    JSON.stringify([t.task, t.revision, o.task, o.revision]);
  const candidates = new Map<string, z.infer<typeof record>>();
  if (t.active)
    for (const field of matchFields) {
      const rows = db.all(
        `SELECT data FROM tasks WHERE org=? AND project=? AND active=1 AND json_extract(data,'$.${field}')=? AND json_extract(data,'$.owner')<>?`,
        ...scope,
        t[field],
        user,
      );
      for (const row of rows) {
        const candidate = record.parse(JSON.parse(String(row["data"])));
        candidates.set(candidate.task, candidate);
      }
    }
  const tasks = [...candidates.values()];
  const dismissed = new Set(
    db
      .all(
        "SELECT evidence FROM dismissals WHERE org=? AND project=? AND task=?",
        ...scope,
        t.task,
      )
      .map((r) => r["evidence"]),
  );
  const matches = tasks
    .filter(
      (o) => allowed(o.owner) && (includeDismissed || !dismissed.has(key(o))),
    )
    .map((o) => {
      const incompatible =
        o.symbol === t.symbol &&
        o.field === t.field &&
        ((t.action === "remove" && o.action === "read") ||
          (o.action === "remove" && t.action === "read"));
      return {
        ...o,
        ...(includeDismissed ? { dismissed: dismissed.has(key(o)) } : {}),
        impact: incompatible ? "incompatible" : "overlap",
        suggestion: incompatible
          ? "Keep the field until readers migrate"
          : "Compare plans",
      };
    });
  if (c.op === "dismiss_match") {
    const o = matches.find(
      (o) => o.task === c.other && o.revision === c.otherRevision,
    );
    requireAccess(o);
    db.run("INSERT INTO dismissals VALUES(?,?,?,?)", ...scope, t.task, key(o));
    return { dismissed: true };
  }
  if (c.op === "find_related_work") return { matches };
  const pending = messages(
    "recipient=? AND json_extract(data,'$.status')<>'acknowledged'",
    user,
  ).filter((e) => allowed(e.sender));
  for (const e of pending)
    if (e.status === "queued") advance(db, scope, e, "delivered");
  let before = Number.MAX_SAFE_INTEGER;
  if (c.before) {
    const cursor = db.get(
      "SELECT rowid,recipient FROM events WHERE org=? AND project=? AND sender=? AND id=?",
      ...scope,
      c.before.sender,
      c.before.event,
    );
    requireAccess(
      cursor &&
        allowed(c.before.sender) &&
        allowed(String(cursor["recipient"])) &&
        (c.before.sender === user || cursor["recipient"] === user),
    );
    before = Number(cursor["rowid"]);
  }
  const visible = JSON.stringify([...peers]);
  const pageSize = 50;
  const rows = db.all(
    "SELECT data FROM events WHERE org=? AND project=? AND rowid<? AND ((sender=? AND recipient IN (SELECT value FROM json_each(?))) OR (recipient=? AND sender IN (SELECT value FROM json_each(?)))) ORDER BY rowid DESC LIMIT ?",
    ...scope,
    before,
    user,
    visible,
    user,
    visible,
    pageSize + 1,
  );
  const history = rows
    .slice(0, pageSize)
    .reverse()
    .map((r) => event.parse(JSON.parse(String(r["data"]))));
  const first = history[0];
  const nextBefore =
    rows.length > pageSize && first
      ? { sender: first.sender, event: first.event }
      : undefined;
  const humanReview = [...peers].some(
    (peer) => peer !== user && needsReview(peer, maxTurns),
  );
  return { matches, pending, history, nextBefore, humanReview };
}

const preference = z.strictObject({
  op: z.literal("preferences"),
  sharing: z.boolean(),
  summary: plan.shape.summary,
  task: z.uuid().optional(),
  revision: z.number().int().positive().optional(),
});
function dispatch(
  tx: Transaction,
  actor: Member,
  peers: ReadonlySet<string>,
  limit: z.infer<typeof turnLimit>,
  input: unknown,
  human: boolean,
) {
  const { org, project, user } = actor;
  const { op } = z.object({ op: z.string() }).parse(input);
  const scope = [org, project, user];
  if (human && op === "preferences") {
    const prefs = preference.parse(input);
    requireAccess(Boolean(prefs.task) === Boolean(prefs.revision));
    if (prefs.task) {
      const row = tx.get(
        "SELECT data FROM tasks WHERE org=? AND project=? AND id=?",
        org,
        project,
        prefs.task,
      );
      requireAccess(row);
      const current = record.parse(JSON.parse(String(row["data"])));
      requireAccess(
        current.active &&
          current.owner === user &&
          current.revision === prefs.revision,
      );
      if (current.summary !== prefs.summary)
        execute(tx, org, project, user, peers, limit, {
          ...plan.strip().parse(current),
          op: "update_task",
          task: current.task,
          revision: current.revision,
          summary: prefs.summary,
        });
    }
    tx.run(
      "INSERT INTO sharing VALUES(?,?,?,?,?) ON CONFLICT(org,project,user) DO UPDATE SET enabled=excluded.enabled,summary=excluded.summary",
      ...scope,
      Number(prefs.sharing),
      prefs.summary,
    );
    return { status: "saved" };
  }
  const prefs = tx.get(
    "SELECT enabled,summary FROM sharing WHERE org=? AND project=? AND user=?",
    ...scope,
  );
  const sharing = prefs?.["enabled"] !== 0;
  if (
    !human &&
    !sharing &&
    ["register_task", "update_task", "propose_decision"].includes(op)
  )
    throw Error("Sharing paused");
  if (Object.hasOwn(human ? humanTools : knowledgeTools, op)) {
    const response = knowledge(tx, actor, peers, human, input);
    if (!human || op !== "dashboard") return response;
    const tasks = tx
      .all(
        "SELECT data FROM tasks WHERE org=? AND project=? AND active=1 AND json_extract(data,'$.owner')=?",
        ...scope,
      )
      .map((r) => record.parse(JSON.parse(String(r["data"]))));
    const related = tasks.flatMap((t) => {
      const found = execute(
        tx,
        org,
        project,
        user,
        peers,
        limit,
        {
          op: "find_related_work",
          task: t.task,
        },
        true,
        true,
      );
      return z
        .array(
          record.extend({
            impact: z.string(),
            suggestion: z.string(),
            dismissed: z.boolean(),
          }),
        )
        .parse(found["matches"])
        .map((match) => ({
          ...match,
          ownTask: t.task,
          ownRevision: t.revision,
        }));
    });
    const authorized = JSON.stringify([...peers]);
    const history = tx
      .all(
        "SELECT data FROM events WHERE rowid IN (SELECT rowid FROM events WHERE org=? AND project=? AND ((sender=? AND recipient IN (SELECT value FROM json_each(?))) OR (recipient=? AND sender IN (SELECT value FROM json_each(?)))) ORDER BY rowid DESC LIMIT 100) OR (org=? AND project=? AND recipient=? AND sender IN (SELECT value FROM json_each(?)) AND json_extract(data,'$.status')<>'acknowledged') ORDER BY rowid DESC",
        ...scope,
        authorized,
        user,
        authorized,
        ...scope,
        authorized,
      )
      .map((row) => event.parse(JSON.parse(String(row["data"]))));
    for (const item of history)
      if (item.recipient === user && item.status === "queued")
        advance(tx, [org, project], item, "delivered");
    return {
      ...response,
      org,
      project,
      user,
      peers: [...peers],
      tasks,
      matches: related.filter((t) => !t.dismissed),
      dismissed: related.filter((t) => t.dismissed),
      history,
      sharing,
      summary:
        prefs?.["summary"] ??
        tasks[0]?.summary ??
        "Review my task summary before sharing",
    };
  }
  return execute(
    tx,
    org,
    project,
    user,
    peers,
    limit,
    command.parse(input),
    human || sharing,
  );
}
export function openStore(
  path: string,
  members: () => Member[],
  limit: number,
  busyTimeoutMs: number,
) {
  const maxTurns = turnLimit.parse(limit);
  const db = openDatabase(path, busyTimeoutMs);
  function run(actor: Member, input: unknown, human: boolean) {
    const { org, project, user } = actor;
    const peers = new Set(
      members()
        .filter((m) => m.org === org && m.project === project)
        .map((m) => m.user),
    );
    requireAccess(peers.has(user));

    return db.run((transaction) => {
      const result = dispatch(
        transaction,
        actor,
        peers,
        maxTurns,
        input,
        human,
      );
      transaction.run(
        "INSERT INTO usage VALUES(?,?,1) ON CONFLICT(org,project) DO UPDATE SET calls=calls+1",
        org,
        project,
      );
      return result;
    });
  }
  return {
    close: () => db.close(),
    run: (actor: Member, input: unknown) => run(actor, input, false),
    human: (actor: Member, input: unknown) => run(actor, input, true),
  };
}
