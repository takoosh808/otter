import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { command, plan, type Member } from "./contracts.js";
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
function execute(
  db: DatabaseSync,
  org: string,
  project: string,
  user: string,
  allowed: (name: string) => boolean,
  maxTurns: number,
  c: z.infer<typeof command>,
): Record<string, unknown> {
  const scope = [org, project];
  const putTask = (t: z.infer<typeof record>) =>
    db
      .prepare(
        "INSERT INTO tasks VALUES(?,?,?,?,?) ON CONFLICT(org,project,id) DO UPDATE SET active=excluded.active,data=excluded.data",
      )
      .run(...scope, t.task, Number(t.active), JSON.stringify(t));
  const putEvent = (e: z.infer<typeof event>) =>
    db
      .prepare(
        "INSERT INTO events VALUES(?,?,?,?,?,?) ON CONFLICT(org,project,sender,id) DO UPDATE SET data=excluded.data",
      )
      .run(...scope, e.sender, e.event, e.recipient, JSON.stringify(e));
  const messages = (condition: string, ...params: string[]) =>
    db
      .prepare(
        "SELECT data FROM events WHERE org=? AND project=? AND (" +
          condition +
          ") ORDER BY rowid",
      )
      .all(...scope, ...params)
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
      e.status = "acknowledged";
      putEvent(e);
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
  const row = db
    .prepare("SELECT data FROM tasks WHERE org=? AND project=? AND id=?")
    .get(...scope, c.task);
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
    requireAccess(t.active);
    const thread = messages(
      "(sender=? AND recipient=?) OR (sender=? AND recipient=?)",
      user,
      c.recipient,
      c.recipient,
      user,
    );
    if (thread.length >= maxTurns || thread.some((e) => e.disagreement))
      return { status: "human review required" };
    const { op, ...fields } = c;
    putEvent({ ...fields, sender: user, status: "queued" });
    return {
      operation: op,
      status: "queued",
      humanReview: c.disagreement || thread.length + 1 >= maxTurns,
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
  const tasks = db
    .prepare(
      "SELECT data FROM tasks WHERE org=? AND project=? AND active=1 AND id<>?",
    )
    .all(...scope, t.task)
    .map((r) => record.parse(JSON.parse(String(r["data"]))));
  const dismissed = new Set(
    db
      .prepare(
        "SELECT evidence FROM dismissals WHERE org=? AND project=? AND task=?",
      )
      .all(...scope, t.task)
      .map((r) => r["evidence"]),
  );
  const matches = tasks
    .filter(
      (o) =>
        t.active &&
        o.active &&
        o.owner !== user &&
        allowed(o.owner) &&
        !dismissed.has(key(o)) &&
        (o.symbol === t.symbol || o.summary === t.summary || o.file === t.file),
    )
    .map((o) => {
      const incompatible =
        o.symbol === t.symbol &&
        o.field === t.field &&
        ((t.action === "remove" && o.action === "read") ||
          (o.action === "remove" && t.action === "read"));
      return {
        ...o,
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
    db.prepare("INSERT INTO dismissals VALUES(?,?,?,?)").run(
      ...scope,
      t.task,
      key(o),
    );
    return { dismissed: true };
  }
  if (c.op === "find_related_work") return { matches };
  const history = messages("sender=? OR recipient=?", user, user).filter(
    (e) =>
      (e.sender === user || e.recipient === user) &&
      allowed(e.sender) &&
      allowed(e.recipient),
  );
  const pending = history.filter(
    (e) => e.recipient === user && e.status !== "acknowledged",
  );
  for (const e of pending)
    if (e.status === "queued") {
      e.status = "delivered";
      putEvent(e);
    }
  const turns = new Map<string, number>();
  const humanReview = history.some((e) => {
    const peer = e.sender === user ? e.recipient : e.sender;
    const count = (turns.get(peer) ?? 0) + 1;
    turns.set(peer, count);
    return e.disagreement || count >= maxTurns;
  });
  return { matches, pending, history, humanReview };
}
export function openStore(
  path: string,
  members: () => Member[],
  maxTurns: number,
) {
  const db = new DatabaseSync(path);

  db.exec(`
CREATE TABLE IF NOT EXISTS tasks(org TEXT,project TEXT,id TEXT,active INTEGER,data TEXT,PRIMARY KEY(org,project,id));
CREATE TABLE IF NOT EXISTS events(org TEXT,project TEXT,sender TEXT,id TEXT,recipient TEXT,data TEXT,PRIMARY KEY(org,project,sender,id));
CREATE INDEX IF NOT EXISTS inbox ON events(org,project,recipient);
CREATE TABLE IF NOT EXISTS dismissals(org TEXT,project TEXT,task TEXT,evidence TEXT,PRIMARY KEY(org,project,task,evidence));
CREATE TABLE IF NOT EXISTS usage(org TEXT,project TEXT,calls INTEGER,PRIMARY KEY(org,project));
`);
  const count = db.prepare(
    "INSERT INTO usage VALUES(?,?,1) ON CONFLICT(org,project) DO UPDATE SET calls=calls+1",
  );
  return {
    close: () => db.close(),
    run(actor: Member, input: unknown) {
      const { org, project, user } = actor;
      const roster = members();
      const allowed = (name: string) =>
        roster.some(
          (m) => m.org === org && m.project === project && m.user === name,
        );
      requireAccess(allowed(user));
      const c = command.parse(input);
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = execute(db, org, project, user, allowed, maxTurns, c);
        count.run(org, project);
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
