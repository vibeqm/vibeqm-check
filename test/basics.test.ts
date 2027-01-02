import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

process.env.VQM_OFFLINE = "1"; // the tests never ask a code host
import { setTodayForTests } from "../src/clock.js";

import { configurationBasics, devApartFromProd, diagrams, peerReview, placeholders, releaseTags, requirementsFirst, securityBeforePush, threeEnvironments, verificationTools } from "../src/checks/basics.js";
import { agentPermissions, agentRulesFile } from "../src/checks/level2.js";

function repo(files: Record<string, string>, tag = false): string {
  const root = mkdtempSync(join(tmpdir(), "vqm-"));
  const g = (...a: string[]) => execFileSync("git", ["-C", root, ...a], { stdio: "ignore" });
  g("init", "-q");
  g("config", "user.name", "Ada Person");
  g("config", "user.email", "ada@example.com");
  g("config", "commit.gpgsign", "false"); // a machine that signs every commit must not fail here
  for (const [f, c] of Object.entries({ "README.md": "x\n", ...files })) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), c);
  }
  g("add", "-A");
  g("commit", "-q", "-m", "first");
  if (tag) g("tag", "v1.0.0");
  return root;
}

test("security before push: secret scanning plus a review tool is met; one alone is not", () => {
  assert.equal(securityBeforePush(repo({})).status, "not-met");
  assert.equal(securityBeforePush(repo({ ".github/workflows/ci.yml": "steps:\n - uses: gitleaks/gitleaks-action\n" })).status, "not-met");
  assert.equal(securityBeforePush(repo({ ".github/workflows/ci.yml": "steps:\n - uses: gitleaks/gitleaks-action\n - uses: github/codeql-action/analyze\n" })).status, "met");
});

