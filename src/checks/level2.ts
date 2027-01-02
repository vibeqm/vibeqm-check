// Level 2 (Guarded) fact checks, from ASSESSOR.md v0.3 §2. Judgment questions are
// left to the AI assessor; this file only reports what a script can prove.
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { commitSizes, git, median } from "../git.js";
import { branchRules, defaultBranchRuns, latestRuns, mergedPullRequests } from "../host.js";
import { blanksNote, CHECK_COMMANDS, code, committedSettings, delegated, placeholders, pushRanges, RULES_FILES } from "./basics.js";
import { today } from "../clock.js";
import type { CheckResult } from "../types.js";

const SMALL_BATCH_LIMIT = 400; // ASSESSOR §2: median changed lines per merged change
const SAMPLE = 100;
const BIG_PUSH = 1000; // v0.5: a reviewed push over this many changed lines is named, as a warning (DEC-190)

export function agentRulesFile(root: string): CheckResult {
  const present = RULES_FILES.filter((f) => existsSync(join(root, f)));
  // A rules file that is not committed stays on this machine: clones and CI never see it.
  // Outside git there is nothing to commit to, so a file on disk is all there is.
  const inGit = git(root, ["rev-parse", "--git-dir"]) !== null;
  // HEAD, not the index: a staged file is not in any clone yet. No commits yet means none.
  const tracked = new Set((git(root, ["ls-tree", "-r", "--name-only", "HEAD", "--", ...present]) ?? "").split("\n").filter(Boolean));
  const local = inGit ? present.filter((f) => !tracked.has(f)) : [];
  const found = present.filter((f) => !local.includes(f));
  const gate = "Agent rules file";
  if (!found.length) {
    const note = local.length ? `; ${local.join(", ")} exists but is not committed, so clones and CI don't have it` : "";
    return { level: 2, gate, status: "not-met", evidence: `none of ${RULES_FILES.join(", ")} found${note}` };
  }
  // A copied template still holding its blanks tells the agent nothing about this repository.
  const text = (f: string) => readFileSync(join(root, f), "utf8");
  const filled = found.filter((f) => !placeholders(text(f)).length);
  const blanks = found.filter((f) => !filled.includes(f)).map((f) => blanksNote(f, placeholders(text(f))));
  if (!filled.length) {
    return { level: 2, gate, status: "not-met", evidence: `${blanks.join("; ")}: fill them with this repository's facts, or delete what doesn't apply` };
  }
  const lines = filled.map((f) => `${f} (${text(f).split("\n").length} lines)`);
  return { level: 2, gate, status: "met", evidence: [...lines, ...blanks].join("; ") };
}

/** A deny rule that stops a commit from skipping its hooks: `--no-verify` or `-n` on
 * `git commit`, or a wildcard rule for `--no-verify` on every command. A rule for another command, or its
 * `-n` (`printf -n`), is not that. */
export const deniesNoVerify = (rule: string): boolean =>
  /\bgit\b[^)]*\bcommit\b[^)]*(--no-verify|\s-n\b)/.test(rule) || /^Bash\((git )?\*[^)a-z]*--no-verify/.test(rule);

/** The accepted equivalent of pull requests for a one-person repository (VQM_SPEC §6,
 * DEC-147): a committed blocking hook, the bypass denied in committed agent settings,
 * and a tailoring row that records it. Each part is named, so the evidence says what
 * is missing when it is not met. */
