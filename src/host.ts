// Read-only facts from the code host, through the GitHub CLI when the person is logged
// in: CI runs and merged pull requests. Every call can fail (no gh, no login,
// no GitHub remote, offline) and then returns null, and the checks fall back to what the
// repository shows. Nothing here writes to the host.
import { execFileSync } from "node:child_process";

let disabled = false;

/** `--offline`: never call the host. */
export function offline(): void {
  disabled = true;
}

function gh<T>(root: string, args: string[]): T | null {
  if (disabled || process.env.VQM_OFFLINE === "1") return null;
  try {
    const out = execFileSync("gh", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 20_000, maxBuffer: 16 * 1024 * 1024 });
    return JSON.parse(out) as T;
  } catch {
    return null;
  }
}

export interface Run {
  databaseId: number;
  workflowName: string;
  conclusion: string;
  createdAt: string;
  headSha: string;
}

const cache = new Map<string, unknown>();
function once<T>(key: string, f: () => T): T {
  if (!cache.has(key)) cache.set(key, f());
  return cache.get(key) as T;
}

/** For tests: what the host would answer for this repository, without calling it. */
export function prime(root: string, answers: { runs?: Run[] | null; prs?: MergedPr[] | null }): void {
  if ("runs" in answers) cache.set(`runs:${root}`, answers.runs);
  if ("prs" in answers) cache.set(`prs:${root}`, answers.prs);
}

/** The newest finished run of each workflow on the default branch (a cancelled, skipped
 * or still-running run says nothing); null when the host can't be read. */
export function latestRuns(root: string): Run[] | null {
  const runs = defaultBranchRuns(root);
  if (!runs) return null;
  const latest = new Map<string, Run>();
  for (const x of runs) {
    if (!["success", "failure", "timed_out", "startup_failure"].includes(x.conclusion)) continue;
    if (!latest.has(x.workflowName)) latest.set(x.workflowName, x);
  }
  return [...latest.values()];
}

/** The default branch's recent CI runs, newest first; null when the host can't be read. */
export function defaultBranchRuns(root: string): Run[] | null {
  return once(`runs:${root}`, () => {
    const repo = gh<{ defaultBranchRef: { name: string } }>(root, ["repo", "view", "--json", "defaultBranchRef"]);
    const branch = repo?.defaultBranchRef?.name;
    if (!branch) return null;
    return gh<Run[]>(root, ["run", "list", "--branch", branch, "--limit", "200", "--json", "databaseId,workflowName,conclusion,createdAt,headSha"]);
  });
}

export interface MergedPr {
  number: number;
  mergedAt: string;
  author: { login: string } | null;
  mergedBy?: { login: string; is_bot?: boolean } | null;
  mergeCommit?: { oid: string } | null;
  reviews: { author: { login: string } | null; state: string }[];
  commits: { oid: string }[];
}

/** Recently merged pull requests with their reviews and commits; null when unreadable. */
export function mergedPullRequests(root: string): MergedPr[] | null {
  return once(`prs:${root}`, () => {
    // 45, not 100: GitHub refuses a query that could return more than 500,000 nodes, and
    // with commits and their authors 50 pull requests already ask for 510,050. At 100 this
    // call failed on every repository, so pull request reviews were never read (found 2027-01-02).
    const prs = gh<MergedPr[]>(root, ["pr", "list", "--state", "merged", "--limit", "45", "--json", "number,mergedAt,author,reviews,commits"]);
    if (!prs) return null;
    // Who merged each one is asked apart: one query for everything exceeds the host's node limit.
    const merges = gh<Pick<MergedPr, "number" | "mergedBy" | "mergeCommit">[]>(root, ["pr", "list", "--state", "merged", "--limit", "45", "--json", "number,mergedBy,mergeCommit"]) ?? [];
    const by = new Map(merges.map((m) => [m.number, m]));
    return prs.map((p) => ({ ...p, mergedBy: by.get(p.number)?.mergedBy ?? null, mergeCommit: by.get(p.number)?.mergeCommit ?? null }));
  });
}

export interface BranchRules {
  branch: string;
  pullRequest: boolean; // a pull request is required before merging
  requiredChecks: string[]; // status checks that must pass before merging
}

/** The rules that protect the default branch, read from the host's rulesets and
 * classic branch protection (whichever the login can see); null when unreadable.
 * Rulesets are readable with read access; classic protection needs admin, so a
 * null here never means "unprotected", only "not visible from here". */
export function branchRules(root: string): BranchRules | null {
  return once(`rules:${root}`, () => {
    const repo = gh<{ defaultBranchRef: { name: string } }>(root, ["repo", "view", "--json", "defaultBranchRef"]);
    const branch = repo?.defaultBranchRef?.name;
    if (!branch) return null;
    type Rule = { type: string; parameters?: { required_status_checks?: { context: string }[] } };
    const rules = gh<Rule[]>(root, ["api", `repos/{owner}/{repo}/rules/branches/${encodeURIComponent(branch)}`]);
    let pullRequest = (rules ?? []).some((x) => x.type === "pull_request");
    let requiredChecks = (rules ?? []).flatMap((x) => (x.type === "required_status_checks" ? (x.parameters?.required_status_checks ?? []).map((c) => c.context) : []));
    if (!pullRequest && !requiredChecks.length) {
      type Protection = { required_pull_request_reviews?: unknown; required_status_checks?: { contexts?: string[]; checks?: { context: string }[] } };
      const classic = gh<Protection>(root, ["api", `repos/{owner}/{repo}/branches/${encodeURIComponent(branch)}/protection`]);
      // No rule seen and the classic settings unreadable (they need admin): not visible, not "unprotected".
      if (!classic) return null;
      pullRequest = !!classic?.required_pull_request_reviews;
      requiredChecks = classic?.required_status_checks?.checks?.map((c) => c.context) ?? classic?.required_status_checks?.contexts ?? [];
    }
    return { branch, pullRequest, requiredChecks };
  });
}

/** Tag names on the host, to tell pushed releases from local-only tags; null when unreadable. */
export function hostTags(root: string): string[] | null {
  return once(`tags:${root}`, () => gh<{ name: string }[]>(root, ["api", "repos/{owner}/{repo}/tags", "--paginate"])?.map((t) => t.name) ?? null);
}
