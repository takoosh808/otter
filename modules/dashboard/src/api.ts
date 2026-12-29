import { z } from "zod";

const revision = z.number().int().positive();
const words = z.array(z.string());
const decision = z.object({
  id: z.string(),
  revision,
  title: z.string(),
  rationale: z.string(),
  evidence: words,
  audience: words,
  components: words,
  maintainers: words,
  author: z.string(),
  status: z.enum([
    "proposed",
    "approved",
    "rejected",
    "changes_requested",
    "superseded",
  ]),
  updatedAt: z.iso.datetime(),
  predecessor: z.string().optional(),
  note: z.string().optional(),
});
const task = z.object({
  task: z.string(),
  owner: z.string(),
  revision,
  summary: z.string(),
  file: z.string(),
  branch: z.string(),
  field: z.string(),
  symbol: z.string(),
  action: z.enum(["read", "remove", "write"]),
  impact: z.enum(["incompatible", "overlap"]).optional(),
  ownTask: z.string().optional(),
  ownRevision: revision.optional(),
});
const message = z.object({
  event: z.string(),
  sender: z.string(),
  recipient: z.string(),
  task: z.string(),
  content: z.string(),
  status: z.enum(["queued", "delivered", "acknowledged"]),
  disagreement: z.boolean(),
});
export const dashboard = z.object({
  user: z.string(),
  project: z.string(),
  org: z.string(),
  peers: words,
  sharing: z.boolean(),
  summary: z.string(),
  decisions: z.array(decision),
  activity: z.array(
    z.object({
      user: z.string(),
      action: z.string(),
      at: z.iso.datetime(),
      id: z.string(),
    }),
  ),
  tasks: z.array(task),
  matches: z.array(task),
  dismissed: z.array(task),
  history: z.array(message),
});
export const results = z.object({ decisions: z.array(decision) });
export const impacts = z.object({
  impacts: z.array(
    z.object({
      component: z.string(),
      remaining: words,
      risk: z.string(),
      transfer: z.string(),
    }),
  ),
});
export const accepted = z.object({
  status: z.string().optional(),
  humanReview: z.boolean().optional(),
});
export type Dashboard = z.infer<typeof dashboard>;
export type Decision = z.infer<typeof decision>;
export type Message = z.infer<typeof message>;
export type Task = z.infer<typeof task>;
export type Impact = z.infer<typeof impacts>["impacts"][number];
type Proposal = Pick<
  Decision,
  "title" | "rationale" | "components" | "evidence" | "maintainers" | "audience"
>;
export type Change =
  | {
      op: "review_decision";
      id: string;
      revision: number;
      action: "approve" | "reject" | "request_changes";
      note?: string;
    }
  | ({ op: "propose_decision" } & Proposal &
      (
        | { id: string; revision: number; predecessor?: string }
        | { id?: never; revision?: never; predecessor?: string }
      ))
  | {
      op: "preferences";
      sharing: boolean;
      summary: string;
      task?: string;
      revision?: number;
    }
  | { op: "acknowledge"; sender: string; event: string }
  | {
      op: "send_message";
      recipient: string;
      event: string;
      content: string;
      task: string;
    }
  | {
      op: "dismiss_match";
      task: string;
      other: string;
      revision: number;
      otherRevision: number;
    };
type Query =
  | { op: "dashboard" }
  | { op: "search_knowledge"; query: string }
  | { op: "simulate_absence"; user: string };

const key = "otter.session";
export function initialToken() {
  const fragment = new URLSearchParams(location.hash.slice(1));
  const token = fragment.get("token");
  if (token !== null) {
    window.history.replaceState(null, "", location.pathname + location.search);
    saveToken("");
    return token;
  }
  try {
    return sessionStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}
export function saveToken(token: string) {
  try {
    if (token) sessionStorage.setItem(key, token);
    else sessionStorage.removeItem(key);
  } catch {
    return;
  }
}

export class RequestError extends Error {
  constructor(readonly status: number) {
    super("Otter request failed");
  }
}

export async function request<T>(
  token: string,
  input: Query | Change,
  schema: z.ZodType<T>,
  signal?: AbortSignal,
) {
  const response = await fetch("/api", {
    method: "POST",
    mode: "same-origin",
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    signal: signal ?? AbortSignal.timeout(15000),
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + token,
    },
    body: JSON.stringify(input),
  });
  if (!response.ok) throw new RequestError(response.status);
  const value: unknown = await response.json();
  return schema.parse(value);
}

export type Session = {
  refreshKey: number;
  data: Dashboard;
  busy: boolean;
  offline: boolean;
  refresh: () => void;
  change: (input: Change, success: string) => Promise<boolean>;
  query: <T>(input: Query, schema: z.ZodType<T>) => Promise<T | undefined>;
};

export function when(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}