function soloEquivalent(root: string): { solo: boolean; have: string[]; missing: string[] } {
  const authors = new Set((git(root, ["log", `-${SAMPLE}`, "--format=%ae"]) ?? "").split("\n").filter(Boolean));
  const solo = authors.size === 1;
  const have: string[] = [];
  const missing: string[] = [];
  const hook = blockingHooks(root).find((h) => h.committed);
  if (hook) have.push(`the committed blocking ${hook.name} hook (${hook.rel})`);
  else missing.push("a committed blocking pre-commit or pre-push hook (see Checks before merge)");
  const denied = committedSettings(root).find(({ committed, text }) => {
    if (!committed) return false;
    try {
      return (JSON.parse(text ?? "")?.permissions?.deny ?? []).some((d: unknown) => typeof d === "string" && deniesNoVerify(d));
    } catch {
      return false;
    }
  });
  if (denied) have.push(`\`--no-verify\` denied in ${denied.file}`);
  else missing.push("a deny rule on `git commit --no-verify` in .claude/settings.json, committed");
  const tailoring = (git(root, ["ls-files", "--", "VibeQM/tailoring/", "tailoring/"]) ?? "")
    .split("\n")
    .filter((f) => /\.md$/i.test(f))
    .map((f) => {
      const row = readFileSync(join(root, f), "utf8")
        .split("\n")
        .find((l) => /^\|\s*TLR-\d+/.test(l) && /pull request|merge path|branch protection/i.test(l) && !placeholders(l).length);
      return row ? `${f} (${row.match(/TLR-\d+/)?.[0]})` : null;
    })
    .find(Boolean);
  if (tailoring) have.push(`recorded as tailoring in ${tailoring}`);
  else missing.push("a tailoring row (VibeQM/tailoring/TAILORING.md) saying the hook stands in for pull requests, approved by the owner");
  return { solo, have, missing };
}

export function versionControl(root: string): CheckResult {
  const gate = "Version control + merge path";
  if (git(root, ["rev-parse", "--git-dir"]) === null) {
    return { level: 2, gate, status: "not-met", evidence: "not a git repository" };
  }
  const merges = (git(root, ["log", `-${SAMPLE}`, "--merges", "--format=%h"]) ?? "").split("\n").filter(Boolean);
  if (merges.length) {
    return { level: 2, gate, status: "met", evidence: `${merges.length} merge commits in the last ${SAMPLE} (e.g. ${merges[0]})` };
  }
  const prs = mergedPullRequests(root);
  if (prs?.length) {
    return { level: 2, gate, status: "met", evidence: `${prs.length} pull requests merged on the host (e.g. #${prs[0].number}, ${prs[0].mergedAt.slice(0, 10)})` };
  }
  const rules = branchRules(root);
  if (rules?.pullRequest) {
    return { level: 2, gate, status: "met", evidence: `the host requires a pull request before merging into ${rules.branch} (read from the host with your login)` };
  }
  const { solo, have, missing } = soloEquivalent(root);
  if (solo && !missing.length) {
    return { level: 2, gate, status: "met", evidence: `one author in the sample; changes reach the main branch behind ${have.join(", ")}: the accepted equivalent of pull requests for a one-person repository` };
  }
  if (solo) {
    return {
      level: 2,
      gate,
      status: "not-visible",
      evidence: `git repository with one author and no merge commits. For one person, the accepted equivalent of pull requests needs ${missing.join("; ")}${have.length ? ` (already there: ${have.join(", ")})` : ""}. Or branch protection on the host, which this tool reads when the GitHub CLI is logged in`,
    };
  }
  return {
    level: 2,
    gate,
    status: "not-visible",
    evidence:
      "git repository, but no merge commits in the sample. Branch protection is set on the host (e.g. GitHub); this tool reads it when the GitHub CLI is logged in, otherwise attach proof",
  };
}

function hooksDir(root: string): string | null {
  const configured = git(root, ["config", "core.hooksPath"])?.trim();
  if (configured) return configured.startsWith("/") ? configured : join(root, configured);
  const gitDir = git(root, ["rev-parse", "--absolute-git-dir"])?.trim();
  return gitDir ? join(gitDir, "hooks") : null;
}

interface Hook {
  name: string;
  runs: string;
  rel: string;
  committed: boolean;
  where: string;
}

/** The executable pre-commit and pre-push hooks that run a test, lint or analyze
 * command (themselves or through the Makefile or a repository script they call);
 * `exit 0` is not a gate. `idle` names hooks that run nothing recognisable. */
