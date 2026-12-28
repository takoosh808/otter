import { request } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import { serve } from "../src/public.js";

it("persists an offline message, rejects spoofed and revoked callers, and limits negotiation", async () => {
  const dir = mkdtempSync(join(tmpdir(), "communication-"));
  const alice = {
    org: "demo",
    project: "app",
    user: "Alice",
    token: randomUUID(),
  };
  const bob = { ...alice, user: "Bob", token: randomUUID() };
  const eve = { ...bob, org: "outside", token: randomUUID() };
  const members = [alice, bob, eve];
  const start = () =>
    serve(() => ({
      database: join(dir, "private", "test.db"),
      members,
      port: 0,
      maxTurns: 2,
      busyTimeoutMs: 500,
    }));
  let server = start();
  async function stop() {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  async function call(actor: typeof alice, name: string, args: object) {
    const address = server.address();
    if (!address || typeof address === "string") throw Error();
    const response = await fetch("http://127.0.0.1:" + address.port + "/mcp", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + actor.token,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    if (!response.ok) return response.status;
    const { result } = await response.json();
    return result.isError ? "denied" : JSON.parse(result.content[0].text);
  }
  try {
    await once(server, "listening");
    expect(
      await call(alice, "register_task", { summary: "a".repeat(65536) }),
    ).toBe(413);
    const address = server.address();
    if (!address || typeof address === "string") throw Error();
    const status = await new Promise((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: address.port,
          path: "/mcp",
          method: "POST",
          headers: {
            Authorization: "Bearer " + alice.token,
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
          },
        },
        (response) => {
          response.resume();
          resolve(response.statusCode);
        },
      );
      req.on("error", reject);
      req.write("a".repeat(32768));
      req.end("b".repeat(32769));
    });
    expect(status).toBe(413);
    const fields = {
      summary: "session",
      branch: "main",
      file: "session.ts",
      symbol: "validateSession",
      field: "userId",
      action: "remove",
    };
    expect(await call(alice, "register_task", { ...fields, user: "Bob" })).toBe(
      "denied",
    );
    expect(
      await call(alice, "register_task", {
        ...fields,
        summary: "password=private",
      }),
    ).toBe("denied");
    expect(
      await call(alice, "register_task", { ...fields, summary: alice.token }),
    ).toBe("denied");
    const a = await call(alice, "register_task", fields);
    const b = await call(bob, "register_task", {
      ...fields,
      file: "invoice.ts",
      summary: "unrelated",
      symbol: "total",
    });
    const sync = { task: b.task };
    expect(await call(eve, "sync_context", sync)).toBe("denied");
    const send = {
      task: a.task,
      recipient: "Bob",
      event: "first",
      content: "check compatibility",
    };
    expect(await call(alice, "send_message", send)).toMatchObject({
      status: "queued",
    });
    await stop();
    server = start();
    await once(server, "listening");
    expect(await call(bob, "sync_context", sync)).toMatchObject({
      matches: [],
      pending: [{ event: "first", status: "delivered" }],
    });
    expect(
      await call(alice, "send_message", { ...send, event: "second" }),
    ).toMatchObject({ humanReview: true });
    expect(
      await call(alice, "send_message", { ...send, event: "third" }),
    ).toMatchObject({ status: "human review required" });
    members.splice(1, 1);
    expect(await call(bob, "sync_context", sync)).toBe(401);
    expect(await call(alice, "sync_context", { task: a.task })).toMatchObject({
      history: [],
    });
  } finally {
    await stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
