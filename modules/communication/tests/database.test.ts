import { it, expect } from "vitest";
import { openDatabase } from "../src/database.js";
it("invalidates retained transaction access before the next operation", () => {
  const db = openDatabase(":memory:", 500);
  try {
    const { tx } = db.run((tx) => ({ tx }));
    db.run((active) => {
      expect(() => tx.get("SELECT 1")).toThrow("Transaction ended");
      return { active: Boolean(active) };
    });
  } finally {
    db.close();
  }
});
it.each([0, -1, 1.5, 1001, Number.NaN])(
  "rejects an invalid busy timeout %s",
  (timeout) => {
    expect(() => openDatabase(":memory:", timeout)).toThrow();
  },
);
