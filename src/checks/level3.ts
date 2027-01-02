// Level 3 (Standardized) fact checks, from ASSESSOR.md v0.3 §2. Where a script can't
// prove a gate, the check says what proof a person must attach ("not-visible").
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { git } from "../git.js";
import type { CheckResult } from "../types.js";

const SAMPLE = 100;
const RULES_LIMIT = 200; // VQM_SPEC §6: rules files stay within a stated size limit
const RULES_FILES = ["AGENTS.md", "CLAUDE.md", "GEMINI.md", ".cursorrules", ".github/copilot-instructions.md"];
const L3_FOLDERS = ["requirements", "decisions", "plan", "risks", "quality", "tailoring"];

const r3 = (gate: string, status: CheckResult["status"], evidence: string): CheckResult => ({ level: 3, gate, status, evidence });
const vibeqm = (root: string) => join(root, "VibeQM");

function mdFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...mdFiles(p));
    else if (name.endsWith(".md")) out.push(p);
  }
  return out;
}

export function oneWrittenStandard(root: string): CheckResult {
  const gate = "One written standard";
  if (existsSync(join(vibeqm(root), "README.md"))) return r3(gate, "met", "VibeQM/README.md indexes the project's standard documents");
  return r3(gate, "not-visible", "no VibeQM/README.md indexing the project's standard documents; if the standard lives elsewhere (a shared standards repo), attach proof");
}

export function standardIsFollowed(_root: string): CheckResult {
  return r3("Standard is followed", "not-visible", "needs an audit or check that can fail (script, CI job, enforced checklist) and its record; attach proof");
}

/** Model and version recorded per change: a commit trailer naming a model with a version number. */
export function provenance(root: string): CheckResult {
  const gate = "Provenance";
  const bodies = (git(root, ["log", `-${SAMPLE}`, "--format=%B%x00"]) ?? "").split("\0").map((b) => b.trim()).filter(Boolean);
  if (!bodies.length) return r3(gate, "not-met", "no commits to sample");
  const trailer = /^(Model|AI-Model|Generated-by|Assisted-by|Co-Authored-By):.*\b(claude|opus|sonnet|haiku|gpt|o\d|gemini|glm|deepseek|llama|qwen|codex|copilot)\b.*\d/im;
  const withModel = bodies.filter((b) => trailer.test(b)).length;
  const share = withModel / bodies.length;
  const evidence = `${withModel} of ${bodies.length} sampled commits name a model and version in a trailer (e.g. "Model: claude-opus-5-5")`;
  return r3(gate, share >= 0.9 ? "met" : "not-met", evidence);
}

const TRAILER_SAMPLE = 20; // as the assessor's sample of the last 20 merged changes
const ORIGINS = ["ai-recommended", "person-override", "person-request"];

/**
 * Change trailers (VQM_SPEC §6 Level 3, DEC-171): every change on the main branch says
 * why it was made. `Requirement:` and `Origin:` on every change; `Decision:` on every
 * `person-override`. The tool sees the trailers; whether each one resolves to a real
 * requirement or decision record is the assessor's judgment.
 */
export function changeTrailers(root: string): CheckResult {
  const gate = "Change trailers";
  const out = git(root, ["log", `-${TRAILER_SAMPLE}`, "--no-merges", "--format=%(trailers:only,unfold)%x00"]);
  // one NUL after each commit, so the last piece is always empty
  const sample = (out ?? "").split("\0").slice(0, -1).map((b) => b.trim());
  if (!sample.length) return r3(gate, "not-met", "no commits to sample");
  const value = (b: string, key: string) => b.match(new RegExp(`^${key}:\\s*(.+)$`, "im"))?.[1]?.trim();
  let good = 0;
  let overrides = 0;
  let overridesWithDecision = 0;
  for (const b of sample) {
    const origin = value(b, "Origin")?.toLowerCase();
    if (origin === "person-override") {
      overrides++;
      if (value(b, "Decision")) overridesWithDecision++;
    }
    if (value(b, "Requirement") && origin && ORIGINS.includes(origin) && (origin !== "person-override" || value(b, "Decision"))) good++;
  }
  const n = sample.length;
  const evidence =
    `${good} of ${n} sampled changes carry Requirement: and a valid Origin: (${ORIGINS.join(", ")})` +
    (overrides ? `; ${overridesWithDecision} of ${overrides} person-override changes name a Decision:` : "") +
    "; whether each trailer resolves to a real record is a judgment question";
  return r3(gate, good === n ? "met" : "not-met", evidence);
}

