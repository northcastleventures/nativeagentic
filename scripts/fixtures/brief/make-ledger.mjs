#!/usr/bin/env node
// Writes the synthetic ledger for scripts/test-brief.mjs (see README.md here) with
// appendRecords from lib/ledger.mjs, so record ids and the hash chain are real ones.
// Every record is sample data: handles start with "sample-", reasons with "Sample data".
//
//   node scripts/fixtures/brief/make-ledger.mjs
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promptSha256 } from "../../../lib/brief.mjs";
import { appendRecords } from "../../../lib/ledger.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const dir = join(here, "ledger");
rmSync(dir, { recursive: true, force: true });

const brief = "2027-01-001";
const sha = promptSha256(readFileSync(join(here, "briefs", `${brief}.md`), "utf8"));
const person = (handle, role) => ({ kind: "person", handle, role });
const runner = { kind: "agent", handle: "commons-runner", role: "runner", on_behalf_of: "@sample-person-03" };
const reason = "Sample data: synthetic record for scripts/test-brief.mjs.";

appendRecords(dir, [
  { at: "2027-01-04T15:00:00Z", brief: null, event: "cycle_opened", actor: person("@sample-person-03", "steward"), phase: 0, pool_gross_usd: 100, carried_in_usd: 0, amount_usd: 100, reason },
  { at: "2027-01-04T15:01:00Z", brief, event: "proposed", actor: person("@sample-person-01", "proposer"), reason },
  { at: "2027-01-04T15:02:00Z", brief: null, event: "capacity_declared", actor: person("@sample-person-02", "reviewer"), reviewer: "@sample-person-02", capacity: 3, reason },
  { at: "2027-01-04T15:03:00Z", brief, event: "reviewer_committed", actor: person("@sample-person-02", "reviewer"), reviewer: "@sample-person-02", reason },
  { at: "2027-01-04T15:04:00Z", brief, event: "prompt_approved", actor: person("@sample-person-02", "reviewer"), prompt_sha256: sha, max_usd: 40, max_runs: 3, reason },
  { at: "2027-01-04T15:05:00Z", brief, event: "selected", actor: person("@sample-person-03", "steward"), amount_usd: 40, reason },
  { at: "2027-01-05T09:00:00Z", brief, event: "run_started", actor: runner, prompt_sha256: sha, model: "sample-model-01", own_compute: false, reason },
  { at: "2027-01-05T09:08:00Z", brief, event: "run_finished", actor: runner, cost_usd: 3.5, own_compute: false, reason },
  { at: "2027-01-05T09:12:00Z", brief, event: "pr_opened", actor: runner, pr: "https://github.com/sample-owner/sample-repo/pull/1", reason },
  { at: "2027-01-06T11:00:00Z", brief, event: "review", actor: person("@sample-person-02", "reviewer"), verdict: "approve", reason },
  { at: "2027-01-31T23:00:00Z", brief: null, event: "cycle_closed", actor: person("@sample-person-03", "steward"), reason },
  { at: "2027-02-01T15:00:00Z", brief: null, event: "cycle_opened", actor: person("@sample-person-03", "steward"), phase: 0, pool_gross_usd: 100, carried_in_usd: 36.5, amount_usd: 100, reason },
  { at: "2027-02-01T15:05:00Z", brief, event: "reservation_carried", actor: person("@sample-person-03", "steward"), amount_usd: 36.5, from_cycle: "2027-01", carries: 1, reason },
]);
console.log(`make-ledger: wrote ${dir}`);
