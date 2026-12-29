import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Worker } from "node:worker_threads";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import { Transaction } from "../src/database.js";
import { knowledge, knowledgeSql } from "../src/knowledge.js";
import { knowledgeTools, decision } from "../src/knowledge-contracts.js";
import { z } from "zod";

const alice = { org: "alpha", project: "app", user: "Alice" };
const bob = { ...alice, user: "Bob" };
const charlie = { ...alice, user: "Charlie" };
const eve = { ...alice, user: "Eve" };
const proposal = {
  op: "propose_decision",
  title: "Preserve validateSession userId",
  rationale: "Billing reads the old session response.",
  evidence: ["session.ts:19", "billing.ts:23"],
  components: ["Session API", "Billing"],
  maintainers: ["Alice", "Bob"],
  audience: ["Alice", "Bob", "Charlie"],
};
const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});
function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec(knowledgeSql);
  db.exec(knowledgeSql);
  databases.push(db);
  const peers = new Set(["Alice", "Bob", "Charlie", "Eve"]);
  const run = (input: unknown, actor = alice, human = false) =>
    Transaction.run(db, (tx) => knowledge(tx, actor, peers, human, input));
  const propose = (input: unknown = proposal) =>
    decision.parse(run(input).decision);
  const review = (
    record: z.infer<typeof decision>,
    action = "approve",
    actor = bob,
  ) =>
    decision.parse(
      run(
        {
          op: "review_decision",
          id: record.id,
          revision: record.revision,
          action,
          note: "Checked both consumers.",
        },
        actor,
        true,
      ).decision,
    );
  return { run, peers, propose, review, db };
}

it("rejects forged authority, stale reviews and repeated publication, while preserving a scoped timeline", () => {
  const { run, propose, review } = setup();
  expect(knowledgeTools).not.toHaveProperty("review_decision");
  expect(() => run({ ...proposal, user: "Bob" })).toThrow();
  expect(() => run({ ...proposal, audience: ["Bob"] })).toThrow();
  expect(() => run({ ...proposal, evidence: ["bearer example"] })).toThrow();
  const v1 = propose();
  expect(() =>
    run({ op: "review_decision", id: v1.id, revision: 1, action: "approve" }),
  ).toThrow();
  expect(() => review(v1, "approve", eve)).toThrow();
  expect(() => run({ op: "get_knowledge", id: v1.id }, bob)).toThrow();
  expect(() => run({ op: "dashboard" }, alice)).toThrow();
  expect(run({ op: "dashboard" }, eve, true)).toEqual({
    decisions: [],
    activity: [],
  });
  const v2 = propose({
    ...proposal,
    id: v1.id,
    revision: 1,
    rationale: "One more dependency.",
  });
  expect(v2.revision).toBe(2);
  expect(() => review(v1)).toThrow();
  expect(() => propose({ ...proposal, id: v1.id, revision: 1 })).toThrow();
  expect(review(v2, "request_changes").status).toBe("changes_requested");
  expect(() => review(v2)).toThrow();
  const v3 = propose({ ...proposal, id: v1.id, revision: 2 });
  expect(review(v3)).toMatchObject({
    status: "approved",
    revision: 3,
    author: "Alice",
  });
  expect(() => review(v3)).toThrow();
  expect(() => propose({ ...proposal, id: v3.id, revision: 3 })).toThrow();
  expect(run({ op: "dashboard" }, alice, true).activity).toHaveLength(5);
  const other = propose();
  expect(review(other, "reject").status).toBe("rejected");
  expect(() => review(other)).toThrow();
});

it("does not disclose decisions or metadata to restricted, revoked or unrelated identities after warming search", () => {
  const { run, peers, propose, review } = setup();
  const approved = review(propose());
  const search = { op: "search_knowledge", query: "validateSession" };
  expect(run(search, charlie).decisions).toEqual([approved]);
  expect(run(search, charlie).decisions).toEqual([approved]);
  expect(
    run({ op: "search_knowledge", query: "session api" }, charlie).decisions,
  ).toEqual([approved]);
  expect(
    run({ op: "search_knowledge", query: "unrelated" }, charlie).decisions,
  ).toEqual([]);
  const sync = { op: "sync_knowledge" };
  expect(run(sync, charlie).decisions).toEqual([approved]);
  for (const identity of [
    eve,
    { ...alice, org: "beta" },
    { ...alice, project: "other" },
  ]) {
    expect(run(search, identity).decisions).toEqual([]);
    expect(run(sync, identity).decisions).toEqual([]);
    expect(() =>
      run({ op: "get_knowledge", id: approved.id }, identity),
    ).toThrow();
    expect(
      run({ op: "simulate_absence", user: "Alice" }, identity, true).impacts,
    ).toEqual([]);
  }
  peers.delete("Charlie");
  for (const input of [
    search,
    sync,
    { op: "get_knowledge", id: approved.id },
    { op: "dashboard" },
  ])
    expect(() => run(input, charlie, true)).toThrow();
});

