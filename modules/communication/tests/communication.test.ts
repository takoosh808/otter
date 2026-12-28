import { expect, it } from "vitest";
import { openStore } from "../src/store.js";
const alice = { org: "org", project: "app", user: "Alice" },
  bob = { ...alice, user: "Bob" },
  eve = { ...alice, project: "other", user: "Eve" };
const plan = {
  summary: "session validation",
  branch: "feature",
  file: "session.ts",
  symbol: "validateSession",
  field: "userId",
  action: "remove",
};
it("tracks evidence, revisions, private replies, retries and revocation", () => {
  const members = [alice, bob, eve];
  const store = openStore(":memory:", () => members, 6, 1000);
  try {
    const a = store.run(alice, { op: "register_task", ...plan });
    const b = store.run(bob, {
      op: "register_task",
      ...plan,
      file: "billing.ts",
      action: "read",
    });
    const sync = { op: "sync_context", task: b.task };
    expect(store.run(bob, sync)).toMatchObject({
      matches: [{ impact: "incompatible", file: "session.ts" }],
    });
    expect(() => store.run(eve, sync)).toThrow();
    store.run(bob, {
      op: "dismiss_match",
      task: b.task,
      other: a.task,
      revision: 1,
      otherRevision: 1,
    });
    expect(store.run(bob, sync).matches).toEqual([]);
    const edit = {
      op: "update_task",
      task: a.task,
      ...plan,
      revision: 1,
      file: "auth.ts",
    };
    store.run(alice, edit);
    expect(() => store.run(alice, edit)).toThrow();
    expect(store.run(bob, sync).matches).toHaveLength(1);
    const send = {
      op: "send_message",
      task: a.task,
      recipient: "Bob",
      event: "question",
      content: "Can billing migrate?",
    };
    store.run(alice, send);
    store.run(alice, send);
    expect(() => store.run(alice, { ...send, content: "different" })).toThrow();
    expect(store.run(bob, sync).pending).toHaveLength(1);
    const ack = { op: "acknowledge", sender: "Alice", event: "question" };
    expect(() => store.run(eve, ack)).toThrow();
    store.run(bob, ack);
    store.run(bob, ack);
    expect(store.run(bob, sync).pending).toEqual([]);
    store.run(bob, {
      ...send,
      task: b.task,
      recipient: "Alice",
      event: "reply",
      content: "Keep userId during migration",
    });
    expect(
      store.run(alice, { op: "sync_context", task: a.task }).pending,
    ).toHaveLength(1);
    members.splice(1, 1);
    expect(() => store.run(bob, sync)).toThrow();
    expect(
      store.run(alice, { op: "sync_context", task: a.task }).pending,
    ).toEqual([]);
  } finally {
    store.close();
  }
});
it.each([
  "token=fixture",
  "secret=fixture",
  "api_key fixture",
  "Bearer: fixture",
])("rejects credential-shaped input %s", (summary) => {
  const store = openStore(":memory:", () => [alice], 3, 1000);
  try {
    expect(() =>
      store.run(alice, { op: "register_task", ...plan, summary }),
    ).toThrow();
  } finally {
    store.close();
  }
});
it.each([0, -1, 1.5, Infinity, NaN])(
  "rejects invalid turn limit %s before opening storage",
  (limit) => {
    expect(() =>
      openStore(":memory:", () => [alice], limit, 1000).close(),
    ).toThrow();
  },
);
it("at one turn, the first message escalates and retries never consume another turn", () => {
  const store = openStore(":memory:", () => [alice, bob], 1, 100);
  try {
    const a = store.run(alice, { ...plan, op: "register_task" });
    const b = store.run(bob, { ...plan, op: "register_task" });
    const send = {
      op: "send_message",
      task: a.task,
      recipient: "Bob",
      event: "only",
      content: "Check compatibility",
    };
    expect(store.run(alice, send)).toMatchObject({
      status: "queued",
      humanReview: true,
    });
    expect(store.run(alice, send)).toMatchObject({ status: "queued" });
    const sync = { op: "sync_context", task: b.task };
    expect(store.run(bob, sync)).toMatchObject({
      humanReview: true,
      pending: [{ event: "only" }],
    });
    expect(store.run(alice, send)).toMatchObject({ status: "delivered" });
    store.run(bob, { op: "acknowledge", sender: "Alice", event: "only" });
    expect(store.run(alice, send)).toMatchObject({ status: "acknowledged" });
    expect(
      store.run(bob, {
        ...send,
        task: b.task,
        recipient: "Alice",
        event: "reply",
      }),
    ).toMatchObject({ status: "human review required" });
    expect(store.run(bob, sync)).toMatchObject({
      humanReview: true,
      pending: [],
      history: [{ event: "only" }],
    });
  } finally {
    store.close();
  }
});
it("pages authorized history without losing pending messages or escalation", () => {
  const store = openStore(":memory:", () => [alice, bob], 51, 100);
  try {
    const a = store.run(alice, { ...plan, op: "register_task" });
    const b = store.run(bob, { ...plan, op: "register_task" });
    for (let i = 0; i < 51; i++)
      store.run(alice, {
        op: "send_message",
        task: a.task,
        recipient: "Bob",
        event: String(i),
        content: "Migration",
      });
    const sync = { op: "sync_context", task: b.task };
    const page = store.run(bob, sync);
    expect(page.history).toHaveLength(50);
    expect(page.pending).toHaveLength(51);
    expect(page.humanReview).toBe(true);
    expect(store.run(bob, { ...sync, before: page.nextBefore })).toMatchObject({
      history: [{ event: "0" }],
      humanReview: true,
    });
  } finally {
    store.close();
  }
});
