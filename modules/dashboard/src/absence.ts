import type { Impact } from "./api.js";
export type Simulation = {
  snapshot: number;
  subject: string;
  impacts: Impact[];
};
export function currentSimulation(
  snapshot: number,
  subject: string,
  simulation: Simulation | undefined,
) {
  return simulation?.snapshot === snapshot && simulation.subject === subject
    ? simulation.impacts
    : undefined;
}
