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
const state = z.strictObject({
  tasks: z.array(record),
  events: z.array(event),
  dismissed: z.array(z.string()),
});
function requireAccess(ok: unknown): asserts ok {
  if (!ok) throw Error("Access denied or stale request");
}
function execute(
  data: z.infer<typeof state>,
  user: string,
  allowed: (name: string) => boolean,
  maxTurns: number,
  c: z.infer<typeof command>,
): Record<string, unknown> {
  const { tasks, events, dismissed } = data;
  if (c.op === "acknowledge") {
    const e = events.find(
      (e) =>
        e.sender === c.sender && e.event === c.event && e.recipient === user,
    );
    requireAccess(e && allowed(e.sender) && e.status !== "queued");
    e.status = "acknowledged";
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
    tasks.push(t);
    return { task: t.task, revision: 1, operation: op };
  }
  const t = tasks.find((t) => t.task === c.task && t.owner === user);
  requireAccess(t);
  if (c.op === "send_message") {
    requireAccess(allowed(c.recipient) && c.recipient !== user);
    const prev = events.find((e) => e.sender === user && e.event === c.event);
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
    const thread = events.filter(
      (e) =>
        (e.sender === user && e.recipient === c.recipient) ||
        (e.sender === c.recipient && e.recipient === user),
    );
    if (thread.length >= maxTurns || thread.some((e) => e.disagreement))
      return { status: "human review required" };
    const { op, ...fields } = c;
    events.push({ ...fields, sender: user, status: "queued" });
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
    return { task: t.task, revision: ++t.revision };
  }
  const key = (o: typeof t) =>
    JSON.stringify([t.task, t.revision, o.task, o.revision]);
  const matches = tasks
    .filter(
      (o) =>
        t.active &&
        o.active &&
        o.owner !== user &&
        allowed(o.owner) &&
        !dismissed.includes(key(o)) &&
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
    dismissed.push(key(o));
    return { dismissed: true };
  }
  if (c.op === "find_related_work") return { matches };
  const history = events.filter(
    (e) =>
      (e.sender === user || e.recipient === user) &&
      allowed(e.sender) &&
      allowed(e.recipient),
  );
  const pending = history.filter(
    (e) => e.recipient === user && e.status !== "acknowledged",
  );
  for (const e of pending) e.status = "delivered";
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
  db.exec(
    "CREATE TABLE IF NOT EXISTS projects(org TEXT,project TEXT,data TEXT,calls INTEGER,PRIMARY KEY(org,project))",
  );
  const read = db.prepare(
    "SELECT data FROM projects WHERE org=? AND project=?",
  );
  const save = db.prepare(
    "INSERT INTO projects VALUES(?,?,?,1) ON CONFLICT(org,project) DO UPDATE SET data=excluded.data,calls=calls+1",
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
        const raw = read.get(org, project)?.["data"];
        const data = state.parse(
          typeof raw === "string"
            ? JSON.parse(raw)
            : { tasks: [], events: [], dismissed: [] },
        );
        const result = execute(data, user, allowed, maxTurns, c);
        save.run(org, project, JSON.stringify(data));
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