function blockingHooks(root: string, idle: string[] = []): Hook[] {
  const hooks = hooksDir(root);
  const found: Hook[] = [];
  for (const name of ["pre-commit", "pre-push"]) {
    const p = hooks ? join(hooks, name) : null;
    if (!p || !existsSync(p) || !(statSync(p).mode & 0o111)) continue;
    const text = readFileSync(p, "utf8");
    const runs = code(text + "\n" + delegated(root, text)).match(CHECK_COMMANDS)?.[0];
    if (!runs) {
      idle.push(name);
      continue;
    }
    const rel = relative(realpathSync(root), realpathSync(p));
    const committed = !rel.startsWith("..") && !!(git(root, ["ls-files", "--", rel]) ?? "").trim();
    const where = rel.startsWith("..")
      ? "a shared hook outside the repository, enabled on this machine"
      : committed
        ? `committed in the repository (${rel}); each clone enables it with \`git config core.hooksPath\``
        : "enabled on this machine only, not committed";
    found.push({ name, runs: runs.trim(), rel, committed, where });
  }
  return found;
}

/** The owner's dated exception for failing checks on the main branch (DEC-186): a table
 * row in a committed VibeQM record or TAILORING.md with four filled cells: the checks
 * on main, the reason, "decided by NAME, YYYY-MM-DD", and "until YYYY-MM-DD". A bare
 * sentence excuses nothing. */
function mainException(root: string): string | null {
  const files = (git(root, ["ls-files", "--", "VibeQM", "tailoring", "TAILORING.md"]) ?? "").split("\n").filter((f) => /\.md$/i.test(f));
  for (const f of files) {
    let text = "";
    try {
      text = readFileSync(join(root, f), "utf8");
    } catch {
      continue;
    }
    for (const line of text.split("\n")) {
      if (!line.trim().startsWith("|") || !/checks? on (the )?main/i.test(line)) continue;
      const cells = line.split("|").map((c) => c.trim()).filter(Boolean);
      const until = line.match(/until\s+(\d{4}-\d\d-\d\d)/i)?.[1];
      // Who decided and when, said as such: "decided by NAME, YYYY-MM-DD".
      const decided = cells.map((c) => c.match(/\bdecided by\s+\S[^,|]*,\s*(\d{4}-\d\d-\d\d)\b/i)?.[1]).find(Boolean);
      // A decision dated in the future, or after the exception ends, records nothing.
      if (cells.length >= 4 && decided && until && decided <= today() && decided <= until && until >= today()) return `${f}, until ${until}`;
    }
  }
  return null;
}

/** From v0.5 the latest checks on the main branch must be passing (DEC-186): CI that is
 * set up and failing protects nothing. Read from the host; unreadable is not visible. */
function latestOnMain(root: string): { status: "met" | "not-met" | "not-visible"; note: string } {
  const runs = latestRuns(root);
  if (!runs) return { status: "not-visible", note: "whether the latest checks on the main branch are passing could not be read (offline, no GitHub CLI login, or another host): attach proof" };
  if (!runs.length) return { status: "met", note: "no finished CI run on the main branch yet" };
  const failing = runs.filter((x) => x.conclusion !== "success");
  if (!failing.length) return { status: "met", note: `latest checks on the main branch passing (${runs.map((x) => x.workflowName).slice(0, 3).join(", ")}; read from the host)` };
  const what = failing.map((x) => `${x.workflowName} (${x.createdAt.slice(0, 10)}, ${x.headSha.slice(0, 7)})`).slice(0, 3).join(", ");
  const excused = mainException(root);
  if (excused) return { status: "met", note: `latest checks on the main branch are failing: ${what}; excused by the owner's dated exception (${excused})` };
  return { status: "not-met", note: `the latest checks on the main branch are failing: ${what}. The gate is unmet until they pass again, or the owner records a dated exception (a table row in VibeQM/tailoring/TAILORING.md: | checks on main | the reason | decided by NAME, DATE | until YYYY-MM-DD |)` };
}

