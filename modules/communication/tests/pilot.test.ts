import { openStore } from "../src/store.js";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { it, expect } from "vitest";
import { z } from "zod";
import { serve } from "../src/public.js";

const proposal = {
  title: "Maintain session compatibility",
  rationale: "Billing reads userId during migration",
  evidence: ["session.ts:12", "billing.ts:7"],
  audience: ["Alice", "Bob", "Charlie"],
  components: ["session", "billing"],
  maintainers: ["Alice", "Bob"],
};
const decisionResult = z.object({
  decision: z.object({
    id: z.string().min(1),
    revision: z.number().int().positive(),
    status: z.string(),
  }),
});

async function pilot() {
  const identity = (user: string) => ({
    org: "North",
    project: "Checkout",
    user,
    token: randomUUID(),
  });
  const alice = identity("Alice"),
    bob = identity("Bob"),
    charlie = identity("Charlie"),
    eve = identity("Eve");
  const outsider = { ...identity("Charlie"), org: "South" };
  const members = [alice, bob, charlie, eve, outsider];
  const human = identity("Alice");
  const server = serve(() => ({
    members,
    humans: [human],
    database: ":memory:",
    port: 0,
    busyTimeoutMs: 500,
    maxTurns: 6,
  }));
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw Error("Missing pilot address");
  const origin = "http://127.0.0.1:" + address.port;
  const clients: Client[] = [];
  function post(
    actor: typeof alice,
    path: string,
    body: object,
    from?: string,
  ) {
    return fetch(origin + path, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + actor.token,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(from ? { Origin: from } : {}),
      },
      body: JSON.stringify(body),
    });
  }
  async function api(body: object) {
    const response = await post(human, "/api", body, origin);
    expect(response.status).toBe(200);
    return response.json() as Promise<unknown>;
  }
  async function connect(actor: typeof alice) {
    const client = new Client({ name: "pilot-qa", version: "1.0" });
    clients.push(client);
    await client.connect(
      new StreamableHTTPClientTransport(new URL("/mcp", origin), {
        requestInit: { headers: { Authorization: "Bearer " + actor.token } },
      }),
    );
    return client;
  }
  async function close() {
    await Promise.all(clients.map((c) => c.close()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  return {
    alice,
    bob,
    charlie,
    eve,
    outsider,
    human,
    members,
    connect,
    post,
    api,
    close,
  };
}
async function call(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<unknown> {
  const result = await client.callTool({ name, arguments: args });
  expect(result.isError).not.toBe(true);
  const text = z
    .object({
      content: z.tuple([
        z.object({ type: z.literal("text"), text: z.string() }),
      ]),
    })
    .parse(result);
  return JSON.parse(text.content[0].text);
}
function expectPrivate(value: unknown, id: string) {
  const raw = JSON.stringify(value);
  for (const secret of [
    id,
    proposal.title,
    proposal.rationale,
    ...proposal.evidence,
  ])
    expect(raw).not.toContain(secret);
}
it("requires a human review of the exact current revision, then retrieves its evidence in a fresh MCP session", async () => {
  const p = await pilot();
  try {
    const alice = await p.connect(p.alice);
    const names = (await alice.listTools()).tools.map((tool) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "propose_decision",
        "get_knowledge",
        "search_knowledge",
        "sync_knowledge",
      ]),
    );
    expect(names).not.toContain("review_decision");
    const pending = decisionResult.parse(
      await call(alice, "propose_decision", proposal),
    ).decision;
    expect(pending.status).toBe("proposed");
    const { id, revision } = pending;
    expect(await p.api({ op: "dashboard" })).toMatchObject({
      decisions: expect.arrayContaining([expect.objectContaining(pending)]),
    });
    const review = {
      op: "review_decision",
      id,
      revision,
      action: "approve",
      note: "Retain the field for billing migration",
    };
    expect([401, 403]).toContain(
      (await p.post(p.alice, "/api", review)).status,
    );
    expect([401, 403]).toContain(
      (await p.post(p.human, "/api", review, "https://untrusted.example"))
        .status,
    );
    expect([401, 403]).toContain(
      (
        await p.post(p.human, "/mcp", {
          id: 1,
          jsonrpc: "2.0",
          method: "tools/list",
        })
      ).status,
    );
    const attempted = await alice.callTool({
      name: "review_decision",
      arguments: { id, revision, action: "approve" },
    });
    expect(attempted.isError).toBe(true);
    const bob = await p.connect(p.bob);
    expectPrivate(await call(bob, "sync_knowledge"), id);
    const rationale = "Keep userId until every billing reader has migrated";
    const edited = decisionResult.parse(
      await call(alice, "propose_decision", {
        ...proposal,
        id,
        revision,
        rationale,
      }),
    ).decision;
    expect(edited.id).toBe(id);
    expect(edited.revision).toBeGreaterThan(revision);
    expect([400, 403, 409]).toContain(
      (await p.post(p.human, "/api", review)).status,
    );
    expectPrivate(await call(bob, "sync_knowledge"), id);
    expect(await p.api({ ...review, revision: edited.revision })).toMatchObject(
      { decision: { id, status: "approved" } },
    );
    const charlie = await p.connect(p.charlie);
    expect(
      await call(charlie, "search_knowledge", { query: "userId" }),
    ).toMatchObject({ decisions: [{ id, status: "approved" }] });
    const current = {
      id,
      status: "approved",
      rationale,
      evidence: proposal.evidence,
    };
    expect(await call(charlie, "get_knowledge", { id })).toMatchObject({
      decision: current,
    });
    const fresh = await p.connect(p.charlie);
    const initial = await call(fresh, "sync_knowledge");
    expect(initial).toMatchObject({
      reset: true,
      decisions: [{ id, status: "approved" }],
    });
    const cursor = z.object({ session: z.string().min(1) });
    const delta = await call(fresh, "sync_knowledge", {
      session: cursor.parse(initial).session,
      retainedAll: true,
    });
    expect(delta).toMatchObject({ reset: false, decisions: [] });
    expect(
      await call(fresh, "sync_knowledge", {
        session: cursor.parse(delta).session,
      }),
    ).toMatchObject({ reset: true, decisions: [current] });
    expect(await call(fresh, "get_knowledge", { id })).toMatchObject({
      decision: current,
    });
  } finally {
    await p.close();
  }
});
it("isolates audiences and tenants after warm reads, simulates absence without revoking access, and enforces real revocation", async () => {
  const p = await pilot();
  try {
    const alice = await p.connect(p.alice);
    const { id, revision } = decisionResult.parse(
      await call(alice, "propose_decision", proposal),
    ).decision;
    await p.api({
      op: "review_decision",
      id,
      revision,
      action: "approve",
      note: "Both services use this interface",
    });
    const charlie = await p.connect(p.charlie);
    expect(await call(charlie, "get_knowledge", { id })).toMatchObject({
      decision: {
        id,
        components: proposal.components,
        maintainers: proposal.maintainers,
      },
    });
    expect(
      await call(charlie, "search_knowledge", { query: "userId" }),
    ).toMatchObject({ decisions: [{ id }] });
    for (const member of [p.eve, p.outsider]) {
      const restricted = await p.connect(member);
      expectPrivate(
        await call(restricted, "search_knowledge", { query: "userId" }),
        id,
      );
      expectPrivate(await call(restricted, "sync_knowledge"), id);
      const denied = await restricted.callTool({
        name: "get_knowledge",
        arguments: { id },
      });
      expect(denied.isError).toBe(true);
      expectPrivate(denied, id);
    }
    const report = await p.api({ op: "simulate_absence", user: "Alice" });
    expect(report).toMatchObject({
      impacts: expect.arrayContaining(
        proposal.components.map((component) =>
          expect.objectContaining({
            component,
            remaining: ["Bob"],
            risk: expect.stringMatching(/\S/),
            transfer: expect.stringMatching(/\S/),
          }),
        ),
      ),
    });
    expect(await call(alice, "get_knowledge", { id })).toMatchObject({
      decision: { id, status: "approved" },
    });
    p.members.splice(p.members.indexOf(p.charlie), 1);
    for (const [name, args] of [
      ["get_knowledge", { id }],
      ["search_knowledge", { query: "userId" }],
      ["sync_knowledge", {}],
    ] as const) {
      const response = await p.post(p.charlie, "/mcp", {
        id: 1,
        jsonrpc: "2.0",
        method: "tools/call",
        params: { name, arguments: args },
      });
      expect([401, 403]).toContain(response.status);
      expectPrivate(await response.text(), id);
    }
  } finally {
    await p.close();
  }
});
it("keeps a rejected replacement private and supersedes the current decision only after human approval", async () => {
  const p = await pilot();
  try {
    const writer = await p.connect(p.alice);
    const reader = await p.connect(p.bob);
    const propose = async (fields: object) =>
      decisionResult.parse(
        await call(writer, "propose_decision", { ...proposal, ...fields }),
      ).decision;
    const review = (
      candidate: z.infer<typeof decisionResult>["decision"],
      action: "approve" | "reject",
    ) =>
      p.api({
        op: "review_decision",
        id: candidate.id,
        revision: candidate.revision,
        action,
        note:
          action === "approve"
            ? "Reviewed both source locations"
            : "Wait for billing rollout",
      });
    const initial = await propose({});
    await review(initial, "approve");
    const discarded = await propose({
      predecessor: initial.id,
      title: "Withdraw the compatibility field",
    });
    expect(await review(discarded, "reject")).toMatchObject({
      decision: { id: discarded.id, status: "rejected" },
    });
    expect(await p.api({ op: "dashboard" })).toMatchObject({
      decisions: expect.arrayContaining([
        expect.objectContaining({ id: discarded.id, status: "rejected" }),
      ]),
    });
    const replacement = await propose({
      predecessor: initial.id,
      title: "Migrate billing to accountId",
    });
    expect(
      await call(reader, "search_knowledge", { query: "userId" }),
    ).toMatchObject({ decisions: [{ id: initial.id, status: "approved" }] });
    await review(replacement, "approve");
    expect(
      await call(reader, "search_knowledge", { query: "userId" }),
    ).toMatchObject({
      decisions: [{ id: replacement.id, status: "approved" }],
    });
    expect(await call(reader, "sync_knowledge")).toMatchObject({
      decisions: [{ id: replacement.id, status: "approved" }],
    });
    expect(await p.api({ op: "dashboard" })).toMatchObject({
      decisions: expect.arrayContaining([
        expect.objectContaining({ id: initial.id, status: "superseded" }),
      ]),
    });
  } finally {
    await p.close();
  }
});
it("scopes a human queue to owned tasks, respects paused sharing and delivers incoming questions once", async () => {
  const p = await pilot();
  try {
    const alice = await p.connect(p.alice),
      bob = await p.connect(p.bob);
    const fields = {
      branch: "migration",
      file: "session.ts",
      symbol: "validateSession",
      field: "userId",
      summary: "Migrate session response",
      action: "remove",
    };
    const task = z.object({ task: z.string() });
    const own = task.parse(await call(alice, "register_task", fields));
    const peer = task.parse(
      await call(bob, "register_task", {
        ...fields,
        action: "read",
        file: "billing.ts",
      }),
    );
    const message = {
      task: peer.task,
      recipient: "Alice",
      event: "question",
      content: "Can we keep userId?",
    };
    await call(bob, "send_message", message);
    const dashboard = { op: "dashboard" };
    expect(await p.api(dashboard)).toMatchObject({
      tasks: [own],
      matches: [{ ...peer, ownTask: own.task, impact: "incompatible" }],
      history: [{ status: "delivered" }],
    });
    await p.api({ op: "acknowledge", sender: "Bob", event: "question" });
    expect(await call(bob, "send_message", message)).toMatchObject({
      status: "acknowledged",
    });
    await p.api({
      op: "dismiss_match",
      task: own.task,
      revision: 1,
      other: peer.task,
      otherRevision: 1,
    });
    const preferences = {
      op: "preferences",
      summary: "Share after review",
      sharing: false,
    };
    await p.api(preferences);
    expect(await p.api(dashboard)).toMatchObject({
      sharing: false,
      summary: preferences.summary,
      matches: [],
      dismissed: [{ ...peer, ownTask: own.task }],
      history: [{ status: "acknowledged" }],
    });
    expect(
      (await alice.callTool({ name: "register_task", arguments: fields }))
        .isError,
    ).toBe(true);
    expect(
      (
        await alice.callTool({
          name: "send_message",
          arguments: {
            ...message,
            recipient: "Bob",
            event: "blocked",
            task: own.task,
          },
        })
      ).isError,
    ).toBe(true);
    const edit = { ...preferences, sharing: true, task: own.task, revision: 1 };
    await p.api(edit);
    expect(await call(bob, "find_related_work", peer)).toMatchObject({
      matches: [{ summary: preferences.summary, revision: 2 }],
    });
    expect(
      (await p.post(p.human, "/api", { ...edit, summary: "stale" })).status,
    ).toBe(409);
    expect(
      task.parse(await call(alice, "register_task", fields)).task,
    ).not.toBe(own.task);
    p.members.splice(p.members.indexOf(p.alice), 1);
    expect((await p.post(p.human, "/api", dashboard)).status).toBe(401);
  } finally {
    await p.close();
  }
});
it("keeps pending questions visible when recent history exceeds a page", () => {
  const members = [
    { user: "Alice", project: "App", org: "Example" },
    { user: "Bob", project: "App", org: "Example" },
  ];
  const [alice, bob] = members;
  if (!alice || !bob) throw Error();
  const store = openStore(":memory:", () => members, 150, 100);
  try {
    const { task } = store.run(bob, {
      op: "register_task",
      summary: "Renew sessions",
      symbol: "session",
      file: "session.ts",
      action: "read",
      field: "id",
      branch: "feature",
    });
    for (let i = 0; i <= 100; i++)
      store.run(bob, {
        op: "send_message",
        task,
        event: String(i),
        recipient: "Alice",
        content: "Question " + i,
      });
    expect(store.human(alice, { op: "dashboard" }).history).toHaveLength(101);
  } finally {
    store.close();
  }
});
