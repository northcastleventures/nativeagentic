#!/usr/bin/env node
// Builds the site twice into temporary folders: with an empty ledger folder (the
// page must say "No cycle has opened yet") and with the synthetic fixture in
// scripts/fixtures/ledger (the page must render every record in it).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const errors = [];
const build = (ledger) => {
  const out = mkdtempSync(join(tmpdir(), "na-ledger-"));
  execFileSync(process.execPath, [join(root, "scripts/build.mjs"), "--out", out, "--ledger", ledger], { stdio: "pipe" });
  const html = readFileSync(join(out, "ledger.html"), "utf8");
  rmSync(out, { recursive: true, force: true });
  return html;
};

const emptyDir = mkdtempSync(join(tmpdir(), "na-empty-"));
const empty = build(emptyDir);
rmSync(emptyDir, { recursive: true, force: true });
if (!empty.includes("No cycle has opened yet")) errors.push('empty ledger: "No cycle has opened yet" missing.');
if (!empty.includes("First cycle")) errors.push('empty ledger: "First cycle" section missing.');

const fixture = join(root, "scripts/fixtures/ledger");
const full = build(fixture);
const lines = readFileSync(join(fixture, "2027-01.jsonl"), "utf8").trim().split("\n");
if (full.includes("No cycle has opened yet")) errors.push('with a cycle file: the page still says "No cycle has opened yet".');
if (!full.includes('id="cycle-2027-01"')) errors.push("with a cycle file: cycle 2027-01 is not rendered.");
for (let i = 1; i <= lines.length; i += 1) {
  if (!full.includes(`id="2027-01-${i}"`)) errors.push(`with a cycle file: row ${i} is missing.`);
}
for (const text of ["sample-runner-1", "run_finished", "Correction of sample-r-0004: cost restated", "3.50", "-0.50", "Pending until close", "Agent,"]) {
  if (!full.includes(text)) errors.push(`with a cycle file: "${text}" is not on the page.`);
}

// An agent row names the role of the person it acted for, read from that person's own record, never their handle.
// Read inside the cycle block only: the sample rows on the same page already say "Person: steward".
// Rows 3 and 4 ran sample-brief-001, which sample-person-01 selected as steward (row 2). Row 6 ran
// sample-brief-002, which nobody selected: its role is not recorded, and no other record of theirs is used.
const cycleBlock = full.slice(full.indexOf('id="cycle-2027-01"'));
const rowOf = (row) => {
  const start = cycleBlock.indexOf(`id="2027-01-${row}"`);
  return cycleBlock.slice(start, cycleBlock.indexOf("</tr>", start));
};
for (const [row, role] of [[3, "steward"], [4, "steward"], [6, "role not recorded"]]) {
  const rowHtml = rowOf(row);
  if (!rowHtml.includes(`Person: ${role}`)) errors.push(`with a cycle file: agent row ${row} does not show "Person: ${role}".`);
  if (rowHtml.includes("sample-person-01")) errors.push(`with a cycle file: agent row ${row} shows the handle sample-person-01 where the page promises a role.`);
}

if (errors.length) {
  console.error(errors.map((e) => `test-ledger: ${e}`).join("\n"));
  process.exit(1);
}
console.log(`test-ledger: clean (empty ledger and a ${lines.length}-record cycle both render)`);
