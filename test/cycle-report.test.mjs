// cycleReport (lib/cycle-report.mjs) against figures worked out by hand from the synthetic
// fixture in scripts/fixtures/cycle-report (see its README and make-ledger.mjs), and from a
// second synthetic cycle built here with buildRecords. All records are sample data.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { centsText, closedCycles, cycleReport, e4Text, hoursText } from "../lib/cycle-report.mjs";
import { buildRecords, readLedger, verifyChain } from "../lib/ledger.mjs";
import { briefCountsText, carriedOutText, releasedText } from "../src/cycle-report.mjs";

const dir = fileURLToPath(new URL("../scripts/fixtures/cycle-report/ledger", import.meta.url));
const ledger = readLedger(dir);
const report = cycleReport(ledger.entries, "2027-01");

describe("cycle report fixture", () => {
  it("is a clean chain written by lib/ledger.mjs", () => {
    assert.deepEqual(ledger.errors, []);
    assert.deepEqual(verifyChain(ledger.entries), []);
    assert.deepEqual(ledger.files.map((f) => f.name), ["2027-01.jsonl", "2027-02.jsonl"]);
  });
});

describe("cycleReport: cycle facts", () => {
  it("reports only closed cycles", () => {
    assert.deepEqual(closedCycles(ledger.entries), ["2027-01"]);
    assert.equal(cycleReport(ledger.entries, "2027-02"), null, "2027-02 has no cycle_closed");
    assert.equal(cycleReport(ledger.entries, "2026-12"), null, "no such cycle file");
  });
  it("phase and dates from cycle_opened and cycle_closed", () => {
    assert.equal(report.cycle, "2027-01");
    assert.equal(report.nextCycle, "2027-02");
    assert.equal(report.phase, 0);
    assert.equal(report.openedAt, "2027-01-04T09:00:00Z");
    assert.equal(report.closedAt, "2027-01-31T23:00:00Z");
  });
  it("brief counts: 3 selected, 1 merged, 1 returned, 1 abandoned, 1 carried", () => {
    assert.deepEqual(report.briefCounts, { selected: 3, merged: 1, returned: 1, abandoned: 1, carried: 1 });
    assert.equal(briefCountsText(report.briefCounts), "3 selected, 1 merged, 1 returned, 1 abandoned, 1 carried");
  });
  it("pool 120.00, carried in 0.00, net 120.00 (cycle_opened), in integer cents", () => {
    assert.equal(report.poolGrossCents, 12000);
    assert.equal(report.carriedInCents, 0);
    assert.equal(report.poolNetCents, 12000);
    assert.equal(centsText(report.poolGrossCents), "120.00");
    assert.equal(centsText(report.carriedInCents), "0.00");
  });
  it("carried out: 40.00 less 2.25 = 37.75, one brief, from the next cycle's reservation_carried", () => {
    assert.deepEqual(report.carriedOut, { cents: 3775, briefs: ["2027-01-003"] });
    assert.equal(carriedOutText(report.carriedOut), "37.75 USD, 1 brief (2027-01-003)");
  });
  it("maintenance share is off in Phase 0", () => {
    assert.deepEqual(report.maintenance, { off: true, cents: null });
  });
  it("total metered cost: 3.50 + 1.2345 + 2.25 = 6.9845 (69845 E4; 699 cents rounded up)", () => {
    assert.deepEqual(report.totalCost, { e4: 69845, cents: 699 });
    assert.equal(e4Text(report.totalCost.e4), "6.9845");
  });
  it("reconciliation: the cost_reconciled record on line 29", () => {
    assert.equal(report.reconciliation.reconciled, true);
    assert.equal(report.reconciliation.recordId, "2027-01-0029");
    assert.equal(report.reconciliation.anchor, "2027-01-29");
  });
});

