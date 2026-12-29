import { expect, it } from "vitest";
import { decision } from "../src/knowledge-contracts.js";
import { openStore } from "../src/store.js";

it("syncs 1,001 unchanged decisions without replay and denies revoked readers", () => {
  const alice = { org: "North", project: "Checkout", user: "Alice" };
  const bob = { ...alice, user: "Bob" };
  const members = [alice, bob];
  const store = openStore(":memory:", () => members, 6, 100);
  try {
    function publish(i: number) {
      const draft = store.human(alice, {
        op: "propose_decision",
        title: "Session compatibility " + i,
        rationale: "Billing still reads userId",
        evidence: ["billing.ts:7"],
        audience: ["Alice", "Bob"],
        components: ["billing"],
        maintainers: ["Alice"],
      });
      const { id, revision } = decision.parse(draft.decision);
      const approved = store.human(alice, {
        op: "review_decision",
        id,
        revision,
        action: "approve",
        note: "Keep the field during migration",
      });
      return approved.decision;
    }
    for (let i = 0; i < 1001; i++) publish(i);
    const initial = store.run(bob, { op: "sync_knowledge" });
    const records = decision.array().parse(initial.decisions);
    expect(records).toHaveLength(1001);
    const target = records.at(-1);
    if (!target) throw Error("Missing approved decision");
    const search = { op: "search_knowledge", query: target.id };
    expect(store.run(bob, search).decisions).toEqual([target]);
    const sync = {
      op: "sync_knowledge",
      session: initial.session,
    };
    const retained = records.map(({ id, revision }) => ({ id, revision }));
    expect(() => store.run(bob, { ...sync, retained })).toThrow(/1000/);
    const delta = store.run(bob, { ...sync, retainedAll: true });
    expect(delta).toMatchObject({ reset: false, decisions: [] });
    const added = publish(1001);
    const changed = store.run(bob, {
      ...sync,
      session: delta.session,
      retainedAll: true,
    });
    expect(changed).toMatchObject({ reset: false, decisions: [added] });
    const restored = store.run(bob, { ...sync, session: changed.session });
    expect(restored.reset).toBe(true);
    expect(restored.decisions).toHaveLength(1002);
    expect(restored.decisions).toContainEqual(target);
    expect(restored.decisions).toContainEqual(added);
    members.pop();
    expect(() => store.run(bob, search)).toThrow();
    expect(() =>
      store.run(bob, { ...sync, session: restored.session, retainedAll: true }),
    ).toThrow();
  } finally {
    store.close();
  }
});