export function preflight(_root: string): CheckResult {
  return r3("Preflight beyond green builds", "not-visible", "needs a gate that inspects real output (rendered pages, artifacts, smoke tests); attach proof");
}

export function documentationStandard(root: string): CheckResult {
  const gate = "Documentation standard";
  const base = vibeqm(root);
  if (!existsSync(base)) return r3(gate, "not-visible", "no VibeQM/ folder; documents kept elsewhere need a tailoring record (attach proof)");
  const missing = L3_FOLDERS.filter((f) => !mdFiles(join(base, f)).length);
  const noFront = mdFiles(base).filter((p) => !readFileSync(p, "utf8").startsWith("---\n")).map((p) => relative(root, p));
  if (!missing.length && !noFront.length) return r3(gate, "met", `VibeQM/ has ${L3_FOLDERS.join(", ")}, all with front matter`);
  const parts = [];
  if (missing.length) parts.push(`missing: ${missing.join(", ")}`);
  if (noFront.length) parts.push(`no front matter: ${noFront.slice(0, 5).join(", ")}${noFront.length > 5 ? "…" : ""}`);
  return r3(gate, "not-met", `${parts.join("; ")} (a tailoring record may cover them)`);
}

function settingsFiles(root: string): string[] {
  return [join(root, ".claude", "settings.json"), join(root, ".claude", "settings.local.json"), join(homedir(), ".claude", "settings.json")].filter(existsSync);
}

function readJson(p: string): any {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

export function criticalRulesEnforced(root: string): CheckResult {
  const gate = "Critical rules enforced";
  const found: string[] = [];
  for (const f of settingsFiles(root)) {
    const s = readJson(f);
    const pre = s?.hooks?.PreToolUse?.length ?? 0;
    const deny = s?.permissions?.deny?.length ?? 0;
    if (pre) found.push(`${pre} PreToolUse hook group(s) in ${f}`);
    if (deny) found.push(`${deny} deny rules in ${f}`);
  }
  const hooksPath = git(root, ["config", "core.hooksPath"])?.trim();
  if (hooksPath) found.push(`git hooks at ${hooksPath}`);
  if (!found.length) return r3(gate, "not-met", "no hooks, blocking git hooks or deny rules found");
  return r3(gate, "not-visible", `enforcement exists (${found.join("; ")}), but the mapping from each critical rule (covering every high-risk category) to its enforcement must be shown; attach proof`);
}

export function riskClasses(_root: string): CheckResult {
  return r3("Risk classes and peer review by risk", "not-visible", "the assessor re-sorts a sample of changes into risk classes and checks the required review; attach the result");
}

/** Rules files a session started in this repo loads: the repo's and its parent folders'. */
function loadedRulesFiles(root: string): string[] {
  const files: string[] = [];
  const stop = dirname(homedir());
  for (let dir = resolve(root); dir !== stop && dir !== dirname(dir); dir = dirname(dir)) {
    for (const f of RULES_FILES) if (existsSync(join(dir, f))) files.push(join(dir, f));
  }
  return files;
}

/** Each agent the repo is set up for must have a full model id with a version, not an alias. */
export function modelsPinned(root: string): CheckResult {
  const gate = "Models pinned";
  const rules = loadedRulesFiles(root).map((f) => basename(f));
  const agents: { name: string; pin: string | null }[] = [];
  if (rules.includes("CLAUDE.md")) {
    let pin: string | null = null;
    for (const f of settingsFiles(root)) {
      const m = readJson(f)?.model;
      if (typeof m === "string") { pin = `${m} (${f})`; break; }
    }
    agents.push({ name: "Claude Code", pin });
  }
  if (rules.includes("AGENTS.md")) {
    let pin: string | null = null;
    for (const f of [join(root, ".codex", "config.toml"), join(homedir(), ".codex", "config.toml")]) {
      const m = existsSync(f) ? readFileSync(f, "utf8").match(/^\s*model\s*=\s*"([^"]+)"/m) : null;
      if (m) { pin = `${m[1]} (${f})`; break; }
    }
    agents.push({ name: "Codex", pin });
  }
  if (!agents.length) return r3(gate, "not-visible", "no CLAUDE.md or AGENTS.md, so the agent in use is unknown; attach proof of the pinned model");
  const bad = agents.filter((a) => !a.pin || !/\d/.test(a.pin.split(" ")[0]!));
  const desc = agents.map((a) => `${a.name}: ${a.pin ?? "no model set (tool default)"}`).join("; ");
  return r3(gate, bad.length ? "not-met" : "met", desc + (bad.length ? ". A missing model or an alias without a version is not pinned" : ""));
}

