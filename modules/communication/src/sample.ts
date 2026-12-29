import { randomUUID } from "node:crypto";
import type { openStore } from "./store.js";
import { decision } from "./knowledge-contracts.js";
import { z } from "zod";

export function sampleWorkspace() {
  const member = (user: string) => ({
    org: "Sample",
    project: "Northstar",
    user,
    token: randomUUID(),
  });
  const alice = member("Alice"),
    bob = member("Bob"),
    charlie = member("Charlie");
  const members = [alice, bob, charlie, member("Eve")] as const;
  const human = member("Alice");
  return {
    members,
    humans: [human] as const,
    database: ":memory:",
    port: 0,
    maxTurns: 6,
    busyTimeoutMs: 500,
  };
}

export function populate(
  store: ReturnType<typeof openStore>,
  config: ReturnType<typeof sampleWorkspace>,
) {
  const [alice, bob, charlie] = config.members;
  if (!alice || !bob || !charlie) throw Error("Sample members missing");
  const audience = [alice.user, bob.user, charlie.user];
  const base = {
    op: "register_task",
    symbol: "validateSession",
    field: "userId",
    action: "read",
  };
  const parseTask = z.object({ task: z.string() });
  store.run(alice, {
    ...base,
    branch: "session-v2",
    file: "src/auth/session.ts",
    action: "remove",
    summary: "Rename userId to accountId",
  });
  const billing = parseTask.parse(
    store.run(bob, {
      ...base,
      branch: "billing-retry",
      file: "src/billing/invoice.ts",
      summary: "Retry failed invoices",
    }),
  );
  const job = parseTask.parse(
    store.run(charlie, {
      ...base,
      branch: "identity-sync",
      file: "src/jobs/sync.ts",
      summary: "Refresh account details",
      symbol: "getAccount",
      field: "accountId",
    }),
  );
  store.run(bob, {
    op: "send_message",
    task: billing.task,
    event: "billing",
    recipient: "Alice",
    content:
      "Can we keep userId until the invoice worker starts reading accountId?",
  });
  store.run(charlie, {
    op: "send_message",
    task: job.task,
    event: "sync",
    recipient: "Alice",
    content: "Which account field should the nightly import use?",
  });
  function add(
    title: string,
    rationale: string,
    evidence: string[],
    components: string[],
    maintainers: string[],
    approved: boolean,
  ) {
    const proposal = decision.parse(
      store.run(bob, {
        op: "propose_decision",
        title,
        rationale,
        evidence,
        audience,
        components,
        maintainers,
      })["decision"],
    );
    if (approved)
      store.human(alice, {
        op: "review_decision",
        action: "approve",
        id: proposal.id,
        revision: proposal.revision,
      });
  }
  add(
    "Use accountId for new integrations",
    "The account service provides a stable identifier across session renewals.",
    ["src/accounts/model.ts:18", "src/auth/session.ts:42"],
    ["Accounts", "Session API"],
    ["Alice"],
    true,
  );
  add(
    "Reuse invoice keys on retries",
    "A retry must reuse the original key to prevent duplicate charges.",
    ["src/billing/invoice.ts:63", "tests/invoices.test.ts:88"],
    ["Billing", "Invoice worker"],
    ["Alice", "Bob"],
    true,
  );
  add(
    "Refresh imports after session renewal",
    "The nightly import reads the account after the current session is verified.",
    ["src/jobs/sync.ts:28"],
    ["Session API", "Imports"],
    ["Charlie"],
    true,
  );
  add(
    "Keep userId during the billing migration",
    "The invoice worker still reads userId. Return both fields until the billing release switches to accountId, then retire the old field.",
    ["src/auth/session.ts:42", "src/billing/invoice.ts:63"],
    ["Session API", "Billing"],
    ["Alice", "Bob"],
    false,
  );
  add(
    "Retry failed imports once",
    "A single retry covers transient timeouts without replaying the whole batch.",
    ["src/jobs/sync.ts:51"],
    ["Imports"],
    ["Charlie"],
    false,
  );
}
