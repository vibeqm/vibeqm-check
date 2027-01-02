import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.VQM_OFFLINE = "1"; // the tests never ask a code host
import { setTodayForTests } from "../src/clock.js";
import { agentRulesFile, checksBeforeMerge, deniesNoVerify, ownerPerChange, smallBatches } from "../src/checks/level2.js";
import { prime } from "../src/host.js";
import { levelReached } from "../src/report.js";

function repo(): string {
  const root = mkdtempSync(join(tmpdir(), "vqm-"));
  const g = (...a: string[]) => execFileSync("git", ["-C", root, ...a], { stdio: "ignore" });
  g("init", "-q");
  g("config", "user.name", "Ada Person");
  g("config", "user.email", "ada@example.com");
  g("config", "commit.gpgsign", "false"); // a machine that signs every commit must not fail here
  writeFileSync(join(root, "a.txt"), "one\ntwo\n");
  g("add", "-A");
  g("commit", "-q", "-m", "first");
  return root;
}

/** Write and commit a file: the rules-file check counts only committed files. */
function commit(root: string, f: string, text: string): void {
  writeFileSync(join(root, f), text);
  execFileSync("git", ["-C", root, "add", f], { stdio: "ignore" });
  execFileSync("git", ["-C", root, "commit", "-q", "-m", `add ${f}`], { stdio: "ignore" });
}

test("rules file: a copied template still holding its blanks is not met", () => {
  const root = repo();
  commit(root, "AGENTS.md", "# Rules\n- Build: <command>\n");
  const r = agentRulesFile(root);
  assert.equal(r.status, "not-met");
  assert.match(r.evidence, /AGENTS\.md still holds 1 template blank \(e\.g\. "<command>"\)/);
  commit(root, "CLAUDE.md", "# Rules\n- Build: make\n");
  assert.equal(agentRulesFile(root).status, "met", "one filled rules file is enough; the blank one is named");
  assert.match(agentRulesFile(root).evidence, /CLAUDE\.md \(3 lines\); AGENTS\.md still holds/);
});

test("rules file: missing is not met, present is met", () => {
  const root = repo();
  assert.equal(agentRulesFile(root).status, "not-met");
  writeFileSync(join(root, "AGENTS.md"), "# Rules\n");
  assert.equal(agentRulesFile(root).status, "not-met", "on disk but never added to git");
  execFileSync("git", ["-C", root, "add", "AGENTS.md"], { stdio: "ignore" });
  assert.equal(agentRulesFile(root).status, "not-met", "staged is not committed: clones don't have it");
  commit(root, "AGENTS.md", "# Rules\n");
  assert.equal(agentRulesFile(root).status, "met");
});

test("small batches: a tiny commit passes", () => {
  const r = smallBatches(repo());
  assert.equal(r.status, "met");
  assert.match(r.evidence, /median 2 changed lines/);
});