/** Every rules file a session started in this repo loads: the repo's and its parent folders'. */
export function rulesShort(root: string): CheckResult {
  const gate = "Rules kept short and current";
  const files = loadedRulesFiles(root);
  if (!files.length) return r3(gate, "not-met", "no rules file found");
  const sizes = files.map((f) => ({ f, n: readFileSync(f, "utf8").split("\n").length }));
  const over = sizes.filter((s) => s.n > RULES_LIMIT);
  const fmt = (xs: typeof sizes) => xs.map((s) => `${s.f} (${s.n} lines)`).join("; ");
  if (!over.length) return r3(gate, "met", `all within ${RULES_LIMIT} lines: ${fmt(sizes)}`);
  const ok = sizes.filter((s) => s.n <= RULES_LIMIT);
  return r3(gate, "not-met", `over the ${RULES_LIMIT}-line limit: ${fmt(over)}${ok.length ? `. Within it: ${fmt(ok)}` : ""}`);
}

export function lessonsRecorded(root: string): CheckResult {
  const gate = "Lessons recorded";
  const candidates = [join(root, "LESSONS.md"), ...mdFiles(vibeqm(root)).filter((p) => /lesson/i.test(p))];
  for (let dir = dirname(resolve(root)); dir !== dirname(dir); dir = dirname(dir)) {
    if (existsSync(join(dir, "LESSONS.md"))) {
      candidates.push(join(dir, "LESSONS.md"));
      break;
    }
  }
  for (const f of candidates.filter(existsSync)) {
    const dated = (readFileSync(f, "utf8").match(/\b20\d\d-\d\d-\d\d\b/g) ?? []).length;
    if (dated) return r3(gate, "met", `${f}: ${dated} dated mentions`);
  }
  return r3(gate, "not-met", "no lessons log with dated entries (LESSONS.md, or a lessons file under VibeQM/)");
}

export function dataBoundary(root: string): CheckResult {
  const gate = "Data boundary";
  const hit = mdFiles(vibeqm(root)).find((p) => /data.?boundary/i.test(p) || /data boundary/i.test(readFileSync(p, "utf8")));
  if (hit) return r3(gate, "met", `${relative(root, hit)} mentions the data boundary (check it lists what may go to which AI company)`);
  return r3(gate, existsSync(vibeqm(root)) ? "not-met" : "not-visible", "no written data boundary: which code and data may go to which AI company");
}