it("atomically replaces decisions and prevents competing successors or broader audiences from taking over", () => {
  const { run, propose, review } = setup();
  const first = review(propose());
  const search = { op: "search_knowledge", query: "userId" };
  expect(run(search).decisions).toEqual([first]);
  const revised = {
    ...proposal,
    predecessor: first.id,
    title: "Switch to accountId",
    maintainers: ["Bob"],
  };
  expect(() =>
    propose({ ...revised, audience: [...proposal.audience, "Eve"] }),
  ).toThrow();
  const v2 = propose(revised);
  const rival = propose(revised);
  expect(run(search).decisions).toEqual([first]);
  const current = review(v2);
  expect(() => review(rival)).toThrow();
  expect(() => run({ op: "get_knowledge", id: first.id })).toThrow();
  expect(run({ op: "sync_knowledge" }, charlie).decisions).toEqual([current]);
  expect(run(search).decisions).toEqual([]);
  expect(run({ op: "dashboard" }, alice, true).decisions).toContainEqual(
    expect.objectContaining({ id: first.id, status: "superseded" }),
  );
});

it("simulates absence using approved, visible relationships without changing access", () => {
  const { run, propose, review, peers } = setup();
  const approved = review(propose());
  propose({ ...proposal, components: ["Private draft"] });
  const simulate = { op: "simulate_absence", user: "Alice" };
  expect(() => run(simulate, alice)).toThrow();
  expect(run(simulate, alice, true).impacts).toEqual(
    ["Billing", "Session API"].map((component) => ({
      component,
      remaining: ["Bob"],
      risk: expect.any(String),
      transfer: expect.any(String),
    })),
  );
  expect(peers.has("Alice")).toBe(true);
  expect(run({ op: "get_knowledge", id: approved.id }).decision).toEqual(
    approved,
  );
  peers.delete("Bob");
  expect(run(simulate, alice, true).impacts).toContainEqual(
    expect.objectContaining({ remaining: [] }),
  );
});
it("sends only fresh decisions to a retaining session and resets when identity, membership or retention changes", () => {
  const { run, peers, propose, review } = setup();
  const first = review(propose());
  const restored = run({ op: "sync_knowledge" }, charlie);
  expect(restored).toMatchObject({ reset: true, decisions: [first] });
  const delta = {
    op: "sync_knowledge",
    session: restored.session,
    retained: [{ id: first.id, revision: first.revision }],
  };
  expect(run(delta, charlie)).toMatchObject({ reset: false, decisions: [] });
  expect(run(delta, eve)).toMatchObject({ reset: true, decisions: [] });
  expect(run({ ...delta, retained: [] }, charlie)).toMatchObject({
    reset: true,
    decisions: [first],
  });
  const second = review(propose({ ...proposal, title: "Alternate migration" }));
  expect(run(delta, charlie)).toMatchObject({
    reset: false,
    decisions: [second],
  });
  peers.delete("Eve");
  expect(run(delta, charlie)).toMatchObject({
    reset: true,
    decisions: [second, first],
  });
  expect(run({ op: "sync_knowledge" }, charlie)).toMatchObject({
    reset: true,
    decisions: [second, first],
  });
});

it("rechecks publication rights at commit and restricts edits to authors or authorized people", () => {
  const { run, review, propose, peers } = setup();
  const original = propose();
  const change = {
    ...proposal,
    id: original.id,
    revision: 1,
    title: "Confirm API migration",
  };
  expect(() => run(change, bob)).toThrow();
  const edited = decision.parse(run(change, bob, true).decision);
  expect(edited).toMatchObject({ author: "Alice", revision: 2 });
  expect(() => review(original)).toThrow();
  peers.delete("Charlie");
  expect(() => review(edited)).toThrow();
  expect(
    run({ op: "search_knowledge", query: "migration" }, alice),
  ).toMatchObject({ decisions: [] });
});