test("security before push: a repository with dependencies also needs a dependency scan", () => {
  const ci = "steps:\n - uses: gitleaks/gitleaks-action\n - uses: github/codeql-action/analyze\n";
  const without = securityBeforePush(repo({ "package.json": "{}", ".github/workflows/ci.yml": ci }));
  assert.equal(without.status, "not-met");
  assert.match(without.evidence, /missing a dependency vulnerability scan \(the repository has package\.json/);
  assert.equal(securityBeforePush(repo({ "package.json": "{}", ".github/workflows/ci.yml": ci + " - run: npm audit --audit-level=critical\n" })).status, "met");
  assert.equal(securityBeforePush(repo({ "package.json": "{}", ".github/workflows/ci.yml": ci, ".github/dependabot.yml": "version: 2\n" })).status, "met");
  assert.match(securityBeforePush(repo({ ".github/workflows/ci.yml": ci })).evidence, /no dependency manifest, so no dependency scan is needed/);
});

test("configuration basics: a manifest without a lockfile fails; with lockfile and tag passes", () => {
  assert.equal(configurationBasics(repo({ "package.json": "{}" }, true)).status, "not-met");
  assert.equal(configurationBasics(repo({ "package.json": "{}", "package-lock.json": "{}" }, true)).status, "met");
});

test("configuration basics: a committed private key is caught (planted fault)", () => {
  const r = configurationBasics(repo({ "key.txt": "-----BEGIN RSA " + "PRIVATE KEY-----\nabc\n"  /* split so the file itself holds no key */ }, true));
  assert.equal(r.status, "not-met");
  assert.match(r.evidence, /possible secrets committed in key\.txt/);
});

test("configuration basics: a URL slug with 'risk-' is not a key; a real-looking sk- key is", () => {
  const slug = "See https://example.com/blog/ai-risk-what-government-contractors-need-to-know\n";
  const r = configurationBasics(repo({ "package.json": "{}", "package-lock.json": "{}", "notes.md": slug }, true));
  assert.equal(r.status, "met");
  const key = "OPENAI_API_KEY=" + "sk-" + "proj-4fK9xQ2mZ7vB1nR8tY3wL6pD0sH5jC2a\n"; // split so this file holds no key
  const k = configurationBasics(repo({ "package.json": "{}", "package-lock.json": "{}", "env.txt": key }, true));
  assert.equal(k.status, "not-met");
  assert.match(k.evidence, /possible secrets committed in env\.txt/);
  // A key with no digit is still caught (push review of c35a2a7).
  const noDigit = "KEY=" + "sk-" + "abcDEFghiJKLmnoPQRstuVWXyzaBCDefgHIJ\n";
  assert.equal(configurationBasics(repo({ "package.json": "{}", "package-lock.json": "{}", "k.txt": noDigit }, true)).status, "not-met");
  // An all-lowercase key that starts a token is still caught: only the prefix's position changed.
  const lower = "/" + "sk-" + "abcdefghijklmnopqrstuvwxyzabcdefghij\n";
  assert.equal(configurationBasics(repo({ "package.json": "{}", "package-lock.json": "{}", "n.md": lower }, true)).status, "not-met");
});

test("diagrams: a mermaid block counts", () => {
  assert.equal(diagrams(repo({})).status, "not-met");
  assert.equal(diagrams(repo({ "docs/flow.md": "```mermaid\ngraph TD; A-->B\n```\n" })).status, "met");
});

test("three environments: all three names needed", () => {
  assert.equal(threeEnvironments(repo({ ".github/workflows/deploy.yml": "environment: production\n" })).status, "not-met");
  // All three named: promotion and credentials kept from the agent need a person's proof.
  assert.equal(threeEnvironments(repo({ ".github/workflows/deploy.yml": "jobs:\n dev:\n  environment: development\n stage:\n  environment: staging\n prod:\n  environment: production\n" })).status, "not-visible");
});

test("security before push: checks a hook delegates to (make, a repo script) are seen", () => {
  const root = repo({
    ".githooks/pre-commit": "#!/bin/sh\nmake -C \"$root\" check\n",
    "Makefile": "check:\n\tgitleaks dir . --redact\n\tsemgrep scan --config p/python\n",
  });
  execFileSync("git", ["-C", root, "config", "core.hooksPath", ".githooks"]);
  assert.equal(securityBeforePush(root).status, "met");
});

test("security before push: ruff with the bandit rules counts as static security analysis", () => {
  const root = repo({
    ".githooks/pre-commit": "#!/bin/sh\nmake check\n",
    "Makefile": "check:\n\truff check .\n\tgitleaks dir .\n",
    "ruff.toml": "[lint]\nselect = [\"E\", \"F\", \"S\"]\n",
  });
  execFileSync("git", ["-C", root, "config", "core.hooksPath", ".githooks"]);
  assert.equal(securityBeforePush(root).status, "met");
  const noS = repo({ ".githooks/pre-commit": "make check\n", "Makefile": "check:\n\truff check .\n\tgitleaks dir .\n", "ruff.toml": "[lint]\nselect = [\"E\"]\n" });
  execFileSync("git", ["-C", noS, "config", "core.hooksPath", ".githooks"]);
  assert.equal(securityBeforePush(noS).status, "not-met");
});

test("verification: an .editorconfig is not a linter; a markdownlint config is, once a hook or CI job runs the checks", () => {
  assert.equal(verificationTools(repo({ ".editorconfig": "root = true\n" })).status, "not-met");
  const configOnly = verificationTools(repo({ ".markdownlint-cli2.jsonc": "{}\n" }));
  assert.equal(configOnly.status, "not-met");
  assert.match(configOnly.evidence, /no enabled hook or CI job runs it or the tests/);
  const wired = verificationTools(repo({ ".markdownlint-cli2.jsonc": "{}\n", ".github/workflows/ci.yml": "steps:\n - run: npm test\n" }));
  assert.equal(wired.status, "met");
  assert.match(wired.evidence, /a hook or CI job runs `npm test`/);
});

test("security before push: a tool named only in a comment does not count", () => {
  const ci = "steps:\n # TODO: add gitleaks\n - uses: github/codeql-action/analyze\n";
  assert.equal(securityBeforePush(repo({ ".github/workflows/ci.yml": ci })).status, "not-met");
});

test("verification: Dart's analyzer config, or an analyzer run in CI, counts", () => {
  assert.equal(verificationTools(repo({})).status, "not-met");
  // A formatter is not verification: Prettier alone never meets the gate.
  assert.equal(verificationTools(repo({ ".prettierrc": "{}\n" })).status, "not-met");
  assert.equal(verificationTools(repo({ "app/analysis_options.yaml": "analyzer:\n", ".github/workflows/ci.yml": "steps:\n - run: flutter test\n" })).status, "met");
  assert.equal(verificationTools(repo({ ".github/workflows/ci.yml": "steps:\n - run: cargo clippy -- -D warnings\n" })).status, "met");
  assert.equal(verificationTools(repo({ ".github/workflows/ci.yml": "steps:\n # run: cargo clippy\n" })).status, "not-met");
});

test("configuration basics: pubspec.yaml needs pubspec.lock", () => {
  assert.equal(configurationBasics(repo({ "pubspec.yaml": "name: a\n" }, true)).status, "not-met");
  assert.equal(configurationBasics(repo({ "pubspec.yaml": "name: a\n", "pubspec.lock": "x\n" }, true)).status, "met");
});

test("configuration basics: a test key the repository's gitleaks config lists as an exception is named and needs proof, not failed", () => {
  const key = "-----BEGIN RSA " + "PRIVATE KEY-----\nabc\n";
  const toml = "[allowlist]\ndescription = \"throwaway test keys\"\npaths = [\n  '''^test/fixtures/''',\n]\n";
  const r = configurationBasics(repo({ "test/fixtures/root.pem": key, ".gitleaks.toml": toml }, true));
  assert.equal(r.status, "not-visible");
  assert.match(r.evidence, /reviewed exceptions: test\/fixtures\/root\.pem/);
  const bare = configurationBasics(repo({ "test/fixtures/root.pem": key }, true));
  assert.equal(bare.status, "not-met");
  assert.match(bare.evidence, /all under test folders/);
});

function reviewedRepo(changes: { trailer?: string; record?: boolean }[]): string {
  const root = repo({});
  for (const [i, c] of changes.entries()) {
    writeFileSync(join(root, `f${i}.txt`), `${i}\n`);
    if (c.record) {
      mkdirSync(join(root, "reviews"), { recursive: true });
      writeFileSync(join(root, "reviews", `r${i}.md`), "Reviewer: GLM 5.3\nNo findings.\n");
    }
    execFileSync("git", ["-C", root, "add", "-A"]);
    execFileSync("git", ["-C", root, "commit", "-q", "-m", `change ${i}\n\n${c.trailer ?? ""}`]);
  }
  return root;
}

const AUTHOR = "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>";
const GLM = { trailer: `Reviewed-by: GLM 5.3 (Zhipu AI)\n${AUTHOR}`, record: true };

test("peer review: a trailer without a review record does not count", () => {
  const r = peerReview(reviewedRepo([{ trailer: `Reviewed-by: GLM 5.3 (Zhipu AI)\n${AUTHOR}` }]));
  assert.equal(r.status, "not-visible");
  assert.match(r.evidence, /none has a matching review record/);
});

test("peer review: same-company models and unknown names that are not a person do not count", () => {
  for (const t of [`Reviewed-by: Claude Sonnet 5.5\n${AUTHOR}`, `Reviewed-by: GPT-5\n${AUTHOR}\nModel: gpt-5`, `Reviewed-by: SomeModel 2\n${AUTHOR}`]) {
    assert.match(peerReview(reviewedRepo([{ trailer: t, record: true }])).evidence, /none has a matching review record|no reviewed changes/);
  }
});

test("peer review: measured from adoption; needs 10 changes, then every one reviewed; one unreviewed push restarts the count", () => {
  const few = peerReview(reviewedRepo([{}, GLM, GLM]));
  assert.equal(few.status, "in-place");
  assert.match(few.evidence, /since review began \([0-9a-f]+, [0-9-]+\), 2 of 2 pushed changes were covered by a review; counts after 10 reviewed changes since adoption, 2 so far/);
  assert.deepEqual(few.progress, { done: 2, needed: 10, unit: "reviewed changes" });
  const person = { trailer: "Reviewed-by: A. Person <a@example.com>", record: true };
  assert.equal(peerReview(reviewedRepo([{}, ...Array(9).fill(person)])).status, "in-place");
  // Ten passes from a reviewer never seen to object are a habit, not yet a review (v0.5).
  const quiet = reviewedRepo([{}, ...Array(10).fill(person)]);
  const unproven = peerReview(quiet);
  assert.equal(unproven.status, "in-place");
  assert.match(unproven.evidence, /10 of 10 pushed changes were covered by a review; but the reviewer has not been seen to catch anything/);
  assert.equal(unproven.progress, undefined);
  // One planted fault the reviewer caught is enough.
  mkdirSync(join(quiet, "reviews", "planted"), { recursive: true });
  writeFileSync(join(quiet, "reviews", "planted", "2026-12-01.md"), "Planted: a weakened test.\n\nVERDICT: BLOCK\n");
  execFileSync("git", ["-C", quiet, "add", "-A"]);
  execFileSync("git", ["-C", quiet, "commit", "-q", "-m", "Planted-fault record"]);
  const enough = peerReview(quiet);
  assert.equal(enough.status, "met");
  assert.match(enough.evidence, /a planted fault the reviewer caught \(reviews\/planted\/2026-12-01\.md\)/);
  // An unreviewed change in the middle restarts the count at the next reviewed one, and is named.
  const gap = peerReview(reviewedRepo([GLM, {}, GLM]));
  assert.equal(gap.status, "in-place");
  assert.match(gap.evidence, /restarted at [0-9a-f]+ after the unreviewed change [0-9a-f]+ \([0-9-]+\)\), 1 of 1 pushed changes/);
  assert.equal(gap.progress?.done, 1);
  // An unreviewed change at the tip is not met, and says the count restarts at the next reviewed one.
  const tip = peerReview(reviewedRepo([GLM, GLM, {}]));
  assert.equal(tip.status, "not-met");
  assert.match(tip.evidence, /the latest pushed change was not reviewed: [0-9a-f]+ \([0-9-]+\); the count restarts at the next reviewed change/);
});

