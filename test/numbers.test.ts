import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

process.env.VQM_OFFLINE = "1"; // the tests never ask a code host

import { collect, MARKER, NUMBERS_FILE, numbersMarkdown, parseFindings, parseRecord, safe } from "../src/numbers.js";

const CLI = join(import.meta.dirname, "..", "src", "cli.js");

function repo() {
  const root = mkdtempSync(join(tmpdir(), "vqm-n-"));
  const g = (...a: string[]) => execFileSync("git", ["-C", root, ...a], { encoding: "utf8" }).trim();
  g("init", "-q");
  g("config", "user.name", "Ada Person");
  g("config", "user.email", "ada@example.com");
  g("config", "commit.gpgsign", "false");
  g("remote", "add", "origin", "git@github.com:acme/shop.git");
  const commit = (files: Record<string, string>, msg: string) => {
    for (const [f, c] of Object.entries(files)) {
      mkdirSync(dirname(join(root, f)), { recursive: true });
      writeFileSync(join(root, f), c);
    }
    g("add", "-A");
    g("commit", "-q", "-m", msg);
    return g("rev-parse", "HEAD");
  };
  return { root, g, commit };
}

const record = (base: string, head: string, when: string, body: string, verdict: string) =>
  `<!-- push review · ${base.slice(0, 10)}..${head.slice(0, 10)} -->\n<!-- model: deepseek-v4-pro:cloud · stage: push · ${when} -->\n\n${body}\n\nVERDICT: ${verdict}\n`;

test("findings: list items under their heading, a sentence after a heading, and 'none' counts nothing", () => {
  const f = parseFindings("SECURITY: none.\n\nCORRECTNESS\n- `a.py:3` divides by zero.\n  Fix: guard it.\n- `b.py:9` off by one.\n\nQUESTIONS: is the cache shared?\n\nVERDICT: BLOCK");
  assert.deepEqual(
    f.map((x) => x.kind),
    ["correctness", "correctness", "question"],
  );
  assert.match(f[0].text, /divides by zero\.\nFix: guard it\./);
  const numbered = parseFindings("1. SECURITY — `x.py:1` a noqa hides S603.\n\n2. CORRECTNESS — `y.md` wrong count.\n\nVERDICT: BLOCK");
  assert.deepEqual(
    numbered.map((x) => [x.kind, x.text.slice(0, 6)]),
    [
      ["security", "`x.py:"],
      ["correctness", "`y.md`"],
    ],
  );
  assert.equal(parseFindings("SECURITY: none.\nCORRECTNESS: no blocking findings in the shown text.\n\nVERDICT: PASS").length, 0);
});

test("a record that is not a push review is not read as one", () => {
  assert.equal(parseRecord("reviews/notes.md", "# notes\n"), null);
  assert.equal(parseRecord("reviews/push/x.md", record("a".repeat(10), "b".repeat(10), "2026-11-01 10:00", "", "PASS"))?.verdict, "PASS");
});

test("a block fixed by a later commit, a block overruled by the owner, and who wrote and who caught each", () => {
  const { root, commit } = repo();
  const base = commit({ "a.py": "x = 1\n" }, "first");
  const bad = commit({ "a.py": "x = 1 / 0\n" }, "divide\n\nModel: Claude Opus 5.5 (claude-opus-5-5)\nRequirement: REQ-1\nOrigin: person-request");
  commit({ "reviews/push/2026-11-01_1000_b.deepseek.md": record(base, bad, "2026-11-01 10:00", "CORRECTNESS\n- `a.py:1` divides by zero.", "BLOCK") }, "record");
  const fix = commit({ "a.py": "x = 1\n" }, "guard\n\nModel: Claude Opus 5.5 (claude-opus-5-5)");
  const rec2 = commit({ "reviews/push/2026-11-01_1100_f.deepseek.md": record(base, fix, "2026-11-01 11:00", "QUESTIONS\n- is x used?", "PASS") }, "record 2");
  const odd = commit({ "s.json": '{"deny": []}\n' }, "deny rules\n\nCo-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>");
  commit(
    {
      "reviews/push/2026-11-02_0900_o.deepseek.md": record(rec2, odd, "2026-11-02 09:00", "SECURITY\n- `s.json` grants access.", "BLOCK"),
      "reviews/push/OVERRULED.md": "| Review | Finding | Why false | Decision | By |\n|:--|:--|:--|:--|:--|\n| 2026-11-02_0900_o.deepseek.md | grants access | it is a deny list | overrule | Ada |\n",
    },
    "overrule",
  );
  const n = collect(root);
  assert.equal(n.events.length, 3);
  const [blocked, passed, overruled] = n.events;
  assert.equal(blocked.outcome?.kind, "fixed");
  assert.deepEqual(
    blocked.outcome?.by?.map((c) => c.hash.slice(0, 7)),
    [fix.slice(0, 7)],
  );
  assert.equal(blocked.commits[0].writer, "Claude Opus 5.5 (claude-opus-5-5)");
  assert.equal(passed.findings[0].kind, "question");
  assert.equal(overruled.outcome?.kind, "overruled");
  assert.equal(overruled.commits[0].writer, "Claude Sonnet 5.5");
  const md = numbersMarkdown(root, n, "2026-11-03");
  assert.ok(md.startsWith(MARKER));
  assert.match(md, /\| Pushes blocked by the review \| 2 \|/);
  assert.match(md, /\| … fixed, then passed \| 1 \|/);
  assert.match(md, /\| … overruled as a false positive \| 1 \|/);
  assert.match(md, new RegExp(`https://github.com/acme/shop/commit/${fix}`));
  assert.match(md, /\(\.\.\/\.\.\/reviews\/push\/2026-11-01_1000_b\.deepseek\.md\)/);
  assert.match(md, /\| Claude Opus 5\.5 \(claude-opus-5-5\) \| deepseek-v4-pro:cloud \| 2 \| 1 \| 2 \|/);
});