test("checks before merge: a hook that runs a check counts; `exit 0` does not; CI alone is not visible", () => {
  const root = repo();
  mkdirSync(join(root, "VibeQM", "tailoring"), { recursive: true });
  writeFileSync(join(root, "VibeQM", "tailoring", "TAILORING.md"), "Checks on main may fail until 2027-01-31.\n\n| What | Why | Decided | Until |\n|:--|:--|:--|:--|\n| checks on main | the scanner is being replaced | decided by Ada Person, 2027-01-10 | until 2027-01-31 |\n");
  execFileSync("git", ["-C", root, "add", "-A"]);
  execFileSync("git", ["-C", root, "commit", "-q", "-m", "exception"]);
  assert.equal(checksBeforeMerge(root).status, "not-met");
  mkdirSync(join(root, ".github", "workflows"), { recursive: true });
  writeFileSync(join(root, ".github", "workflows", "ci.yml"), "on: push\n");
  assert.equal(checksBeforeMerge(root).status, "not-visible");
  const hook = join(root, ".git", "hooks", "pre-commit");
  writeFileSync(hook, "#!/bin/sh\n# TODO: run make check\nexit 0\n");
  chmodSync(hook, 0o755);
  assert.equal(checksBeforeMerge(root).status, "not-visible");
  writeFileSync(hook, '#!/bin/sh\necho "run make check"\nexit 0\n');
  assert.equal(checksBeforeMerge(root).status, "not-visible");
  writeFileSync(hook, "#!/bin/sh\nmake check\n");
  // With CI on the host, the latest result on the main branch is part of the gate (v0.5,
  // DEC-186): unreadable is not visible, failing is not met, passing is met.
  const unread = checksBeforeMerge(root);
  assert.equal(unread.status, "not-visible");
  assert.match(unread.evidence, /runs `make check`: enabled on this machine only.*could not be read/);
  const run = (conclusion: string, workflowName = "ci", createdAt = "2026-12-20T10:00:00Z") => ({ databaseId: 1, workflowName, conclusion, createdAt, headSha: "abcdef1234567" });
  prime(root, { runs: [run("success")] });
  const green = checksBeforeMerge(root);
  assert.equal(green.status, "met");
  assert.match(green.evidence, /latest checks on the main branch passing \(ci/);
  // The newest finished run of each workflow decides; a cancelled or running one says nothing.
  prime(root, { runs: [run(""), run("cancelled"), run("failure"), run("success", "ci", "2026-12-01T10:00:00Z")] });
  // The owner's dated exception (committed at the start of this test) excuses it until its date.
  setTodayForTests("2027-01-15");
  try {
    const excused = checksBeforeMerge(root);
    assert.equal(excused.status, "met");
    assert.match(excused.evidence, /excused by the owner's dated exception \(VibeQM\/tailoring\/TAILORING\.md, until 2027-01-31\)/);
    setTodayForTests("2027-01-05"); // before the day it says it was decided: not an exception yet
    assert.equal(checksBeforeMerge(root).status, "not-met");
    setTodayForTests("2027-02-01");
    const red = checksBeforeMerge(root);
    assert.equal(red.status, "not-met");
    assert.match(red.evidence, /the latest checks on the main branch are failing: ci \(2026-12-20, abcdef1\)/);
  } finally {
    setTodayForTests(null);
  }
});

test("checks before merge: a scan that runs only on the host is named when a hook is the merge path (v0.5)", () => {
  const root = repo();
  mkdirSync(join(root, ".github", "workflows"), { recursive: true });
  writeFileSync(join(root, ".github", "workflows", "ci.yml"), "on: push\njobs:\n  s:\n    steps:\n      - run: semgrep scan --error\n");
  const hook = join(root, ".git", "hooks", "pre-push");
  writeFileSync(hook, "#!/bin/sh\nmake check\n");
  chmodSync(hook, 0o755);
  prime(root, { runs: [] });
  assert.match(checksBeforeMerge(root).evidence, /warning: semgrep runs on the host only, after the push/);
  writeFileSync(hook, "#!/bin/sh\nsemgrep scan --error && make check\n");
  assert.doesNotMatch(checksBeforeMerge(root).evidence, /warning: semgrep/);
});

test("owner per change: a bot's commit is owned when a person approved or merged its pull request (v0.5)", () => {
  const root = repo();
  writeFileSync(join(root, "dep.txt"), "1\n");
  execFileSync("git", ["-C", root, "add", "-A"]);
  // --author, not user.name: inside a commit hook git exports GIT_AUTHOR_NAME, which would win.
  execFileSync("git", ["-C", root, "commit", "-q", "--author=dependabot[bot] <49699333+dependabot[bot]@users.noreply.github.com>", "-m", "Bump x"]);
  const oid = execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const pr = (mergedBy: string) => ({ number: 7, mergedAt: "2026-12-01T00:00:00Z", author: { login: "app/dependabot" }, mergedBy: { login: mergedBy }, mergeCommit: { oid }, reviews: [], commits: [] });
  prime(root, { prs: [pr("app/dependabot")] });
  assert.equal(ownerPerChange(root).status, "not-met");
  prime(root, { prs: [pr("Copilot")] }); // an agent's login is not a person
  assert.equal(ownerPerChange(root).status, "not-met");
  prime(root, { prs: [pr("ada")] });
  const r = ownerPerChange(root);
  assert.equal(r.status, "met");
  assert.match(r.evidence, /1 by an agent account, each in a pull request a person approved or merged/);
});

test("checks before merge: a hook that runs nothing is not met on its own", () => {
  const root = repo();
  const hook = join(root, ".git", "hooks", "pre-commit");
  writeFileSync(hook, "#!/bin/sh\nexit 0\n");
  chmodSync(hook, 0o755);
  assert.equal(checksBeforeMerge(root).status, "not-met");
});

test("owner per change: human authors are met", () => {
  assert.equal(ownerPerChange(repo()).status, "met");
});

test("staged rule: one unmet Level 2 check keeps the level at 1", () => {
  assert.equal(levelReached([{ level: 2, gate: "x", status: "met", evidence: "" }]), 2);
  assert.equal(
    levelReached([
      { level: 2, gate: "x", status: "met", evidence: "" },
      { level: 2, gate: "y", status: "not-visible", evidence: "" },
    ]),
    1,
  );
});

test("a deny rule on skipping hooks: --no-verify or git commit -n, not any other -n", () => {
  for (const rule of ["Bash(git commit --no-verify*)", "Bash(git commit * --no-verify*)", "Bash(git commit -n *)", "Bash(git commit -n*)", "Bash(git commit * -n*)", "Bash(*--no-verify*)", "Bash(git * --no-verify*)"]) assert.ok(deniesNoVerify(rule), rule);
  for (const rule of ["Bash(printf -n foo)", "Bash(head -n 5*)", "Bash(git log -n *)", "Bash(git push -f*)", "Bash(git push --no-verify*)", "Bash(curl --no-verify*)"]) assert.ok(!deniesNoVerify(rule), rule);
});

test("small batches: a reviewed push over 1,000 changed lines is named as a warning, never a fail (v0.5)", () => {
  const root = repo();
  const base = execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  writeFileSync(join(root, "big.txt"), "x\n".repeat(1200));
  execFileSync("git", ["-C", root, "add", "-A"]);
  execFileSync("git", ["-C", root, "commit", "-q", "-m", "big"]);
  const head = execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  mkdirSync(join(root, "reviews", "push"), { recursive: true });
  writeFileSync(join(root, "reviews", "push", "2026-12-22_a.md"), `<!-- push review · ${base.slice(0, 10)}..${head.slice(0, 10)} -->\n\nVERDICT: PASS\n`);
  execFileSync("git", ["-C", root, "add", "-A"]);
  execFileSync("git", ["-C", root, "commit", "-q", "-m", "record"]);
  const r = smallBatches(root);
  assert.equal(r.status, "met");
  assert.match(r.evidence, /warning: 1 reviewed push over 1000 changed lines \([0-9a-f]{7} \(1200 lines\)\)/);
});