test("configuration basics: an allowlist outside test folders excuses nothing", () => {
  const key = "-----BEGIN RSA " + "PRIVATE KEY-----\nabc\n";
  const toml = "[allowlist]\npaths = [\n  '''.*''',\n]\n";
  assert.equal(configurationBasics(repo({ "config/prod.pem": key, ".gitleaks.toml": toml }, true)).status, "not-met");
});

test("peer review: a passing push-review record by another company counts on its own", () => {
  const root = reviewedRepo([{}, ...Array(21).fill({ trailer: AUTHOR })]);
  const [base, head] = [execFileSync("git", ["-C", root, "rev-parse", "HEAD~21"], { encoding: "utf8" }).trim(), execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).trim()];
  const record = (verdict: string, model: string) =>
    `<!-- push review · ${base.slice(0, 10)}..${head.slice(0, 10)} -->\n<!-- model: ${model} · stage: push · 2026-10-11 16:39 -->\n\nNo findings.\n\nVERDICT: ${verdict}\n`;
  const add = (name: string, text: string) => {
    mkdirSync(join(root, "reviews", "push"), { recursive: true });
    writeFileSync(join(root, "reviews", "push", name), text);
    execFileSync("git", ["-C", root, "add", "-A"]);
    execFileSync("git", ["-C", root, "commit", "-q", "-m", "Push review recorded"]);
  };
  add("a.md", record("BLOCK", "deepseek-v4-pro:cloud"));
  assert.notEqual(peerReview(root).status, "met");
  add("b.md", record("PASS", "claude-sonnet-5-5"));
  assert.notEqual(peerReview(root).status, "met"); // same company as the author
  add("c.md", record("PASS", "deepseek-v4-pro:cloud"));
  const r = peerReview(root);
  assert.equal(r.status, "met");
  assert.match(r.evidence, /21 of 21 pushed changes were covered by a review/);
  // The review is due at the push. A new commit not pushed yet doesn't count
  // against the repository; once pushed without a review, it does.
  const remote = mkdtempSync(join(tmpdir(), "vqm-remote-"));
  execFileSync("git", ["-C", remote, "init", "-q", "--bare"]);
  execFileSync("git", ["-C", root, "remote", "add", "origin", remote]);
  execFileSync("git", ["-C", root, "push", "-q", "-u", "origin", "HEAD"], { stdio: "ignore" });
  writeFileSync(join(root, "new.txt"), "x\n");
  execFileSync("git", ["-C", root, "add", "-A"]);
  execFileSync("git", ["-C", root, "commit", "-q", "-m", "work in progress"]);
  const local = peerReview(root);
  assert.equal(local.status, "met");
  assert.match(local.evidence, /1 not pushed yet, due at the next push/);
  execFileSync("git", ["-C", root, "push", "-q"], { stdio: "ignore" });
  assert.equal(peerReview(root).status, "not-met");
});

