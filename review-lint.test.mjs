import { test, expect } from "vitest";
import { lintReview, requiresReview } from "./review-lint.mjs";
const bot = "otter-team-13848cfe[bot]";
const sha = "a".repeat(40);
const prefix = "<!-- otter-advisory:3:" + sha + " -->";
const sections = ["Correctness", "Security", "Performance"].map(
  (role) => "### " + role + "\n\n    Finding with evidence",
);
const body = [prefix, ...sections].join("\n\n");
const check = (text, login = bot) =>
  lintReview({ user: { login }, body: text }, 3, sha, bot);
test("only the trusted author can attest to all three reports for this head", () => {
  expect(check(body)).toBe(true);
  expect(check(body, "another[bot]")).toBe(false);
  for (const invalid of [
    prefix,
    body.replace(sha, "b".repeat(40)),
    body.replace(":3:", ":4:"),
    body.replace("Finding with evidence", "Correctness review incomplete."),
    body + "\n" + sections[0],
    body.replace("### Security", "    ### Security"),
  ])
    expect(check(invalid)).toBe(false);
  for (const section of sections) {
    expect(check(body.replace(section, ""))).toBe(false);
    expect(check(body.replace(section, section.split("\n")[0]))).toBe(false);
  }
});
test("bot PRs require reviews even before labels arrive, human PRs are exempt", () => {
  expect(requiresReview({ user: { login: bot }, labels: [] })).toBe(true);
  expect(requiresReview({ user: { login: "owner" }, labels: [] })).toBe(false);
  expect(
    requiresReview({
      user: { login: "owner" },
      labels: [{ name: "agent:system" }],
    }),
  ).toBe(true);
});
import { checkHead } from "./review-lint.mjs";
test("checks later pages and rejects a head change during lookup", async () => {
  let head = sha;
  const api = async (path) => {
    if (path === "/pulls/3")
      return { state: "open", head: { sha: head }, user: { login: bot } };
    if (path.endsWith("page=1"))
      return Array(100).fill({ user: { login: "owner" }, body });
    return [{ user: { login: bot }, body }];
  };
  expect(await checkHead(api, 3, sha)).toBe(true);
  expect(
    await checkHead(
      async (path) => (path.includes("comments") ? [] : api(path)),
      3,
      sha,
    ),
  ).toBe(false);
  await expect(
    checkHead(
      async (path) => {
        const result = await api(path);
        if (path.includes("comments")) head = "b".repeat(40);
        return result;
      },
      3,
      sha,
    ),
  ).rejects.toThrow(/changed/);
});