it("allows one of two racing reviewers to publish and records exactly one approval", async () => {
  const dir = mkdtempSync(join(tmpdir(), "otter-review-"));
  const file = join(dir, "review.db");
  const db = new DatabaseSync(file, { timeout: 1000 });
  const workers: Worker[] = [];
  try {
    db.exec(knowledgeSql);
    const run = (input: unknown) =>
      Transaction.run(db, (tx) =>
        knowledge(tx, alice, new Set(["Alice", "Bob", "Charlie"]), true, input),
      );
    const pending = decision.parse(run(proposal).decision);
    const input = {
      op: "review_decision",
      id: pending.id,
      revision: pending.revision,
      action: "approve",
    };
    const barrier = new Int32Array(new SharedArrayBuffer(4));
    const ready = [bob, charlie].map((actor) => {
      const worker = new Worker(
        `
const {workerData:d,parentPort}=require("node:worker_threads")
const {DatabaseSync}=require("node:sqlite")
const {knowledge}=require(d.module+"/knowledge.js")
const {Transaction}=require(d.module+"/database.js")
const db=new DatabaseSync(d.file,{timeout:1000})
parentPort.postMessage("ready")
Atomics.wait(d.barrier,0,0,5000)
try{
Transaction.run(db,tx=>knowledge(tx,d.actor,new Set(["Alice","Bob","Charlie"]),true,d.input))
parentPort.postMessage("published")
}catch(error){parentPort.postMessage(error.message)}
finally{db.close()}
`,
        {
          eval: true,
          workerData: {
            input,
            actor,
            file,
            barrier,
            module: join(process.cwd(), "modules/communication/dist"),
          },
        },
      );
      workers.push(worker);
      return once(worker, "message");
    });
    await Promise.all(ready);
    const results = Promise.all(
      workers.map((worker) => once(worker, "message")),
    );
    Atomics.store(barrier, 0, 1);
    Atomics.notify(barrier, 0);
    expect((await results).flat().sort()).toEqual([
      "Invalid, unauthorized or stale knowledge request",
      "published",
    ]);
    expect(run({ op: "dashboard" }).activity).toHaveLength(2);
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 15000);

it("rolls back supersession and grants if building the new retrieval index fails", () => {
  const { run, review, propose, db } = setup();
  const current = review(propose());
  const newer = propose({
    ...proposal,
    title: "Revised migration",
    predecessor: current.id,
  });
  db.exec(
    "CREATE TRIGGER abort_index BEFORE INSERT ON knowledge_vectors BEGIN SELECT RAISE(ABORT,'index unavailable'); END",
  );
  expect(() => review(newer)).toThrow("index unavailable");
  expect(run({ op: "get_knowledge", id: current.id }).decision).toEqual(
    current,
  );
  expect(run({ op: "sync_knowledge" }).decisions).toEqual([current]);
  expect(() => run({ op: "get_knowledge", id: newer.id })).toThrow();
  db.exec("DROP TRIGGER abort_index");
  expect(review(newer).status).toBe("approved");
});
it("allows a successor after departure while requiring the current original audience at proposal and publication", () => {
  const { run, review, propose, peers } = setup();
  const original = review(propose());
  const replacement = {
    ...proposal,
    predecessor: original.id,
    audience: ["Alice", "Bob"],
  };
  expect(() => propose(replacement)).toThrow();
  peers.delete("Charlie");
  expect(() =>
    propose({ ...replacement, audience: ["Alice", "Bob", "Eve"] }),
  ).toThrow();
  const draft = propose(replacement);
  peers.add("Charlie");
  expect(() => review(draft)).toThrow();
  expect(run({ op: "get_knowledge", id: original.id }).decision).toEqual(
    original,
  );
  peers.delete("Charlie");
  const current = review(draft);
  expect(run({ op: "sync_knowledge" }).decisions).toEqual([current]);
  expect(() => run({ op: "get_knowledge", id: current.id }, charlie)).toThrow();
});

it("records only authorized read metadata, including cached hits, and limits it to owner and reader", () => {
  const { run, review, propose, peers, db } = setup();
  const pending = propose();
  const get = { op: "get_knowledge", id: pending.id };
  run(get, bob, true);
  expect(() => run(get, charlie)).toThrow();
  const entry = review(pending);
  const sync = { op: "sync_knowledge" };
  const search = { op: "search_knowledge", query: "validateSession" };
  run(get, charlie);
  run(search, charlie);
  run(search, charlie);
  const restored = run(sync, charlie);
  run(
    {
      ...sync,
      session: restored.session,
      retained: [{ id: entry.id, revision: entry.revision }],
    },
    charlie,
  );
  expect(() => run(get, eve)).toThrow();
  expect(run(search, eve).decisions).toEqual([]);
  const actions = [
    "get_knowledge",
    "search_knowledge",
    "search_knowledge",
    "sync_knowledge",
  ];
  for (const viewer of [alice, charlie]) {
    const log = z
      .array(
        z.strictObject({
          user: z.string(),
          action: z.string(),
          at: z.iso.datetime(),
          id: z.uuid(),
        }),
      )
      .parse(run({ op: "dashboard" }, viewer, true).activity);
    const reads = log.filter((event) => event.action.endsWith("_knowledge"));
    expect(reads.map((e) => e.action).sort()).toEqual(actions);
    expect(reads.every((e) => e.user === "Charlie" && e.id === entry.id)).toBe(
      true,
    );
  }
  expect(run({ op: "dashboard" }, bob, true).activity).toHaveLength(2);
  for (const identity of [
    eve,
    { ...alice, org: "beta" },
    { ...alice, project: "other" },
  ])
    expect(run({ op: "dashboard" }, identity, true).activity).toEqual([]);
  const rows = db.prepare("SELECT * FROM knowledge_access").all();
  expect(rows).toHaveLength(4);
  for (const secret of [
    search.query,
    proposal.title,
    proposal.rationale,
    ...proposal.evidence,
  ])
    expect(JSON.stringify(rows)).not.toContain(secret);
  peers.delete("Charlie");
  expect(() => run({ op: "dashboard" }, charlie, true)).toThrow();
});
it("preserves the predecessor across edits and denies retargeting before supersession", () => {
  const { run, review, propose } = setup();
  const prior = review(propose());
  const unrelated = review(propose({ ...proposal, title: "Another decision" }));
  const draft = propose({ ...proposal, predecessor: prior.id });
  const edit = {
    ...proposal,
    id: draft.id,
    revision: draft.revision,
    title: "Revised replacement",
  };
  expect(() => propose({ ...edit, predecessor: unrelated.id })).toThrow();
  const revised = propose(edit);
  expect(revised.predecessor).toBe(prior.id);
  const current = review(revised);
  expect(run({ op: "sync_knowledge" }).decisions).toEqual([current, unrelated]);
  expect(() => run({ op: "get_knowledge", id: prior.id })).toThrow();
});

it("ranks exact decision IDs alongside visible citations and drops superseded matches", () => {
  const { run, propose, review } = setup();
  const target = review(propose());
  const citation = review(
    propose({ ...proposal, rationale: "See " + target.id }),
  );
  review(
    propose({ ...proposal, rationale: target.id, audience: ["Alice", "Bob"] }),
  );
  const search = { op: "search_knowledge", query: target.id };
  expect(run(search, charlie).decisions).toEqual([target, citation]);
  review(propose({ ...proposal, predecessor: target.id }));
  expect(run(search, charlie).decisions).toEqual([citation]);
  expect(run(search, eve).decisions).toEqual([]);
});

it("requires explicit complete retention and resets cursors after access changes", () => {
  const { run, peers, propose, review } = setup();
  const first = review(propose());
  const op = "sync_knowledge";
  const { session } = run({ op }, charlie);
  const cursor = { op, session, retainedAll: true };
  expect(run(cursor, charlie)).toMatchObject({ reset: false, decisions: [] });
  expect(run(cursor, eve)).toMatchObject({ reset: true, decisions: [] });
  expect(run({ op, session }, charlie)).toMatchObject({
    reset: true,
    decisions: [first],
  });
  expect(run({ ...cursor, retainedAll: false }, charlie)).toMatchObject({
    reset: true,
    decisions: [first],
  });
  expect(() => run({ ...cursor, retained: [] }, charlie)).toThrow();
  peers.delete("Eve");
  expect(run(cursor, charlie)).toMatchObject({
    reset: true,
    decisions: [first],
  });
  const fresh = run({ op }, charlie);
  peers.delete("Charlie");
  review(
    propose({ ...proposal, predecessor: first.id, audience: ["Alice", "Bob"] }),
  );
  peers.add("Charlie");
  expect(run({ ...cursor, session: fresh.session }, charlie)).toMatchObject({
    reset: true,
    decisions: [],
  });
});

it("keeps an exact ID first when five newer decisions cite it as evidence", () => {
  const { run, propose, review } = setup();
  const target = review(propose());
  const citations = Array.from({ length: 5 }, () =>
    review(propose({ ...proposal, evidence: [target.id] })),
  );
  expect(
    run({ op: "search_knowledge", query: target.id }, charlie).decisions,
  ).toEqual([target, ...citations.reverse().slice(0, 4)]);
});