describe("cycleReport: briefs table", () => {
  it("lists the three selected briefs in order with state, reviewer, cost, pull request and reason", () => {
    assert.deepEqual(report.briefs, [
      { id: "2027-01-001", stateAtClose: "merged", carriedTo: null, reviewer: "@sample-reviewer-01", costE4: 35000, costCents: 350, pr: "https://github.com/sample-owner/sample-repo/pull/1", reason: null, reasonEvent: null },
      { id: "2027-01-002", stateAtClose: "abandoned", carriedTo: null, reviewer: "@sample-reviewer-01", costE4: 12345, costCents: 124, pr: null, reason: "Sample data: abandoned because the scope changed.", reasonEvent: "abandoned" },
      { id: "2027-01-003", stateAtClose: "returned", carriedTo: "2027-02", reviewer: "@sample-reviewer-01", costE4: 22500, costCents: 225, pr: "https://github.com/sample-owner/sample-repo/pull/3", reason: null, reasonEvent: null },
    ]);
    assert.deepEqual(report.briefs.map((b) => e4Text(b.costE4)), ["3.50", "1.2345", "2.25"]);
  });
});

describe("cycleReport: reviewers, value records, releases", () => {
  it("one reviewer: capacity 3, 3 briefs committed, 2 reviews, none released, 1.5 hours", () => {
    assert.deepEqual(report.reviewers, [
      { handle: "@sample-reviewer-01", capacity: 3, committed: 3, reviews: 2, released: 0, replaced: 0, reviewHoursHundredths: 150 },
    ]);
    assert.equal(hoursText(150), "1.5");
    assert.equal(releasedText(report.reviewers[0]), "None");
  });
  it("no value records (feature off) and no releases", () => {
    assert.equal(report.valueRecordsOn, false);
    assert.deepEqual(report.valueRecords, []);
    assert.deepEqual(report.releases, []);
  });
});

describe("cycleReport: missing records", () => {
  // The fixture's first cycle file up to cycle_closed only: no cost_reconciled, no next cycle.
  const closeAt = ledger.entries.findIndex((e) => e.record?.event === "cycle_closed");
  const cut = cycleReport(ledger.entries.slice(0, closeAt + 1), "2027-01");
  it("not reconciled without cost_reconciled", () => {
    assert.deepEqual(cut.reconciliation, { reconciled: false, recordId: null, anchor: null, invoiceRef: null });
  });
  it("nothing carried out without the next cycle", () => {
    assert.equal(cut.nextCycle, null);
    assert.deepEqual(cut.carriedOut, { cents: 0, briefs: [] });
    assert.equal(carriedOutText(cut.carriedOut), "0.00 USD");
    assert.equal(cut.briefCounts.carried, 0);
    assert.equal(cut.briefs[2].carriedTo, null);
  });
  it("review hours are null when no review carries them", () => {
    const noHours = ledger.entries.map((e) => (e.record?.review_hours ? { ...e, record: { ...e.record, review_hours: undefined } } : e));
    assert.equal(cycleReport(noHours, "2027-01").reviewers[0].reviewHoursHundredths, null);
  });
  it("pool figures are null when cycle_opened lacks them", () => {
    const bare = ledger.entries.map((e) => (e.record?.event === "cycle_opened" && e.file === "2027-01.jsonl" ? { ...e, record: { ...e.record, pool_gross_usd: undefined, carried_in_usd: undefined, amount_usd: undefined, phase: undefined } } : e));
    const r = cycleReport(bare, "2027-01");
    assert.equal(r.poolGrossCents, null);
    assert.equal(r.carriedInCents, null);
    assert.equal(r.poolNetCents, null);
    assert.equal(r.phase, null);
    assert.deepEqual(r.maintenance, { off: false, cents: null });
  });
});

