#!/usr/bin/env node
// Writes the synthetic ledger for scripts/test-cycle-report.mjs and test/cycle-report.test.mjs
// (see README.md here) with appendRecords from lib/ledger.mjs, so record ids and the hash
// chain are real ones. Every record is sample data: handles start with "sample-", reasons
// with "Sample data".
//
//   node scripts/fixtures/cycle-report/make-ledger.mjs
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promptSha256 } from "../../../lib/brief.mjs";
import { appendRecords } from "../../../lib/ledger.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const dir = join(here, "ledger");
rmSync(dir, { recursive: true, force: true });

const [A, B, C] = ["2027-01-001", "2027-01-002", "2027-01-003"];
// A and C have brief files; B has none, so its hash is of a fixed synthetic string.
const sha = (id) => {
  const path = join(here, "briefs", `${id}.md`);
  return existsSync(path) ? promptSha256(readFileSync(path, "utf8")) : createHash("sha256").update(`Sample data: prompt of ${id}`).digest("hex");
};
const person = (handle, role) => ({ kind: "person", handle, role });
const steward = person("@sample-steward-01", "steward");
const proposer = person("@sample-proposer-01", "proposer");
const reviewer = person("@sample-reviewer-01", "reviewer");
const runner = { kind: "agent", handle: "commons-runner", role: "runner", on_behalf_of: "@sample-steward-01" };
const reason = "Sample data: synthetic record for the cycle report tests.";

const day = (d, hm) => `2027-01-${String(d).padStart(2, "0")}T${hm}:00Z`;
const setup = (id, d) => [
  { at: day(d, "10:00"), brief: id, event: "proposed", actor: proposer, reason },
  { at: day(d, "10:01"), brief: id, event: "reviewer_committed", actor: reviewer, reviewer: "@sample-reviewer-01", reason },
  { at: day(d, "10:02"), brief: id, event: "prompt_approved", actor: reviewer, prompt_sha256: sha(id), max_usd: 40, max_runs: 3, reason },
  { at: day(d, "10:03"), brief: id, event: "selected", actor: steward, amount_usd: 40, reason },
];
const run = (id, d, cost) => [
  { at: day(d, "09:00"), brief: id, event: "run_started", actor: runner, prompt_sha256: sha(id), model: "sample-model-01", own_compute: false, reason },
  { at: day(d, "09:30"), brief: id, event: "run_finished", actor: runner, cost_usd: cost, own_compute: false, reason },
];
const pr = (id, d, n) => ({ at: day(d, "09:35"), brief: id, event: "pr_opened", actor: runner, pr: `https://github.com/sample-owner/sample-repo/pull/${n}`, reason });

appendRecords(dir, [
  { at: day(4, "09:00"), brief: null, event: "cycle_opened", actor: steward, phase: 0, pool_gross_usd: 120, carried_in_usd: 0, amount_usd: 120, reason },
  { at: day(4, "09:30"), brief: null, event: "capacity_declared", actor: reviewer, reviewer: "@sample-reviewer-01", capacity: 3, reason },
  ...setup(A, 4),
  ...setup(B, 5),
  ...setup(C, 6),
  // A: one run (3.50), a pull request, an approving review with 1.5 review hours, merged.
  ...run(A, 7, 3.5),
  pr(A, 7, 1),
  { at: day(8, "11:00"), brief: A, event: "review", actor: reviewer, verdict: "approve", review_hours: 1.5, reason },
  { at: day(8, "12:00"), brief: A, event: "merged", actor: reviewer, amount_usd: 36.5, reason },
  // B: one run (1.2345), then abandoned before a pull request.
  ...run(B, 9, 1.2345),
  { at: day(10, "12:00"), brief: B, event: "abandoned", actor: steward, amount_usd: 38.76, reason: "Sample data: abandoned because the scope changed." },
  // C: one run (2.25), a pull request, a returning review without hours, returned; open at close.
  ...run(C, 11, 2.25),
  pr(C, 11, 3),
  { at: day(12, "11:00"), brief: C, event: "review", actor: reviewer, verdict: "return", reason },
  { at: day(12, "11:05"), brief: C, event: "returned", actor: reviewer, reason },
  { at: day(31, "23:00"), brief: null, event: "cycle_closed", actor: steward, reason },
  { at: day(31, "23:30"), brief: null, event: "cost_reconciled", actor: steward, invoice_ref: "Sample data: synthetic usage export line", reason },
  // The next cycle opens; C's unspent reservation (40.00 less 2.25) is its first claim.
  { at: "2027-02-01T09:00:00Z", brief: null, event: "cycle_opened", actor: steward, phase: 0, pool_gross_usd: 100, carried_in_usd: 37.75, amount_usd: 62.25, reason },
  { at: "2027-02-01T09:05:00Z", brief: C, event: "reservation_carried", actor: steward, amount_usd: 37.75, from_cycle: "2027-01", carries: 1, reason },
]);
console.log(`make-ledger: wrote ${dir}`);