test("dev apart from prod: two named environments plus a confirmation rule; this machine's settings kept out", () => {
  process.env.HOME = mkdtempSync(join(tmpdir(), "vqm-home-")); // ignore the real ~/.claude/settings.json
  const rule = "- Never deploy or publish to production without the person's confirmation.\n";
  const envs = "Development runs on my laptop; production is the live site at https://example.com.\n";
  assert.equal(devApartFromProd(repo({})).status, "not-met");
  assert.equal(devApartFromProd(repo({ "CLAUDE.md": envs })).status, "not-met", "environments without the rule");
  assert.equal(devApartFromProd(repo({ "CLAUDE.md": rule })).status, "not-met", "the rule without environments");
  assert.equal(devApartFromProd(repo({ "CLAUDE.md": envs + rule })).status, "met");
  // Not live yet, said in so many words, with the rule ready.
  assert.equal(devApartFromProd(repo({ "CLAUDE.md": "Nothing is published yet.\n" + rule })).status, "met");
  // Config files show the environments; an ask rule in the project's settings is the rule.
  const settings = JSON.stringify({ permissions: { ask: ["Bash(firebase deploy*)"] } });
  assert.equal(devApartFromProd(repo({ ".firebaserc": JSON.stringify({ projects: { default: "app-dev", prod: "app-prod" } }), ".claude/settings.json": settings })).status, "met");
  assert.equal(devApartFromProd(repo({ "config/development.yaml": "a\n", "config/production.yaml": "b\n", "CLAUDE.md": rule })).status, "met");
  // A note counts by what it says, not by its name.
  assert.equal(devApartFromProd(repo({ "docs/DEV_AND_PRODUCTION.md": "\n", "CLAUDE.md": rule })).status, "not-met", "an empty note");
  assert.equal(devApartFromProd(repo({ "docs/ENVIRONMENTS.md": "Development: my laptop.\nProduction: the app store listing.\n", "CLAUDE.md": rule })).status, "met");
  // A note's name is not a pair of config files, and "never ... production" alone is not a publish rule.
  assert.equal(devApartFromProd(repo({ "docs/DEV_AND_PRODUCTION.md": "x\n", "CLAUDE.md": "never wire that flag into production\n" })).status, "not-met");
});

