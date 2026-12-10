import type { Issue } from "./types";

/** Issues a rewrite can fix (the rest are in the records themselves, like a quote not found on its page). */
export function rewritableIssues(issues: Issue[]): Issue[] {
  return issues.filter((i) => i.check !== "cited" && !i.noRewrite);
}