export function aiBudget(root: string): CheckResult {
  const gate = "AI budget";
  const re = /\b(AI|model|token|API|LLM)\b[^\n]{0,80}\bbudget\b|\bbudget\b[^\n]{0,80}\b(AI|model|token|API|LLM)\b/i;
  const named = mdFiles(vibeqm(root)).filter((p) => re.test(readFileSync(p, "utf8")));
  // A heading is not a budget: the file must state a limit and who is told when it is reached.
  const limit = /\d[^\n]{0,40}\b(a month|per month|monthly|per task|a task|per day|a day)\b|\b(monthly|per-task|daily)\b[^\n]{0,40}\d/i;
  const told = /\b(told|notif\w*|alert\w*|email\w*|warn\w*)\b/i;
  const hit = named.find((p) => limit.test(readFileSync(p, "utf8")) && told.test(readFileSync(p, "utf8")));
  if (hit) return r3(gate, "met", `${relative(root, hit)} states an AI budget with its limit and who is told (check where the limit is enforced)`);
  if (named.length) return r3(gate, "not-met", `${relative(root, named[0]!)} mentions an AI budget but not both the limit (an amount a month or a task) and who is told when it is reached`);
  return r3(gate, existsSync(vibeqm(root)) ? "not-met" : "not-visible", "no AI budget: a monthly or per-task limit, where it is enforced, and who is told when it is reached");
}

/** A Level 3 register kept as a Markdown record under VibeQM/ (framework v0.4.12, DEC-183):
 * the file must name the register and hold the parts a bare heading would not. */
function register(root: string, gate: string, name: RegExp, parts: [RegExp, string][], need: string, check: string, entries = true): CheckResult {
  const named = mdFiles(vibeqm(root)).filter((p) => name.test(p) || name.test(readFileSync(p, "utf8")));
  // A register lists something: at least one entry (a table row under its header, or a
  // list item), unless the part itself says there is nothing to list.
  const listed = (text: string) => text.split("\n").filter((l) => /^\s*\|/.test(l) && !/^\s*\|[\s:|-]+$/.test(l)).length >= 2 || /^\s*[-*]\s+\S/m.test(text);
  const missing = (p: string) => {
    const text = readFileSync(p, "utf8");
    return [...(entries && !listed(text) ? ["at least one entry (a table row under its header, or a list item)"] : []), ...parts.filter(([re]) => !re.test(text)).map(([, what]) => what)];
  };
  const hit = named.find((p) => !missing(p).length);
  if (hit) return r3(gate, "met", `${relative(root, hit)} (${check})`);
  if (named.length) return r3(gate, "not-met", `${relative(root, named[0]!)} names it but does not state: ${missing(named[0]!).join("; ")}`);
  return r3(gate, existsSync(vibeqm(root)) ? "not-met" : "not-visible", need);
}

export const accessRegister = (root: string) =>
  register(
    root,
    "Access register",
    /access[ _-]?register/i,
    [
      [/\b(second factor|two[- ]factor|2FA|MFA|passkey)\b/i, "the second factor people sign in with"],
      [/\b(rotat\w*|expir\w*)\b/i, "how agent and CI keys expire or are rotated"],
      [/\b(review(?:ed)?|quarter\w*)\b[^\n]{0,80}\b20\d\d-\d\d-\d\d/i, "the quarterly review, with its date"],
    ],
    "no access register: every person, AI agent, CI job and service account that can reach production, customer data or the release channel, with what each can do, reviewed every quarter",
    "check it against the access the configuration shows: deploy keys, CI secrets, publish tokens, the agent's settings",
  );

export const vendorRegister = (root: string) =>
  register(
    root,
    "Vendor register",
    /vendor[ _-]?register/i,
    [
      [/\btrain\w*\b/i, "whether each service may train on the data"],
      [/\b(SOC ?2|ISO ?27001|security report|no (independent )?report)\b/i, "each service's independent security report, or the reason there is none"],
    ],
    "no vendor register: every outside service that holds or receives the product's code or data, the AI companies first, with what reaches it, its security report and whether it may train on the data",
    "check no service that receives code or data is missing",
  );

