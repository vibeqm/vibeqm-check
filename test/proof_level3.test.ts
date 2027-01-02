import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { accessRegister, aiBudget, changeTrailers, dataClassification, lessonsRecorded, provenance, rulesShort, securityContact, vendorRegister } from "../src/checks/level3.js";
import { applyProofs, findProofFile, loadProofs } from "../src/proof.js";
import type { CheckResult } from "../src/types.js";

function repo(message = "first"): string {
  const root = mkdtempSync(join(tmpdir(), "vqm-"));
  const g = (...a: string[]) => execFileSync("git", ["-C", root, ...a], { stdio: "ignore" });
  g("init", "-q");
  g("config", "user.name", "Ada Person");
  g("config", "user.email", "ada@example.com");
  g("config", "commit.gpgsign", "false"); // a machine that signs every commit must not fail here
  writeFileSync(join(root, "a.txt"), "one\n");
  g("add", "-A");
  g("commit", "-q", "-m", message);
  return root;
}

const nv: CheckResult = { level: 2, gate: "Checks seen to fail", status: "not-visible", evidence: "x" };
const nm: CheckResult = { level: 2, gate: "Small batches", status: "not-met", evidence: "x" };
const proof = (gate: string, date: string) => ({ gate, evidence: "planted fault caught", by: "Ada Person", date });

test("proof upgrades not-visible to attested met", () => {
  const [r] = applyProofs([nv], [proof("checks seen to fail", "2026-10-05")], "f", new Date("2026-10-06"));
  assert.equal(r!.status, "met");
  assert.equal(r!.attested, true);
  assert.match(r!.evidence, /attested by Ada Person/);
});

test("proof never overrides not-met", () => {
  const [r] = applyProofs([nm], [proof("Small batches", "2026-10-05")], "f", new Date("2026-10-06"));
  assert.equal(r!.status, "not-met");
});

test("proof older than a year expires", () => {
  const [r] = applyProofs([nv], [proof("Checks seen to fail", "2025-01-01")], "f", new Date("2026-10-06"));
  assert.equal(r!.status, "not-visible");
  assert.match(r!.evidence, /expired/);
});

test("proof file is found in a parent folder and validated", () => {
  const parent = mkdtempSync(join(tmpdir(), "ws-"));
  const child = join(parent, "book");
  mkdirSync(child);
  writeFileSync(join(parent, "vqm-proof.json"), JSON.stringify({ proofs: [proof("Gates proven", "2026-10-05")] }));
  const f = findProofFile(child);
  assert.equal(f, join(parent, "vqm-proof.json"));
  assert.equal(loadProofs(f!).length, 1);
  writeFileSync(join(parent, "vqm-proof.json"), JSON.stringify({ proofs: [{ gate: "x" }] }));
  assert.throws(() => loadProofs(f!), /needs "evidence"/);
});

test("change trailers: Requirement and a valid Origin on every sampled change", () => {
  assert.equal(changeTrailers(repo("work")).status, "not-met");
  assert.equal(changeTrailers(repo("work\n\nRequirement: REQ-1\nOrigin: ai-recommended")).status, "met");
  assert.equal(changeTrailers(repo("work\n\nRequirement: REQ-1\nOrigin: maybe")).status, "not-met");
});

test("change trailers: a person-override needs a Decision", () => {
  const without = changeTrailers(repo("work\n\nRequirement: REQ-1\nOrigin: person-override"));
  assert.equal(without.status, "not-met");
  assert.match(without.evidence, /0 of 1 person-override/);
  assert.equal(changeTrailers(repo("work\n\nRequirement: REQ-1\nDecision: DEC-2\nOrigin: person-override")).status, "met");
});

test("provenance: a model trailer with a version counts", () => {
  assert.equal(provenance(repo("work")).status, "not-met");
  assert.equal(provenance(repo("work\n\nModel: claude-opus-5-5")).status, "met");
});

test("rules kept short: a long rules file fails", () => {
  const root = repo();
  writeFileSync(join(root, "CLAUDE.md"), "rule\n".repeat(250));
  assert.equal(rulesShort(root).status, "not-met");
  writeFileSync(join(root, "CLAUDE.md"), "rule\n".repeat(20));
  assert.equal(rulesShort(root).status, "met");
});

test("lessons recorded: dated entries count", () => {
  const root = repo();
  assert.equal(lessonsRecorded(root).status, "not-met");
  writeFileSync(join(root, "LESSONS.md"), "## 2026-10-05 Hook caught a broken tag\n");
  assert.equal(lessonsRecorded(root).status, "met");
});

test("proofs: a repo file adds to a parent file, and the nearest wins per gate", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { findProofFiles, mergeProofs } = await import("../src/proof.js");
  const top = mkdtempSync(join(tmpdir(), "vqm-proofs-"));
  const repoDir = join(top, "book");
  mkdirSync(repoDir);
  const today = new Date().toISOString().slice(0, 10);
  writeFileSync(join(top, "vqm-proof.json"), JSON.stringify({ proofs: [
    { gate: "Checks seen to fail", evidence: "parent", by: "A", date: today },
    { gate: "Peer review on every change", evidence: "parent", by: "A", date: today },
  ] }));
  writeFileSync(join(repoDir, "vqm-proof.json"), JSON.stringify({ proofs: [
    { gate: "Peer review on every change", evidence: "repo", by: "B", date: today },
  ] }));
  const files = findProofFiles(repoDir);
  assert.equal(files[0], join(repoDir, "vqm-proof.json"));
  const { proofs } = mergeProofs(files.slice(0, 2));
  assert.equal(proofs.length, 2);
  assert.equal(proofs.find((p) => p.gate === "Peer review on every change")?.evidence, "repo");
  assert.equal(proofs.find((p) => p.gate === "Checks seen to fail")?.evidence, "parent");
});