test("the same unchanged work passing a second asking is not counted as fixed", () => {
  const { root, commit } = repo();
  const base = commit({ "a.py": "x = 1\n" }, "first");
  const head = commit({ "a.py": "x = 2\n" }, "change");
  commit(
    {
      "reviews/push/2026-11-01_1000_a.deepseek.md": record(base, head, "2026-11-01 10:00", "SECURITY\n- bad", "BLOCK"),
      "reviews/push/2026-11-01_1001_b.deepseek.md": record(base, head, "2026-11-01 10:01", "SECURITY: none.", "PASS"),
    },
    "records",
  );
  assert.equal(collect(root).events[0].outcome?.kind, "asked-again");
});

test("numbers writes its file, rewrites its own copy, and never overwrites someone else's", () => {
  const { root, commit } = repo();
  commit({ "a.py": "x\n" }, "first");
  execFileSync("node", [CLI, "numbers", root, "--offline"], { encoding: "utf8" });
  const file = join(root, NUMBERS_FILE);
  assert.ok(existsSync(file) && readFileSync(file, "utf8").startsWith(MARKER));
  execFileSync("node", [CLI, "numbers", root, "--offline"], { encoding: "utf8" });
  writeFileSync(file, "my own notes\n");
  assert.throws(() => execFileSync("node", [CLI, "numbers", root, "--offline"], { stdio: "pipe" }));
  assert.equal(readFileSync(file, "utf8"), "my own notes\n");
});

test("the init hook logs a refused commit, and numbers counts it", () => {
  const { root, g, commit } = repo();
  commit({ "a.py": "x\n" }, "first");
  const hook = readFileSync(join(import.meta.dirname, "..", "..", "templates", "level-2", ".githooks", "pre-commit"), "utf8");
  mkdirSync(join(root, ".githooks"));
  writeFileSync(join(root, ".githooks", "pre-commit"), hook.replace("<the command that runs this project's tests and linter>", "false"), { mode: 0o755 });
  g("config", "core.hooksPath", ".githooks");
  writeFileSync(join(root, "a.py"), "y\n");
  g("add", "a.py");
  assert.throws(() => execFileSync("git", ["-C", root, "commit", "-q", "-m", "bad"], { stdio: "pipe" }));
  const tsv = readFileSync(join(root, "VibeQM/metrics/CHECK_FAILURES.tsv"), "utf8").trim().split("\n");
  assert.equal(tsv.length, 2);
  assert.match(tsv[1], /\ttests and linter\ta\.py/);
  assert.equal(collect(root).localFailures?.length, 1);
  assert.match(numbersMarkdown(root, collect(root), "2026-11-03"), /\| Commits refused by the local checks \| 1 \|/);
});

test("merges, other branches and records without a verdict are not counted as changes or reviews", () => {
  const { root, g, commit } = repo();
  const base = commit({ "a.py": "x = 1\n" }, "first");
  const main = g("rev-parse", "--abbrev-ref", "HEAD");
  g("checkout", "-q", "-b", "side");
  const side = commit({ "b.py": "y = 1\n" }, "side");
  g("checkout", "-q", main);
  commit({ "c.py": "z = 1\n" }, "third");
  g("merge", "-q", "--no-ff", "-m", "merge side", "side");
  g("checkout", "-q", "-b", "unmerged");
  commit({ "d.py": "w = 1\n" }, "not on main");
  g("checkout", "-q", main);
  commit({ "reviews/push/2026-11-01_1000_a.deepseek.md": record(base, side, "2026-11-01 10:00", "CORRECTNESS\n- `b.py:1` is odd.", "MAYBE") }, "record");
  const md = numbersMarkdown(root, collect(root), "2026-12-24");
  assert.match(md, /Commits with the writing model recorded \| 0 of 3 \|/, "first, side and third: no merge, no other branch, no record commit");
  assert.match(md, /Pushes reviewed by an AI peer \| 0 \|/, "a record with no verdict is not a review");
  assert.match(md, /recommendations in passed pushes \| 0 \|/);
  assert.match(md, /Findings raised by the reviews \| 0 \|/);
});

test("text from a record never becomes HTML, a lone backtick included", () => {
  assert.equal(safe("a <b> `<c>` <d>"), "a &lt;b> `<c>` &lt;d>");
  assert.equal(safe("a ` <img src=x>"), "a ` &lt;img src=x>");
  assert.equal(safe("` <img>``"), "` &lt;img>``", "one backtick does not pair with two");
  assert.equal(safe("\\` <img> `x"), "\\` &lt;img> `x", "an escaped backtick opens nothing");
  assert.equal(safe("``a ` <b>`` <i>"), "``a ` <b>`` &lt;i>");
  assert.equal(safe("x | y"), "x \\| y");
});