const PUSH_TOOLS = ["semgrep", "codeql", "gitleaks", "bandit", "npm audit", "pip-audit", "trivy", "osv-scanner"];

export function checksBeforeMerge(root: string): CheckResult {
  const gate = "Checks before merge";
  const evidence: string[] = [];
  const workflows = join(root, ".github", "workflows");
  if (existsSync(workflows)) {
    const files = readdirSync(workflows).filter((f) => /\.ya?ml$/.test(f));
    if (files.length) evidence.push(`CI workflows: ${files.join(", ")}`);
  }
  for (const f of [".gitlab-ci.yml", ".circleci/config.yml", "azure-pipelines.yml"]) {
    if (existsSync(join(root, f))) evidence.push(`CI config: ${f}`);
  }
  // core.hooksPath is per-clone config, so say where the hook lives.
  const idle: string[] = [];
  for (const h of blockingHooks(root, idle)) evidence.push(`blocking git hook ${h.name} runs \`${h.runs}\`: ${h.where}`);
  // A committed hook that this clone has not enabled (core.hooksPath unset) blocks
  // nothing yet; say so, since enabling it is one command.
  const dormant = ["pre-commit", "pre-push"]
    .map((n) => `.githooks/${n}`)
    .filter((f) => (git(root, ["ls-files", "--", f]) ?? "").trim() && existsSync(join(root, f)) && code(readFileSync(join(root, f), "utf8")).match(CHECK_COMMANDS));
  const enabled = git(root, ["config", "core.hooksPath"])?.trim();
  const notEnabled = dormant.length && !enabled ? `; ${dormant.join(" and ")} is committed but not enabled on this clone: run \`git config core.hooksPath .githooks\`` : "";
  if (idle.length && !evidence.length) {
    return { level: 2, gate, status: "not-met", evidence: `${idle.join(" and ")} hook found, but it runs no test, lint or analyze command this tool recognises${notEnabled}` };
  }
  if (!evidence.length) {
    return { level: 2, gate, status: "not-met", evidence: `no CI configuration and no executable pre-commit/pre-push hook${notEnabled}` };
  }
  // CI that runs is not the same as CI that blocks: required status checks live on the
  // host, read here when the GitHub CLI is logged in.
  const onlyCi = !evidence.some((e) => e.startsWith("blocking git hook"));
  const required = onlyCi ? branchRules(root)?.requiredChecks ?? [] : [];
  if (onlyCi && !required.length) {
    return { level: 2, gate, status: "not-visible", evidence: `${evidence.join("; ")}. Whether failing CI blocks the merge is a host setting: this tool reads it when the GitHub CLI is logged in; otherwise a committed blocking hook makes it visible, or attach proof${notEnabled}` };
  }
  if (onlyCi) evidence.push(`the host requires ${required.slice(0, 3).join(", ")}${required.length > 3 ? "…" : ""} to pass before merging (read from the host with your login)`);
  // With a hook as the merge path, a check that runs only on the host runs after the
  // change has landed (v0.5, DEC-190): name the ones the hooks leave out. A warning.
  if (!onlyCi) {
    const hooks = hooksDir(root);
    const hookText = ["pre-commit", "pre-push"]
      .map((n) => (hooks && existsSync(join(hooks, n)) ? readFileSync(join(hooks, n), "utf8") : ""))
      .map((t) => t + "\n" + delegated(root, t))
      .join("\n");
    const ci = existsSync(workflows) ? readdirSync(workflows).filter((f) => /\.ya?ml$/.test(f)).map((f) => readFileSync(join(workflows, f), "utf8")).join("\n") : "";
    const after = PUSH_TOOLS.filter((t) => ci.includes(t) && !hookText.includes(t));
    if (after.length) evidence.push(`warning: ${after.join(", ")} ${after.length > 1 ? "run" : "runs"} on the host only, after the push; with a hook as the merge path the blocking checks run before it`);
  }
  // Nothing on the host to read when the repository has no workflow there.
  const hasHostCi = existsSync(workflows) && readdirSync(workflows).some((f) => /\.ya?ml$/.test(f));
  const main = hasHostCi ? latestOnMain(root) : null;
  if (main?.status === "not-met") return { level: 2, gate, status: "not-met", evidence: `${main.note} (${evidence.join("; ")})` };
  return { level: 2, gate, status: main?.status ?? "met", evidence: evidence.join("; ") + (main ? `; ${main.note}` : "") + notEnabled };
}

