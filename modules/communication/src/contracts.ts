import { z } from "zod";
const id = z.string().regex(/^[a-zA-Z0-9_.-]{1,96}$/);
export const member = z.strictObject({ org: id, project: id, user: id });
export type Member = z.infer<typeof member>;
const text = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine(
    (s) =>
      !/(?:bearer|password|token|secret|api[_-]?key)["']?(?:\s*[:=]|\s+\S)|\bsk-|-----BEGIN|\bgh[pousr]_/i.test(
        s,
      ),
  );
export const plan = z.strictObject({
  summary: text,
  branch: text,
  file: text,
  symbol: id,
  field: id,
  action: z.enum(["read", "remove", "write"]),
});
const revision = z.number().int().positive();
const task = z.strictObject({ task: id });
export const tools = {
  register_task: plan,
  update_task: plan.extend({ task: id, revision }),
  complete_task: task.extend({ revision }),
  find_related_work: task,
  dismiss_match: task.extend({ other: id, revision, otherRevision: revision }),
  send_message: task.extend({
    recipient: id,
    event: id,
    content: text,
    disagreement: z.boolean().default(false),
  }),
  sync_context: task.extend({
    before: z.strictObject({ sender: id, event: id }).optional(),
  }),
  acknowledge: z.strictObject({ sender: id, event: id }),
};
export const command = z.discriminatedUnion("op", [
  tools.register_task.extend({ op: z.literal("register_task") }),
  tools.update_task.extend({ op: z.literal("update_task") }),
  tools.complete_task.extend({ op: z.literal("complete_task") }),
  tools.find_related_work.extend({ op: z.literal("find_related_work") }),
  tools.dismiss_match.extend({ op: z.literal("dismiss_match") }),
  tools.send_message.extend({ op: z.literal("send_message") }),
  tools.sync_context.extend({ op: z.literal("sync_context") }),
  tools.acknowledge.extend({ op: z.literal("acknowledge") }),
]);

export const turnLimit = z.number().int().positive().brand<"TurnLimit">();

export const busyTimeout = z
  .number()
  .int()
  .min(1)
  .max(1000)
  .brand<"BusyTimeoutMs">();

export const matchFields = [
  "symbol",
  "file",
  "summary",
] as const satisfies readonly (keyof z.infer<typeof plan>)[];
