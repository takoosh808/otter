import { expect, it } from "vitest";
import { currentSimulation } from "../src/absence.js";

it("discards simulated ownership after a refresh or change of subject", () => {
  const snapshot = 1;
  const impacts = [
    {
      component: "Billing",
      remaining: ["Bob"],
      risk: "One remaining maintainer",
      transfer: "Have Bob verify the handoff.",
    },
  ];
  const simulation = { snapshot, subject: "Alice", impacts };
  expect(currentSimulation(snapshot, "Alice", simulation)).toEqual(impacts);
  expect(currentSimulation(snapshot, "Bob", simulation)).toBeUndefined();
  expect(currentSimulation(snapshot + 1, "Alice", simulation)).toBeUndefined();
  expect(currentSimulation(snapshot, "Alice", undefined)).toBeUndefined();
});
