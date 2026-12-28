import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { once } from "node:events";
import { expect, it } from "vitest";
import { openStore } from "../src/store.js";

const alice = { org: "demo", project: "billing", user: "Alice" };
const bob = { ...alice, user: "Bob" };
const members = [alice, bob];
const task = {
  op: "register_task",
  summary: "migration",
  file: "session.ts",
  branch: "main",
  symbol: "validateSession",
  field: "userId",
  action: "read",
};

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "otter-atomic-"));
  const path = join(dir, "private", "events.db");
  const store = openStore(path, () => members, 6, 1000);
  const db = new DatabaseSync(path, { timeout: 1000 });
  const sender = store.run(alice, task);
  const receiver = store.run(bob, task);
  const send = {
    op: "send_message",
    task: sender.task,
    recipient: "Bob",
    event: "retry",
    content: "Keep userId",
  };
  return {
    db,
    store,
    path,
    send,
    sync: () => store.run(bob, { op: "sync_context", task: receiver.task }),
    close() {
      store.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

it.each(["ABORT", "ROLLBACK"])(
  "preserves write errors and recovers after SQLite %s",
  (failure) => {
    const f = setup();
    try {
      f.db.exec(
        `CREATE TRIGGER fail_usage BEFORE UPDATE ON usage BEGIN SELECT RAISE(${failure},'usage failure'); END`,
      );
      expect(() => f.store.run(alice, f.send)).toThrow("usage failure");
      expect(
        f.db.prepare("SELECT count(*) AS n FROM events").get(),
      ).toMatchObject({ n: 0 });
      f.db.exec("DROP TRIGGER fail_usage");
      expect(f.store.run(alice, f.send)).toMatchObject({ status: "queued" });
      expect(f.sync().pending).toHaveLength(1);
    } finally {
      f.close();
    }
  },
);

it("serializes two identical retries waiting behind another SQLite writer", async () => {
  const f = setup();
  const workers: Worker[] = [];
  const ready: Promise<unknown>[] = [];
  const barrier = new Int32Array(new SharedArrayBuffer(4));
  try {
    for (let i = 0; i < 2; i++) {
      const worker = new Worker(
        `
const {parentPort,workerData:d}=require("node:worker_threads")
const {openStore}=require(d.module)
const store=openStore(d.path,()=>d.members,6,1000)
parentPort.once("message",()=>{
Atomics.add(d.barrier,0,1);Atomics.notify(d.barrier,0);
try{parentPort.postMessage(store.run(d.members[0],d.send))}finally{store.close()}
})
parentPort.postMessage("ready")
`,
        {
          eval: true,
          workerData: {
            barrier,
            path: f.path,
            members,
            send: f.send,
            module: join(process.cwd(), "modules/communication/dist/store.js"),
          },
        },
      );
      workers.push(worker);
      ready.push(once(worker, "message"));
    }
    await Promise.all(ready);
    f.db.exec("BEGIN IMMEDIATE");
    const done = Promise.all(workers.map((worker) => once(worker, "message")));
    for (const worker of workers) worker.postMessage("send");
    try {
      for (let started = 0; started < workers.length; started++) {
        expect(Atomics.wait(barrier, 0, started, 2000)).not.toBe("timed-out");
      }
      Atomics.wait(barrier, 0, workers.length, 50);
    } finally {
      f.db.exec("COMMIT");
    }
    expect(await done).toMatchObject([
      [{ status: "queued" }],
      [{ status: "queued" }],
    ]);
    expect(f.sync().pending).toHaveLength(1);
    expect(() =>
      f.store.run(alice, { ...f.send, content: "Changed" }),
    ).toThrow();
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
    f.close();
  }
}, 15000);

it("recovers when a deferred constraint fails at commit", () => {
  const f = setup();
  try {
    f.db.exec(`
CREATE TABLE reference_ids(id INTEGER PRIMARY KEY);
CREATE TABLE deferred_ids(id INTEGER REFERENCES reference_ids(id) DEFERRABLE INITIALLY DEFERRED);
CREATE TRIGGER fail_commit AFTER INSERT ON events BEGIN INSERT INTO deferred_ids VALUES(1); END;
`);
    expect(() => f.store.run(alice, f.send)).toThrow(/foreign key/i);
    expect(f.sync().pending).toEqual([]);
    f.db.exec("DROP TRIGGER fail_commit");
    expect(f.store.run(alice, f.send)).toMatchObject({ status: "queued" });
    expect(f.sync().pending).toHaveLength(1);
  } finally {
    f.close();
  }
});
it("returns a lock error after the configured wait and permits a later retry", () => {
  const f = setup();
  try {
    f.db.exec("BEGIN IMMEDIATE");
    expect(() => f.store.run(alice, f.send)).toThrow(/locked/);
    f.db.exec("ROLLBACK");
    expect(f.store.run(alice, f.send)).toMatchObject({ status: "queued" });
    expect(f.sync().pending).toHaveLength(1);
  } finally {
    f.close();
  }
}, 15000);