describe("cycleReport: a Phase 1 cycle (synthetic, built here)", () => {
  const P = (handle, role) => ({ kind: "person", handle, role });
  const steward = P("@sample-steward-01", "steward");
  const r1 = P("@sample-reviewer-01", "reviewer");
  const r2 = P("@sample-reviewer-02", "reviewer");
  const id = "2027-03-001";
  const built = buildRecords([], [
    { at: "2027-03-01T09:00:00Z", event: "cycle_opened", actor: steward, phase: 1, pool_gross_usd: 50, carried_in_usd: 0, amount_usd: 50 },
    { at: "2027-03-01T09:01:00Z", event: "maintenance_allocated", actor: steward, amount_usd: 5.25 },
    { at: "2027-03-01T09:02:00Z", event: "policy_amended", actor: steward, allows: ["value_records"] },
    { at: "2027-03-01T09:03:00Z", event: "capacity_declared", actor: r1, reviewer: "@sample-reviewer-01", capacity: 1 },
    { at: "2027-03-01T09:04:00Z", brief: id, event: "proposed", actor: P("@sample-proposer-01", "proposer") },
    { at: "2027-03-01T09:05:00Z", brief: id, event: "reviewer_committed", actor: r1, reviewer: "@sample-reviewer-01" },
    { at: "2027-03-01T09:06:00Z", brief: id, event: "prompt_approved", actor: r1, prompt_sha256: "a".repeat(64), max_usd: 10, max_runs: 1 },
    { at: "2027-03-01T09:07:00Z", brief: id, event: "selected", actor: steward, amount_usd: 10 },
    { at: "2027-03-02T09:00:00Z", brief: id, event: "reviewer_released", actor: steward, prior_state: "selected", reason: "Sample data: withdrew." },
    { at: "2027-03-02T09:01:00Z", brief: id, event: "reviewer_committed", actor: r2, reviewer: "@sample-reviewer-02", replaces: "@sample-reviewer-01" },
    { at: "2027-03-02T09:02:00Z", brief: "2026-12-009", event: "value_recorded", actor: steward, value_kind: "downloads", value: 12, value_source: "UNSUPPORTED" },
    { at: "2027-03-02T09:03:00Z", brief: "2026-12-009", event: "release_published", actor: P("@sample-releaser-01", "releaser"), release: { tag: "v0.0.1-sample", provenance: "https://example.invalid/provenance" } },
    { at: "2027-03-31T23:00:00Z", event: "cycle_closed", actor: steward },
  ]);
  const entries = built.map((b) => ({ text: b.line, record: b.record, hash: b.hash, file: b.file, lineNo: b.lineNo }));
  const r = cycleReport(entries, "2027-03");
  it("maintenance share from maintenance_allocated: 5.25", () => {
    assert.deepEqual(r.maintenance, { off: false, cents: 525 });
    assert.equal(r.phase, 1);
  });
  it("released and replaced reviewers, and the replacement at close", () => {
    assert.equal(r.briefs[0].stateAtClose, "awaiting_reviewer");
    assert.equal(r.briefs[0].reviewer, "@sample-reviewer-02");
    const [first, second] = r.reviewers;
    assert.deepEqual(first, { handle: "@sample-reviewer-01", capacity: 1, committed: 1, reviews: 0, released: 1, replaced: 1, reviewHoursHundredths: null });
    assert.deepEqual(second, { handle: "@sample-reviewer-02", capacity: null, committed: 1, reviews: 0, released: 0, replaced: 0, reviewHoursHundredths: null });
    assert.equal(releasedText(first), "1 released, 1 replaced");
  });
  it("value records on, with its record; the release with its provenance", () => {
    assert.equal(r.valueRecordsOn, true);
    assert.deepEqual(r.valueRecords, [{ recordId: "2027-03-0011", brief: "2026-12-009", kind: "downloads", value: 12, source: "UNSUPPORTED" }]);
    assert.deepEqual(r.releases, [
      { recordId: "2027-03-0012", brief: "2026-12-009", tag: "v0.0.1-sample", at: "2027-03-02T09:03:00Z", by: { kind: "person", handle: "@sample-releaser-01" }, provenance: "https://example.invalid/provenance" },
    ]);
  });
  it("no metered cost: 0.00", () => {
    assert.deepEqual(r.totalCost, { e4: 0, cents: 0 });
    assert.equal(e4Text(0), "0.00");
  });
});