test("placeholders: a template's blanks are found; tags, links, code and comparisons are not", () => {
  assert.deepEqual(placeholders("- Build: <command>\n- High-risk areas: <login and permissions,\n  payments>.\n"), ["<command>", "<login and permissions, payments>"]);
  const real = [
    "Line one<br>two <br/> <br /> <hr /> <details><summary>More</summary></details>",
    "<blockquote>quoted</blockquote> <figure><figcaption>A</figcaption></figure> <samp>out</samp>",
    "See <https://vibeqm.com> or write to <ada@example.com>.",
    '<img src="logo.png"> <a href="x">link</a>',
    "Run `npm test -- <file>` before pushing.",
    "```\nlet x: Array<string> = f<T>(y);\n```",
    "<!-- fill in <command> later -->",
    "Keep it small: 0 < size and size > 0 both hold; Map<string, number> too.",
  ].join("\n");
  assert.deepEqual(placeholders(real), []);
});

test("requirements first: a requirements file still holding a template's blanks is not evidence", () => {
  const blank = "| REQ-001 | <What the system must do, in one sentence> | <A result someone can check> |\n";
  const filled = "| REQ-001 | Sign in with email | A wrong password is refused |\n";
  const issue = { ".github/ISSUE_TEMPLATE/change.md": "## Acceptance criteria\n- [ ] <A result someone can check>\n" };
  assert.equal(requirementsFirst(repo({ "VibeQM/requirements/REQUIREMENTS.md": blank })).status, "not-met");
  assert.match(requirementsFirst(repo({ "VibeQM/requirements/REQUIREMENTS.md": blank })).evidence, /still holds 2 template blanks/);
  assert.equal(requirementsFirst(repo({ "VibeQM/requirements/REQUIREMENTS.md": filled })).status, "met");
  // An issue template is meant to hold blanks, and counts alone...
  assert.equal(requirementsFirst(repo(issue)).status, "met");
  // ...but not beside a requirements file copied and left unfilled.
  assert.equal(requirementsFirst(repo({ ...issue, "VibeQM/requirements/REQUIREMENTS.md": blank })).status, "not-met");
});

test("dev apart from prod: a template's blank Environments section, or its 'nothing is live yet' option, names nothing", () => {
  process.env.HOME = mkdtempSync(join(tmpdir(), "vqm-home-"));
  const rule = "- Never deploy or publish to production without my confirmation.\n";
  const blank = "## Environments\n- Development: <where it runs>.\n- Production: <the live address, or \"nothing is live yet\">.\n" + rule;
  const r = devApartFromProd(repo({ "AGENTS.md": blank }));
  assert.equal(r.status, "not-met");
  assert.match(r.evidence, /"Environments" section still holds template blanks/);
  const filled = "## Environments\n- Development: this machine.\n- Production: https://example.com.\n" + rule;
  assert.equal(devApartFromProd(repo({ "AGENTS.md": filled })).status, "met");
  assert.equal(devApartFromProd(repo({ "AGENTS.md": "## Environments\n- Production: nothing is live yet.\n" + rule })).status, "met");
  // Two filled notes: the second is not reported as blank (it once threw).
  const note = "Development: my laptop.\nProduction: the live site.\n";
  assert.equal(devApartFromProd(repo({ "docs/ENVIRONMENTS.md": note, "ops/environments.md": note, "AGENTS.md": rule })).status, "met");
});