export const dataClassification = (root: string) =>
  register(
    root,
    "Data classification and retention",
    /data[ _-]?classification|classification and retention/i,
    [
      [/\b(public|internal|confidential|personal)\b|\bkeeps? (no data|none)\b/i, "the kinds of data it keeps (public, internal, confidential, personal), or that it keeps no data"],
      [/\b(stored|lives?|held|kept) (in|on|at)\b|\bkeeps? (no data|none)\b/i, "where each kind lives (stored in, kept on …)"],
      [/\b(retain\w*|retention|kept for)\b|\bkeeps? (no data|none)\b/i, "how long each kind of data is kept"],
      [/\b(delet\w*|eras\w*)\b|\bkeeps? (no data|none)\b/i, "how it is deleted"],
      [/\bencrypt\w*\b[\s\S]{0,200}\bin transit\b|\bin transit\b[\s\S]{0,200}\bencrypt\w*\b|\bkeeps? (no data|none)\b/i, "that confidential and personal data are encrypted in transit"],
      [/\bencrypt\w*\b[\s\S]{0,200}\bat rest\b|\bat rest\b[\s\S]{0,200}\bencrypt\w*\b|\bkeeps? (no data|none)\b/i, "and encrypted at rest"],
    ],
    "no data classification: the kinds of data the product keeps, where each lives, how long it is kept and how it is deleted; or a statement that it keeps no data",
    "check the code keeps no data the classification doesn't name",
    false,
  );

export function securityContact(root: string): CheckResult {
  const gate = "Security contact";
  const files = (git(root, ["ls-files", "--", "SECURITY.md", ".github/SECURITY.md", "docs/SECURITY.md"]) ?? "").split("\n").filter(Boolean);
  // A route to report through, said as one: an address, a link or the host's advisory
  // form, within a few lines of the words about reporting (a heading and its paragraph).
  const route = "(?:[\\w.+-]+@[\\w-]+\\.[\\w.-]+|https?:\\/\\/\\S+|security advis\\w*)";
  const about = "\\b(?:report\\w*|disclos\\w*|vulnerabilit\\w*)\\b";
  const near = new RegExp(`${about}[\\s\\S]{0,300}${route}|${route}[\\s\\S]{0,300}${about}`, "i");
  const hit = files.find((f) => near.test(readFileSync(join(root, f), "utf8")));
  if (hit) return r3(gate, "met", `${hit} says how to report a vulnerability (where the product has customers, check it says how fast they are told about an incident)`);
  if (files.length) return r3(gate, "not-met", `${files.join(", ")} gives no address, link or advisory form to report a vulnerability to`);
  return r3(gate, "not-met", "no SECURITY.md (at the root, in .github/ or in docs/) saying how to report a vulnerability");
}

const notVisible = (gate: string, need: string) => (_root: string) => r3(gate, "not-visible", need);

export const level3 = [
  oneWrittenStandard,
  standardIsFollowed,
  provenance,
  changeTrailers,
  preflight,
  documentationStandard,
  criticalRulesEnforced,
  riskClasses,
  modelsPinned,
  rulesShort,
  lessonsRecorded,
  notVisible("Change request with impact analysis", "every high-risk change needs a change request written before the code (what it touches, what could break, test, rollback), read by the owner, e.g. in VibeQM/changes/CHANGES.md; attach proof"),
  notVisible("Estimates against actuals", "tasks need an estimate of time and AI cost before the work and the actual after it, e.g. in VibeQM/changes/CHANGES.md; attach proof"),
  notVisible("Gates proven", "needs a record of each automated Level 2–3 check catching a planted fault; attach proof"),
  dataBoundary,
  aiBudget,
  accessRegister,
  vendorRegister,
  dataClassification,
  securityContact,
  notVisible("Guardrail changes approved", "every change to rules files, hooks, CI configuration and agent settings needs a person's approval; attach proof"),
  notVisible("Agent plug-ins and tools", "outside plug-ins, tool servers and skills must be pinned (to a commit hash or checksum where the source offers one) and added as high-risk changes; attach proof"),
  notVisible("Parallel agents and rollback", "agents on separate branches through the same checks, and a tried rollback; attach proof"),
  notVisible("Generated-code licensing", "a license check on new code; attach proof"),
  notVisible("Reviewer proven", "the AI peer reviewer's model and version need a record of catching a planted-fault set (at least five known-bad changes, including a weakened test and a prompt-injection case), kept where the agent can't edit it; attach proof"),
  notVisible("Service-bound items (applicability)", "a product with no live production service states an equivalent or a not-applicable reason for each service-bound item, recorded as tailoring; attach proof"),
];
