#!/usr/bin/env node
// Builds the site into a temporary folder from the synthetic fixture in
// scripts/fixtures/brief (two brief files and two cycle files written with lib/ledger.mjs)
// and checks the brief pages (/ledger/briefs/<id>):
// - a brief with no ledger records says "Not yet approved." and "No runs yet.";
// - a brief with records renders every one of its records as a row (and no other record),
//   the run table with the metered cost, "Runs used: 1 of 3", the approved prompt hash
//   and, after its reservation_carried record, the carry note.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promptSha256 } from "../lib/brief.mjs";
import { readLedger } from "../lib/ledger.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const fixture = join(root, "scripts/fixtures/brief");
const errors = [];

const out = mkdtempSync(join(tmpdir(), "na-brief-"));
let pages;
try {
  execFileSync(process.execPath, [join(root, "scripts/build.mjs"), "--out", out, "--ledger", join(fixture, "ledger"), "--briefs", join(fixture, "briefs")], { stdio: "pipe" });
  const read = (id) => {
    try {
      return readFileSync(join(out, "ledger/briefs", `${id}.html`), "utf8");
    } catch {
      errors.push(`dist/ledger/briefs/${id}.html was not built.`);
      return "";
    }
  };
  pages = { full: read("2027-01-001"), empty: read("2027-01-002") };
} finally {
  rmSync(out, { recursive: true, force: true });
}
const section = (html, id) => {
  const start = html.indexOf(`id="${id}"`);
  if (start === -1) return "";
  const end = html.indexOf("</section>", start);
  return html.slice(start, end === -1 ? undefined : end);
};

// A brief with no ledger records.
const { empty, full } = pages;
for (const text of ["Not yet approved.", "No runs yet.", "<title>Sample brief with no ledger records · Native Agentic</title>", "(proposed)", "@sample-person-02, not yet committed"]) {
  if (!empty.includes(text)) errors.push(`brief with no records: "${text}" is not on the page.`);
}
if (/<tr id="2027-/.test(empty)) errors.push("brief with no records: the page shows a ledger row.");
if (empty.includes("SHA-256 of this prompt")) errors.push("brief with no records: the page shows a prompt hash note before approval.");

// A brief with records.
const id = "2027-01-001";
const ledger = readLedger(join(fixture, "ledger"));
const own = ledger.entries.filter((e) => e.record?.brief === id);
const others = ledger.entries.filter((e) => e.record && e.record.brief !== id);
const record = section(full, "record");
for (const e of own) {
  const anchor = `${e.file.slice(0, 7)}-${e.lineNo}`;
  if (!record.includes(`<tr id="${anchor}"`)) errors.push(`brief with records: row ${anchor} (${e.record.event}) is missing.`);
  if (!record.includes(`href="/ledger#${anchor}"`)) errors.push(`brief with records: row ${anchor} does not link to its row on /ledger.`);
}
for (const e of others) {
  const anchor = `${e.file.slice(0, 7)}-${e.lineNo}`;
  if (record.includes(`<tr id="${anchor}"`)) errors.push(`brief with records: row ${anchor} (${e.record.event}) belongs to no brief or another brief but is shown.`);
}
if (!record.includes(`Ledger events, brief ${id}`)) errors.push("brief with records: the record table caption is missing.");

const runs = section(full, "runs");
for (const text of ["Table 1", "Runs and cost", "sample-model-01", "2027-01-05 09:00:00Z", "2027-01-05 09:08:00Z", ">3.50<", "3.50 of 40.00", "Runs used: 1 of 3", "sample-owner/sample-repo/pull/1"]) {
  if (!runs.includes(text)) errors.push(`brief with records: "${text}" is not in the run table.`);
}
if (runs.includes("No runs yet.")) errors.push('brief with records: the page says "No runs yet."');

const sha = promptSha256(readFileSync(join(fixture, "briefs", `${id}.md`), "utf8"));
const prompt = section(full, "prompt");
if (!prompt.includes(sha)) errors.push(`brief with records: the approved hash ${sha} is not on the page.`);
if (prompt.includes("Not yet approved.")) errors.push('brief with records: the page says "Not yet approved."');

for (const text of ["carried to 2027-02", "36.50 from 2027-01, carry 1", "verdict: approve", "max_usd 40.00, max_runs 3", ">pr_opened<", "Up to 40.00 USD across up to 3 runs<"]) {
  if (!full.includes(text)) errors.push(`brief with records: "${text}" is not on the page.`);
}
if (full.includes("(proposed)")) errors.push('brief with records: the approved budget is marked "(proposed)".');

if (errors.length) {
  console.error(errors.map((e) => `test-brief: ${e}`).join("\n"));
  process.exit(1);
}
console.log(`test-brief: clean (a brief with no records and one with ${own.length} records both render)`);