/** Reviewed pushes of more than 1,000 changed lines among the newest 50 records: a
 * review of that much at once is less reliable. Named as a warning, never a fail. */
function bigPushes(root: string): string {
  // Several records can review the same push (a second look after a fix): count it once.
  const seen = new Set<string>();
  const big = pushRanges(root)
    .sort((a, b) => (a.file < b.file ? 1 : -1))
    .slice(0, 50)
    .filter((p) => !seen.has(p.to) && !!seen.add(p.to))
    .flatMap((p) => {
      const stat = git(root, ["diff", "--shortstat", p.from, p.to]) ?? "";
      const lines = [...stat.matchAll(/(\d+) (insertion|deletion)/g)].reduce((n, m) => n + Number(m[1]), 0);
      return lines > BIG_PUSH ? [`${p.to.slice(0, 7)} (${lines} lines)`] : [];
    });
  return big.length ? `; warning: ${big.length} reviewed push${big.length > 1 ? "es" : ""} over ${BIG_PUSH} changed lines (${big.slice(0, 3).join(", ")}${big.length > 3 ? "…" : ""}): a review of that much at once is less reliable` : "";
}

export function smallBatches(root: string): CheckResult {
  const gate = "Small batches";
  const sizes = commitSizes(root, SAMPLE);
  if (!sizes.length) return { level: 2, gate, status: "not-met", evidence: "no commits to sample" };
  const m = median(sizes);
  return {
    level: 2,
    gate,
    status: m <= SMALL_BATCH_LIMIT ? "met" : "not-met",
    evidence: `median ${m} changed lines per commit over the last ${sizes.length} commits (limit ${SMALL_BATCH_LIMIT})${bigPushes(root)}`,
  };
}

export function ownerPerChange(root: string): CheckResult {
  const gate = "Owner per change";
  const entries = (git(root, ["log", `-${SAMPLE}`, "--format=%H%x1f%an <%ae>"]) ?? "").split("\n").filter(Boolean).map((l) => l.split("\x1f") as [string, string]);
  const authors = entries.map(([, a]) => a);
  if (!authors.length) return { level: 2, gate, status: "not-met", evidence: "no commits to sample" };
  // A bot's commit has an owner when a person approved or merged its pull request (v0.5).
  // One test for "an agent account", for commit authors and for host logins alike.
  const isBot = (a: string) => /\[bot\]|^app\/|noreply@anthropic|claude|copilot|codex|dependabot|renovate|github-actions/i.test(a);
  const person = (login?: string | null) => !!login && !isBot(login);
  const owned = new Set(
    (mergedPullRequests(root) ?? [])
      .filter((p) => (person(p.mergedBy?.login) && !p.mergedBy?.is_bot) || p.reviews.some((v) => v.state === "APPROVED" && person(v.author?.login)))
      .flatMap((p) => [...p.commits.map((c) => c.oid), ...(p.mergeCommit?.oid ? [p.mergeCommit.oid] : [])]),
  );
  const approvedBots = entries.filter(([h, a]) => isBot(a) && owned.has(h)).length;
  const bots = entries.filter(([h, a]) => isBot(a) && !owned.has(h)).map(([, a]) => a);
  const people = new Set(authors.filter((a) => !isBot(a)));
  // Agents often commit under the owner's name; their trailers say so. Ownership is then
  // explicit: the named author owns what the agent wrote.
  const agentWritten = (git(root, ["log", `-${SAMPLE}`, "--format=%(trailers:key=Co-Authored-By,key=Claude-Session,key=Generated-by,key=Model,valueonly,separator=;)%x1e"]) ?? "")
    .split("\x1e")
    .filter((t) => /claude|anthropic|copilot|codex|openai|gemini|cursor|aider|glm|deepseek|model/i.test(t)).length;
  return {
    level: 2,
    gate,
    status: bots.length ? "not-met" : "met",
    evidence: bots.length
      ? `${bots.length} of ${authors.length} commits authored by an agent account (e.g. ${bots[0]}) with no pull request a person approved or merged; each change needs a named human owner`
      : `all ${authors.length} sampled commits have a human owner: ${[...people].slice(0, 3).join(", ")}${approvedBots ? `; ${approvedBots} by an agent account, each in a pull request a person approved or merged` : ""}${agentWritten ? `; ${agentWritten} of them written with an AI agent (per their trailers), owned by that author` : ""}`,
  };
}

