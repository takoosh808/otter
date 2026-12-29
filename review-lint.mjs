export const trustedBot = "otter-team-13848cfe[bot]";
export const roles = ["Correctness", "Security", "Performance"];
export function requiresReview(pr) {
  return (
    pr.user.login === trustedBot ||
    pr.labels.some((label) => label.name.startsWith("agent:"))
  );
}
export function lintReview(comment, number, sha, bot = trustedBot) {
  if (comment?.user?.login !== bot || typeof comment.body !== "string")
    return false;
  const lines = comment.body.split(/\r?\n/);
  if (lines.shift() !== "<!-- otter-advisory:" + number + ":" + sha + " -->")
    return false;
  const seen = new Set();
  let current;
  for (const line of lines) {
    if (line.startsWith("### ")) {
      current = line.slice(4);
      if (!roles.includes(current) || seen.has(current)) return false;
      seen.add(current);
      continue;
    }
    if (!current || !line.trim()) continue;
    if (!line.startsWith("    ") || /review incomplete\b/i.test(line))
      return false;
    seen.add(current + " report");
  }
  return roles.every((role) => seen.has(role + " report"));
}
export async function checkHead(api, number, sha) {
  const path = "/pulls/" + number;
  const current = async () => {
    const pr = await api(path);
    if (pr.head.sha !== sha || pr.state !== "open")
      throw Error("Pull request closed or changed during review");
    return pr;
  };
  if (!requiresReview(await current())) return true;
  for (let page = 1; ; page++) {
    const batch = await api(
      "/issues/" + number + "/comments?per_page=100&page=" + page,
    );
    if (batch.some((comment) => lintReview(comment, number, sha))) {
      await current();
      return true;
    }
    if (batch.length < 100) return false;
  }
}