test("AI budget: met when VibeQM/ states one, not met when it only names a budget for something else", () => {
  const root = repo();
  mkdirSync(join(root, "VibeQM"));
  writeFileSync(join(root, "VibeQM", "STANDARD.md"), "# Standard\nThe marketing budget is set by the owner.\n");
  assert.equal(aiBudget(root).status, "not-met");
  writeFileSync(join(root, "VibeQM", "AI_BUDGET.md"), "# AI budget\n");
  assert.equal(aiBudget(root).status, "not-met", "a bare heading is not a budget");
  writeFileSync(join(root, "VibeQM", "AI_BUDGET.md"), "# AI budget\nThe AI budget is $50 a month, capped in the provider console; the owner is emailed at 80%.\n");
  assert.equal(aiBudget(root).status, "met");
  assert.equal(aiBudget(mkdtempSync(join(tmpdir(), "vqm-"))).status, "not-visible");
});

test("the four Level 3 records of framework v0.4.12: a bare heading is not a register", () => {
  const root = repo();
  const write = (f: string, text: string) => {
    mkdirSync(join(root, "VibeQM"), { recursive: true });
    writeFileSync(join(root, f), text);
    execFileSync("git", ["-C", root, "add", "-A"]);
    execFileSync("git", ["-C", root, "commit", "-q", "-m", f]);
  };
  assert.equal(accessRegister(root).status, "not-visible"); // no VibeQM/ yet
  write("VibeQM/ACCESS_REGISTER.md", "# Access register\n");
  const bare = accessRegister(root);
  assert.equal(bare.status, "not-met");
  assert.match(bare.evidence, /names it but does not state: at least one entry \(a table row under its header, or a list item\); the second factor people sign in with; how agent and CI keys expire or are rotated; the quarterly review/);
  write("VibeQM/ACCESS_REGISTER.md", "# Access register\n\nSigns in with a passkey. The CI token is rotated every 90 days.\nReviewed every quarter; last review 2026-12-01, nothing removed.\n");
  write("VibeQM/ACCESS_REGISTER.md", "# Access register\n\n- Ada: publish to npm\n\nPasskey. Keys rotated. Reviewed every quarter.\n");
  assert.match(accessRegister(root).evidence, /does not state: the quarterly review, with its date/);
  write("VibeQM/ACCESS_REGISTER.md", "# Access register\n\nSigns in with a passkey. The CI token is rotated every 90 days.\nReviewed every quarter; last review 2026-12-01, nothing removed.\n");
  // The parts without anyone listed are not a register.
  assert.match(accessRegister(root).evidence, /does not state: at least one entry/);
  write("VibeQM/ACCESS_REGISTER.md", "# Access register\n\n| Who | Can | Why |\n|:--|:--|:--|\n| Ada | publish to npm | maintainer |\n\nPeople sign in with a passkey. The CI token is rotated every 90 days.\nReviewed every quarter; last review 2026-12-01, nothing removed.\n");
  assert.equal(accessRegister(root).status, "met");

  assert.equal(vendorRegister(root).status, "not-met");
  write("VibeQM/VENDOR_REGISTER.md", "# Vendor register\n\nSOC 2. No training.\n");
  assert.equal(vendorRegister(root).status, "not-met");
  write("VibeQM/VENDOR_REGISTER.md", "# Vendor register\n\n- Anthropic: receives the code. SOC 2 report on request. Does not train on it.\n");
  assert.equal(vendorRegister(root).status, "met");

  write("VibeQM/DATA_CLASSIFICATION.md", "# Data classification and retention\n\nThe service keeps no logs.\n");
  assert.equal(dataClassification(root).status, "not-met");

  write("VibeQM/DATA_CLASSIFICATION.md", "# Data classification and retention\n\nThe tool keeps no data: it reads a repository and writes a report.\n");
  assert.equal(dataClassification(root).status, "met");

  assert.equal(securityContact(root).status, "not-met");
  write("SECURITY.md", "# Security\n\nWe take security seriously. Home page: https://example.com\n\nThanks.\n");
  assert.match(securityContact(root).evidence, /gives no address, link or advisory form/);
  write("SECURITY.md", "# Security\n\nReport a vulnerability through https://example.com/security/advisories/new\n");
  assert.equal(securityContact(root).status, "met");
  // A root file with no route does not hide a good one elsewhere.
  write("SECURITY.md", "# Security\n\nSee the docs.\n");
  assert.equal(securityContact(root).status, "not-met");
  mkdirSync(join(root, "docs"), { recursive: true });
  write("docs/SECURITY.md", "Report vulnerabilities to security@example.com\n");
  assert.equal(securityContact(root).status, "met");
  write("docs/SECURITY.md", "# Reporting a vulnerability\n\nUse GitHub's private security advisory form.\n");
  assert.equal(securityContact(root).status, "met");
  write("VibeQM/DATA_CLASSIFICATION.md", "# Data classification\n\nPersonal data (emails) is stored in the database, kept for 12 months, then deleted. It is encrypted at rest.\n");
  assert.match(dataClassification(root).evidence, /does not state: that confidential and personal data are encrypted in transit/);
  write("VibeQM/DATA_CLASSIFICATION.md", "# Data classification\n\nPersonal data (emails) is stored in the database, kept for 12 months, then deleted. It is encrypted in transit and at rest.\n");
  assert.equal(dataClassification(root).status, "met");
  write("VibeQM/DATA_CLASSIFICATION.md", "# Data classification\n\nThis product keeps none.\n");
  assert.equal(dataClassification(root).status, "met");
});