/** Claude Code deny rules or a sandbox, in settings committed to the repository. */
export function agentPermissions(root: string): CheckResult {
  const gate = "Agent permissions";
  const found: string[] = [];
  const machine: string[] = [];
  const unreadable: string[] = [];
  for (const { file, committed, text } of committedSettings(root)) {
    try {
      const s = JSON.parse(text ?? "");
      const deny: string[] = s?.permissions?.deny ?? [];
      const into = committed ? found : machine;
      if (deny.length) into.push(`${deny.length} deny rules in ${file}`);
      if (s?.sandbox?.enabled) into.push(`sandbox enabled in ${file}`);
    } catch {
      unreadable.push(`unreadable settings: ${file}`);
    }
  }
  if (!found.length) {
    // Limits on this machine are real here, but clones and CI don't have them: a person can attest them.
    const local = machine.length ? [`${machine.join("; ")}: this machine's settings, not committed, so other clones and CI don't have them; commit .claude/settings.json, or attach proof that every machine working on this repository has them`] : [];
    return {
      level: 2,
      gate,
      status: "not-visible",
      // An unreadable file is not a limit: it says so, and never meets the gate.
      evidence: [...unreadable, ...local, ...(local.length ? [] : ["no Claude Code deny rules or sandbox committed; other agents' settings are not read yet. Attach proof of limits"])].join("; "),
    };
  }
  return { level: 2, gate, status: "met", evidence: [...found, ...machine.map((m) => `also ${m} (this machine only)`), ...unreadable].join("; ") };
}

/** A CI run on the default branch that failed, then a later run of the same workflow
 * that passed: the checks refused a change and it was fixed. */
export function checksSeenToFail(root: string): CheckResult {
  const gate = "Checks seen to fail";
  const runs = defaultBranchRuns(root);
  if (runs) {
    const oldestFirst = [...runs].reverse();
    for (const [i, failed] of oldestFirst.entries()) {
      if (failed.conclusion !== "failure") continue;
      const fixed = oldestFirst.slice(i + 1).find((x) => x.workflowName === failed.workflowName && x.conclusion === "success");
      if (fixed) {
        return {
          level: 2,
          gate,
          status: "met",
          evidence: `CI run ${failed.databaseId} (${failed.workflowName}) failed on the default branch on ${failed.createdAt.slice(0, 10)}; a later run, ${fixed.databaseId}, passed (read from the host)`,
        };
      }
    }
  }
  return {
    level: 2,
    gate,
    status: "not-visible",
    evidence: `${runs ? `no failed-then-passed CI run in the default branch's last ${runs.length} runs; ` : ""}needs a CI run that blocked a change, or a recorded planted fault`,
  };
}

export const level2 = [agentRulesFile, versionControl, checksBeforeMerge, smallBatches, agentPermissions, ownerPerChange, checksSeenToFail];
