import { z } from "zod";
import { member, plan } from "./contracts.js";
const text = plan.shape.summary;
const name = member.shape.user;
const id = z.uuid();
const revision = z.number().int().positive();
function unique<T extends z.ZodString>(element: T, minimum = 1) {
  return z
    .array(element)
    .min(minimum)
    .max(50)
    .refine((values) => new Set(values).size === values.length);
}
const content = {
  title: text,
  rationale: text,
  evidence: unique(text),
  audience: unique(name),
  components: unique(text),
  maintainers: unique(name, 0),
  predecessor: id.optional(),
};
export const decision = z.strictObject({
  ...content,
  id,
  revision,
  author: name,
  status: z.enum([
    "proposed",
    "approved",
    "rejected",
    "changes_requested",
    "superseded",
  ]),
  updatedAt: z.iso.datetime(),
  note: text.optional(),
});
export type Decision = z.infer<typeof decision>;
const revisionRef = z.strictObject({ id, revision });
export const knowledgeTools = {
  propose_decision: z.strictObject({
    ...content,
    id: id.optional(),
    revision: revision.optional(),
  }),
  search_knowledge: z.strictObject({ query: text }),
  get_knowledge: z.strictObject({ id }),
  sync_knowledge: z.strictObject({
    session: id.optional(),
    retainedAll: z
      .boolean()
      .optional()
      .describe(
        "Send true with the previous session only if all synced decisions are still available. Omit after compaction. Do not combine with retained.",
      ),
    retained: z.array(revisionRef).max(1000).optional(),
  }),
};
export const humanTools = {
  ...knowledgeTools,
  review_decision: revisionRef.extend({
    action: z.enum(["approve", "reject", "request_changes"]),
    note: text.optional(),
  }),
  dashboard: z.strictObject({}),
  simulate_absence: z.strictObject({ user: name }),
};
export const knowledgeCommand = z.discriminatedUnion("op", [
  knowledgeTools.propose_decision.extend({ op: z.literal("propose_decision") }),
  knowledgeTools.search_knowledge.extend({ op: z.literal("search_knowledge") }),
  knowledgeTools.get_knowledge.extend({ op: z.literal("get_knowledge") }),
  knowledgeTools.sync_knowledge
    .extend({ op: z.literal("sync_knowledge") })
    .refine((c) => c.retainedAll === undefined || c.retained === undefined),
  humanTools.review_decision.extend({ op: z.literal("review_decision") }),
  humanTools.dashboard.extend({ op: z.literal("dashboard") }),
  humanTools.simulate_absence.extend({ op: z.literal("simulate_absence") }),
]);
export type KnowledgeCommand = z.infer<typeof knowledgeCommand>;
