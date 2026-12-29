import { checkHead } from "./review-lint.mjs";
import { readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
const { GITHUB_EVENT_PATH, GITHUB_REPOSITORY, GITHUB_TOKEN } = process.env;
const { number, pull_request: pr } = JSON.parse(
  readFileSync(GITHUB_EVENT_PATH, "utf8"),
);
async function api(path) {
  const response = await fetch(
    "https://api.github.com/repos/" + GITHUB_REPOSITORY + path,
    { redirect: "error", headers: { Authorization: "Bearer " + GITHUB_TOKEN } },
  );
  if (!response.ok)
    throw Error("GitHub review lookup failed " + response.status);
  return response.json();
}
for (let attempt = 0; !(await checkHead(api, number, pr.head.sha)); attempt++) {
  if (attempt >= 20)
    throw Error(
      "Missing complete Correctness, Security and Performance reports for " +
        pr.head.sha +
        ". Rerun after the Otter review posts.",
    );
  await wait(30000);
}