test("agent permissions: an unreadable settings file is not a limit", () => {
  process.env.HOME = mkdtempSync(join(tmpdir(), "vqm-home-"));
  const broken = agentPermissions(repo({ ".claude/settings.json": "{ not json" }));
  assert.equal(broken.status, "not-visible");
  assert.match(broken.evidence, /unreadable settings/);
  const denied = agentPermissions(repo({ ".claude/settings.json": JSON.stringify({ permissions: { deny: ["Bash(git push --force*)"] } }) }));
  assert.equal(denied.status, "met");
});

test("agent permissions and the publish rule: only settings committed to the repository count", (t) => {
  const home = mkdtempSync(join(tmpdir(), "vqm-home-"));
  const before = process.env.HOME;
  t.after(() => {
    process.env.HOME = before;
  });
  process.env.HOME = home;
  const deny = JSON.stringify({ permissions: { deny: ["Bash(git push --force*)"], ask: ["Bash(npm publish*)"] } });
  mkdirSync(join(home, ".claude"), { recursive: true });
  writeFileSync(join(home, ".claude", "settings.json"), deny);
  // This machine's settings alone: real limits here, but clones and CI don't have them.
  const machine = agentPermissions(repo({}));
  assert.equal(machine.status, "not-visible");
  assert.match(machine.evidence, /not committed, so other clones and CI don't have them/);
  const envs = "## Environments\n- Development: this machine.\n- Production: https://example.com.\n";
  const dev = devApartFromProd(repo({ "AGENTS.md": envs }));
  assert.equal(dev.status, "not-met", "an ask rule on this machine only is not the repository's rule");
  assert.match(dev.evidence, /found only in .*which other clones and CI don't have/);
  // A project settings file that was never committed is this machine's too.
  const untracked = repo({});
  mkdirSync(join(untracked, ".claude"));
  writeFileSync(join(untracked, ".claude", "settings.json"), deny);
  assert.equal(agentPermissions(untracked).status, "not-visible");
  // Committed, it counts.
  assert.equal(agentPermissions(repo({ ".claude/settings.json": deny })).status, "met");
  assert.equal(devApartFromProd(repo({ "AGENTS.md": envs, ".claude/settings.json": deny })).status, "met");
  // Edits not committed yet are not in any clone: the committed version is read.
  const edited = repo({ ".claude/settings.json": JSON.stringify({ permissions: {} }) });
  writeFileSync(join(edited, ".claude", "settings.json"), deny);
  assert.equal(agentPermissions(edited).status, "not-visible");
});

test("agent rules file: a git-ignored or never-committed rules file does not count", () => {
  const ignored = agentRulesFile(repo({ ".gitignore": "CLAUDE.md\n", "CLAUDE.md": "# Rules\nRun the tests before every commit.\n" }));
  assert.equal(ignored.status, "not-met");
  assert.match(ignored.evidence, /not committed/);
  const untracked = repo({});
  writeFileSync(join(untracked, "AGENTS.md"), "# Rules\nRun the tests before every commit.\n");
  assert.equal(agentRulesFile(untracked).status, "not-met", "never committed, though not ignored");
  assert.equal(agentRulesFile(repo({ "CLAUDE.md": "# Rules\nRun the tests before every commit.\n" })).status, "met");
});

test("configuration basics: the tool's own source does not read as a secret", () => {
  const src = readFileSync(new URL("../../src/checks/basics.ts", import.meta.url), "utf8");
  const r = configurationBasics(repo({ "package.json": "{}\n", "package-lock.json": "{}\n", "src/basics.ts": src }, true));
  assert.doesNotMatch(r.evidence, /secret/i);
});

test("configuration basics: a local working tag never pushed is not a release; 'not yet released' then needs no tag", () => {
  const note = "Not yet released: nothing is published on KDP so far.";
  assert.ok(releaseTags(["baseline-2026-10-28"], [], note).ok, "an unpushed baseline tag plus the note is met");
  assert.match(releaseTags(["baseline-2026-10-28"], [], undefined).problem ?? "", /none pushed to the host/);
  assert.match(releaseTags([], null, undefined).problem ?? "", /no release tags/);
  assert.ok(releaseTags([], null, note).ok);
  assert.match(releaseTags(["v1.0.0"], ["v1.0.0"], note).ok ?? "", /1 release tag\(s\), pushed/);
  assert.match(releaseTags(["kdp-2026-11-04"], null, undefined).ok ?? "", /none looks like a version/);
});

test("peer review: a BLOCK the owner overruled as a false positive counts as reviewed; one without the row does not (DEC-180)", () => {
  const root = reviewedRepo([{}, ...Array(21).fill({ trailer: AUTHOR })]);
  const [base, head] = [execFileSync("git", ["-C", root, "rev-parse", "HEAD~21"], { encoding: "utf8" }).trim(), execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).trim()];
  const block = `<!-- push review · ${base.slice(0, 10)}..${head.slice(0, 10)} -->\n<!-- model: deepseek-v4-pro:cloud · stage: push · 2026-11-23 18:05 -->\n\nSECURITY: settings grant write access.\n\nVERDICT: BLOCK\n`;
  const add = (name: string, text: string) => {
    mkdirSync(join(root, "reviews", "push"), { recursive: true });
    writeFileSync(join(root, "reviews", "push", name), text);
    execFileSync("git", ["-C", root, "add", "-A"]);
    execFileSync("git", ["-C", root, "commit", "-q", "-m", "Push review recorded"]);
  };
  add("2026-11-23_1805_abc.deepseek.md", block);
  assert.notEqual(peerReview(root).status, "met");
  add("OVERRULED.md", "| Review | Date | Finding | Why false | Owner's decision | Who |\n|:--|:--|:--|:--|:--|:--|\n| 2026-11-23_1805_abc.deepseek.md | 2026-11-23 | grants write access | the lines are deny rules | «overrule it» | the owner |\n");
  // The overrule makes the change count as reviewed; a false positive is not a catch.
  const r = peerReview(root);
  assert.equal(r.status, "in-place");
  assert.match(r.evidence, /21 of 21 pushed changes were covered by a review; 1 blocking review overruled by the owner as a false positive/);
  assert.match(r.evidence, /has not been seen to catch anything/);
  add("2026-11-24_0900_def.deepseek.md", block.replace("2026-11-23 18:05", "2026-11-24 09:00"));
  // A later pass of other work is not this block fixed.
  const other = execFileSync("git", ["-C", root, "rev-parse", "HEAD~25", "HEAD~24"], { encoding: "utf8" }).trim().split("\n");
  add("2026-11-24_0905_xyz.deepseek.md", `<!-- push review · ${other[0]!.slice(0, 10)}..${other[1]!.slice(0, 10)} -->\n<!-- model: deepseek-v4-pro:cloud · stage: push · 2026-11-24 09:05 -->\n\nNo findings.\n\nVERDICT: PASS\n`);
  assert.match(peerReview(root).evidence, /has not been seen to catch anything/);
  add("2026-11-24_0910_def.deepseek.md", block.replace("SECURITY: settings grant write access.", "No findings.").replace("VERDICT: BLOCK", "VERDICT: PASS"));
  const caught = peerReview(root);
  assert.equal(caught.status, "met");
  assert.match(caught.evidence, /the reviewer blocked 1 of 2 reviewed pushes, and a passing review followed/);
});

test("peer review: an accepted risk counts until its end date, then the change is unreviewed again (v0.5, DEC-190)", () => {
  const root = reviewedRepo([{}, ...Array(12).fill({ trailer: AUTHOR })]);
  const [base, head] = [execFileSync("git", ["-C", root, "rev-parse", "HEAD~12"], { encoding: "utf8" }).trim(), execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).trim()];
  const add = (name: string, text: string) => {
    mkdirSync(join(root, "reviews", "push"), { recursive: true });
    writeFileSync(join(root, "reviews", "push", name), text);
    execFileSync("git", ["-C", root, "add", "-A"]);
    execFileSync("git", ["-C", root, "commit", "-q", "-m", "Push review recorded"]);
  };
  add("2026-12-01_0900_abc.deepseek.md", `<!-- push review · ${base.slice(0, 10)}..${head.slice(0, 10)} -->\n<!-- model: deepseek-v4-pro:cloud · stage: push · 2026-12-01 09:00 -->\n\nCORRECTNESS: the audit check became a warning.\n\nVERDICT: BLOCK\n`);
  const row = (rest: string) => `| Review | Date | Finding | Why | Owner's decision | Who |\n|:--|:--|:--|:--|:--|:--|\n| 2026-12-01_0900_abc.deepseek.md | 2026-12-01 | check became a warning | ${rest} | «keep it a warning» | the owner |\n`;
  setTodayForTests("2026-12-15");
  try {
    add("OVERRULED.md", row("accepted risk until 2027-02-15: older books catch up at their next visit"));
    const live = peerReview(root);
    assert.match(live.evidence, /12 of 12 pushed changes were covered by a review; 1 blocking review overruled by the owner \(0 as a false positive, 1 as an accepted risk: 2026-12-01_0900_abc\.deepseek\.md until 2027-02-15\)/);
    setTodayForTests("2027-02-16");
    const lapsed = peerReview(root);
    assert.notEqual(lapsed.status, "met");
    assert.match(lapsed.evidence, /accepted risk past its end date or its limit, no longer counted as reviewed until it is fixed or renewed: 2026-12-01_0900_abc\.deepseek\.md until 2027-02-15/);
    // A renewal is a later row for the same finding: it is the one in force.
    add("OVERRULED.md", row("accepted risk until 2027-02-15: older books catch up") + "| 2026-12-01_0900_abc.deepseek.md | 2027-02-16 | check became a warning | accepted risk until 2027-04-30: renewed, two books left | «renew it» | the owner |\n");
    assert.match(peerReview(root).evidence, /1 as an accepted risk: 2026-12-01_0900_abc\.deepseek\.md until 2027-04-30\)/);
    // A recorded date in the future can't shorten the risk.
    add("OVERRULED.md", "| 2026-12-01_0900_abc.deepseek.md | 2027-12-01 | check became a warning | accepted risk until 2027-12-02 | «keep it» | the owner |\n");
    assert.match(peerReview(root).evidence, /until 2027-12-02 \(more than 90 days after it was recorded, or no recorded date: not counted/);
    // No end date is no accepted risk; more than 90 days is named.
    add("OVERRULED.md", row("accepted risk, no date"));
    assert.match(peerReview(root).evidence, /no end date/);
    setTodayForTests("2026-12-15");
    add("OVERRULED.md", row("accepted risk until 2027-06-01"));
    const long = peerReview(root);
    assert.notEqual(long.status, "met");
    assert.match(long.evidence, /until 2027-06-01 \(more than 90 days after it was recorded, or no recorded date: not counted/);
    // A row with no date but the end date falls back to the date in the record's name.
    add("OVERRULED.md", "| 2026-12-01_0900_abc.deepseek.md | check became a warning | accepted risk until 2099-01-01 | «keep it» | the owner |\n");
    assert.match(peerReview(root).evidence, /until 2099-01-01 \(more than 90 days/);
  } finally {
    setTodayForTests(null);
  }
});

test("configuration basics: a README is assessed (v0.5)", () => {
  const root = repo({}, true);
  assert.equal(configurationBasics(root).status, "met");
  execFileSync("git", ["-C", root, "rm", "-q", "README.md"]);
  execFileSync("git", ["-C", root, "commit", "-q", "-m", "no readme"]);
  const r = configurationBasics(root);
  assert.equal(r.status, "not-met");
  assert.match(r.evidence, /no README at the root/);
});

test("development apart from production: a deployed entry file that was never committed is not met (v0.5)", () => {
  const rules = "Development runs on my machine; production is the Worker. Ask me to confirm before you deploy.\n";
  const ok = devApartFromProd(repo({ "AGENTS.md": rules, "wrangler.toml": 'name = "w"\nmain = "src/worker.js"\n', "src/worker.js": "export default {}\n" }));
  assert.doesNotMatch(ok.evidence, /is not committed/);
  const missing = devApartFromProd(repo({ "AGENTS.md": rules, "wrangler.toml": 'name = "w"\nmain = "src/worker.js"\n' }));
  assert.equal(missing.status, "not-met");
  assert.match(missing.evidence, /wrangler\.toml deploys src\/worker\.js, which is not committed/);
  assert.doesNotMatch(devApartFromProd(repo({ "AGENTS.md": rules, "wrangler.toml": 'main = "dist/worker.js"\n' })).evidence, /is not committed/);
});
