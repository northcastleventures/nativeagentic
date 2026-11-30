import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  GENESIS,
  EVENTS,
  ALL_EVENTS,
  FEATURES,
  TRANSITIONS,
  BRIEF_STATES,
  hashLine,
  readLedger,
  parseCycleFile,
  verifyChain,
  replay,
  applyEntry,
  initialState,
  briefCostCents,
  briefCostBreakdown,
  remainingBudgetUsd,
  unspentReservation,
  awaitingMs,
  countingReviews,
  releasedHandles,
  cycleUnreservedCents,
  openBriefs,
  nextRecord,
  buildRecords,
  appendRecords,
  orderRecordKeys,
  formatAt,
  isValidAt,
  formatRecordId,
  parseRecordId,
  hasAtMostDecimals,
  usdToCents,
  usdToE4,
  targetFile,
  checkRequiredFields,
} from "../lib/ledger.mjs";
import { parseMaintainers, readMaintainers, isMaintainer } from "../lib/maintainers.mjs";

const fixtures = fileURLToPath(new URL("./fixtures/core/", import.meta.url));

// ---------------------------------------------------------------------------
// Scenario helpers

const STEWARD = { kind: "person", handle: "@palizadeh", role: "steward" };
const REVIEWER = { kind: "person", handle: "@palizad", role: "reviewer" };
const REPLACEMENT = { kind: "person", handle: "@test-replacement", role: "reviewer" };
const PROPOSER = { kind: "person", handle: "@test-proposer", role: "proposer" };
const RUNNER = { kind: "agent", handle: "commons-runner", role: "runner", on_behalf_of: "@palizadeh" };
const SHA = "a".repeat(64);
const SHA2 = "b".repeat(64);
const B = "2026-12-001";

/** Builds entries in memory; records without `at` get one minute apart from `start`. */
function entriesOf(partials, start = "2026-12-01T00:00:00Z") {
  let t = Date.parse(start);
  const withAt = partials.map((p) => {
    if (p.at) {
      t = Date.parse(p.at);
      return p;
    }
    t += 60_000;
    return { ...p, at: formatAt(t) };
  });
  return buildRecords([], withAt).map((b) => ({ text: b.line, record: b.record, hash: b.hash, file: b.file, lineNo: b.lineNo }));
}

const open = (extra = {}) => ({ at: "2026-12-01T00:00:00Z", event: "cycle_opened", actor: STEWARD, phase: 0, pool_gross_usd: 200, carried_in_usd: 0, amount_usd: 200, ...extra });
const close = (extra = {}) => ({ event: "cycle_closed", actor: STEWARD, ...extra });
const ev = (event, actor, extra = {}) => ({ brief: B, event, actor, ...extra });
const proposed = () => ev("proposed", PROPOSER);
const committed = (actor = REVIEWER, extra = {}) => ev("reviewer_committed", actor, extra);
const approved = (actor = REVIEWER, sha = SHA, extra = {}) => ev("prompt_approved", actor, { prompt_sha256: sha, max_usd: 40, max_runs: 3, ...extra });
const selected = (extra = {}) => ev("selected", STEWARD, { amount_usd: 40, reason: "Phase 0 selection.", ...extra });
const runStarted = (extra = {}) => ev("run_started", RUNNER, { prompt_sha256: SHA, model: "claude-opus-5-5", own_compute: false, ...extra });
const runFinished = (cost = 3.1234, extra = {}) => ev("run_finished", RUNNER, { cost_usd: cost, own_compute: false, ...extra });
const prOpened = (n = 1) => ev("pr_opened", RUNNER, { pr: `https://example.invalid/pull/${n}` });
const review = (actor = REVIEWER, verdict = "approve") => ev("review", actor, { verdict });
const released = (prior, extra = {}) => ev("reviewer_released", STEWARD, { prior_state: prior, reason: "Lapsed.", ...extra });

const toSelected = () => [open(), { event: "capacity_declared", actor: REVIEWER, reviewer: "@palizad", capacity: 3 }, proposed(), committed(), approved(), selected()];

const tmp = () => mkdtempSync(join(tmpdir(), "na-ledger-core-"));
const rules = (errors) => errors.map((e) => e.rule);

// ---------------------------------------------------------------------------

describe("constants", () => {
  it("GENESIS is 64 zeros", () => assert.equal(GENESIS, "0".repeat(64)));
  it("EVENTS follows ledger spec section 3", () => {
    assert.equal(EVENTS.brief.length, 17);
    assert.equal(EVENTS.cycle.length, 13);
    assert.deepEqual(EVENTS.afterMerge, ["value_recorded", "release_published"]);
    assert.deepEqual(EVENTS.money, ["reimbursement_claimed", "reimbursement_paid", "payout", "refund", "payment"]);
    assert.deepEqual(EVENTS.any, ["correction"]);
    assert.equal(new Set(ALL_EVENTS).size, ALL_EVENTS.length);
  });
  it("FEATURES lists the seven switchable features", () => {
    assert.deepEqual(FEATURES, ["own_compute", "funders", "reimbursement", "payouts", "refunds", "value_records", "agent_spending"]);
  });
  it("every brief event has a transition row and every target is a state", () => {
    for (const event of EVENTS.brief) assert.ok(TRANSITIONS[event], event);
    for (const table of Object.values(TRANSITIONS)) {
      for (const target of Object.values(table)) assert.ok(target === "*" || BRIEF_STATES.includes(target), target);
    }
  });
});

describe("small helpers", () => {
  it("hashLine is SHA-256 hex of UTF-8 bytes", () => {
    assert.equal(hashLine("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    assert.equal(hashLine("é"), createHash("sha256").update(Buffer.from("é", "utf8")).digest("hex"));
  });
  it("formatAt and isValidAt use second precision with Z", () => {
    assert.equal(formatAt(Date.parse("2026-12-01T15:02:00.123Z")), "2026-12-01T15:02:00Z");
    assert.ok(isValidAt("2026-12-01T15:02:00Z"));
    for (const bad of ["2026-12-01T15:02:00.000Z", "2026-12-01T15:02:00+00:00", "2026-12-01 15:02:00Z", "2026-02-30T00:00:00Z", 5, null]) {
      assert.equal(isValidAt(bad), false, String(bad));
    }
  });
  it("record ids", () => {
    assert.equal(formatRecordId("2026-12", 7), "2026-12-0007");
    assert.deepEqual(parseRecordId("2026-12-0007"), { cycle: "2026-12", seq: 7 });
    assert.equal(parseRecordId("r-0001"), null);
    assert.equal(parseRecordId("2026-12-7"), null);
  });
  it("money helpers use integers", () => {
    assert.equal(usdToCents(0.1 + 0.2), 30);
    assert.equal(usdToE4(3.1234), 31234);
    assert.equal(usdToCents("40"), null);
    assert.ok(hasAtMostDecimals(40.25, 2));
    assert.ok(!hasAtMostDecimals(40.255, 2));
    assert.ok(hasAtMostDecimals(1.2345, 4));
    assert.ok(!hasAtMostDecimals("1", 2));
  });
  it("orderRecordKeys puts the fixed keys first and keeps the rest in order", () => {
    const ordered = orderRecordKeys({ z: 1, actor: {}, event: "e", brief: null, prev_hash: "p", at: "a", id: "i", a: 2 });
    assert.deepEqual(Object.keys(ordered), ["id", "at", "prev_hash", "brief", "event", "actor", "z", "a"]);
  });
  it("checkRequiredFields names each missing field and bad actor parts", () => {
    assert.equal(checkRequiredFields({}).length, 6);
    const problems = checkRequiredFields({ id: "x", at: "x", prev_hash: "x", brief: 5, event: "e", actor: { kind: "robot", handle: "", role: "boss" } });
    assert.equal(problems.length, 4);
  });
});

describe("readLedger", () => {
  it("returns nothing for a missing or empty directory", () => {
    assert.deepEqual(readLedger(join(tmpdir(), "na-does-not-exist-xyz")), { files: [], entries: [], errors: [] });
    const dir = tmp();
    writeFileSync(join(dir, ".gitkeep"), "");
    writeFileSync(join(dir, "README.md"), "# notes\n");
    assert.deepEqual(readLedger(dir), { files: [], entries: [], errors: [] });
    rmSync(dir, { recursive: true });
  });
  it("reads files in lexical order with line numbers and hashes", () => {
    const dir = tmp();
    writeFileSync(join(dir, "2026-12.jsonl"), '{"a":2}\n');
    writeFileSync(join(dir, "2026-11.jsonl"), '{"a":1}\n{"a":1.5}\n');
    const { files, entries, errors } = readLedger(dir);
    assert.deepEqual(errors, []);
    assert.deepEqual(files.map((f) => [f.name, f.cycle]), [["2026-11.jsonl", "2026-11"], ["2026-12.jsonl", "2026-12"]]);
    assert.deepEqual(entries.map((e) => [e.file, e.lineNo, e.record.a]), [["2026-11.jsonl", 1, 1], ["2026-11.jsonl", 2, 1.5], ["2026-12.jsonl", 1, 2]]);
    assert.equal(entries[0].hash, hashLine('{"a":1}'));
    rmSync(dir, { recursive: true });
  });
  it("reports a blank line and skips it", () => {
    const r = parseCycleFile("2026-12.jsonl", '{"a":1}\n\n{"a":2}\n');
    assert.deepEqual(r.errors.map((e) => [e.lineNo, e.message]), [[2, "blank line"]]);
    assert.equal(r.lines.length, 2);
    assert.equal(r.lines[1].lineNo, 3);
  });
  it("reports a whitespace-only line as blank", () => {
    assert.equal(parseCycleFile("2026-12.jsonl", '{"a":1}\n  \n').errors[0].message, "blank line");
  });
  it("reports a missing trailing newline", () => {
    const r = parseCycleFile("2026-12.jsonl", '{"a":1}\n{"a":2}');
    assert.equal(r.errors.length, 1);
    assert.match(r.errors[0].message, /newline/);
    assert.equal(r.errors[0].lineNo, 2);
    assert.equal(r.lines.length, 2);
  });
  it("reports CR line endings and hashes the bytes as they are", () => {
    const r = parseCycleFile("2026-12.jsonl", '{"a":1}\r\n');
    assert.match(r.errors[0].message, /CR/);
    assert.equal(r.lines[0].hash, hashLine('{"a":1}\r'));
  });
  it("reports bad JSON and non-objects without throwing, keeping the line for the chain", () => {
    const r = parseCycleFile("2026-12.jsonl", '{"a":\n[1]\n"s"\n');
    assert.equal(r.errors.length, 3);
    assert.equal(r.lines.length, 3);
    assert.equal(r.lines[0].record, null);
    assert.equal(r.lines[0].hash, hashLine('{"a":'));
  });
  it("reports an empty cycle file", () => {
    assert.match(parseCycleFile("2026-12.jsonl", "").errors[0].message, /empty/);
  });
});

describe("verifyChain", () => {
  it("accepts an empty ledger", () => assert.deepEqual(verifyChain([]), []));

  it("accepts a ledger built by nextRecord, starting from GENESIS", () => {
    const entries = entriesOf(toSelected());
    assert.equal(entries[0].record.prev_hash, GENESIS);
    assert.equal(entries[1].record.prev_hash, entries[0].hash);
    assert.deepEqual(verifyChain(entries), []);
  });

  it("refuses a first line that does not chain to GENESIS", () => {
    const entries = entriesOf([open()]);
    const record = { ...entries[0].record, prev_hash: "f".repeat(64) };
    const text = JSON.stringify(record);
    const errors = verifyChain([{ ...entries[0], text, record, hash: hashLine(text) }]);
    assert.deepEqual(rules(errors), ["prev_hash"]);
  });

  it("chains across files: a file's first line hashes the previous file's last line", () => {
    const dir = tmp();
    appendRecords(dir, [{ at: "2026-11-20T10:00:00Z", brief: B, event: "proposed", actor: PROPOSER }]);
    appendRecords(dir, [open()]);
    const { files, entries, errors } = readLedger(dir);
    assert.deepEqual(errors, []);
    assert.deepEqual(files.map((f) => f.name), ["2026-11.jsonl", "2026-12.jsonl"]);
    assert.equal(entries[1].record.prev_hash, entries[0].hash);
    assert.equal(entries[1].record.id, "2026-12-0001");
    assert.deepEqual(verifyChain(entries), []);
    // Break the cross-file link.
    const bad = entries[1].text.replace(entries[0].hash, "0".repeat(64));
    writeFileSync(join(dir, "2026-12.jsonl"), `${bad}\n`);
    const again = readLedger(dir);
    assert.deepEqual(rules(verifyChain(again.entries)), ["prev_hash"]);
    rmSync(dir, { recursive: true });
  });

  it("detects a tampered line on disk through the next line's prev_hash", () => {
    const dir = tmp();
    appendRecords(dir, toSelected().map((p, i) => ({ ...p, at: formatAt(Date.parse("2026-12-01T00:00:00Z") + i * 60_000) })));
    const path = join(dir, "2026-12.jsonl");
    writeFileSync(path, readFileSync(path, "utf8").replace('"capacity":3', '"capacity":2'));
    const { entries, errors } = readLedger(dir);
    assert.deepEqual(errors, []);
    assert.deepEqual(verifyChain(entries).map((e) => [e.lineNo, e.rule]), [[3, "prev_hash"]]);
    rmSync(dir, { recursive: true });
  });

  it("detects a tampered line in the middle", () => {
    const entries = entriesOf(toSelected());
    const text = entries[2].text.replace("@test-proposer", "@someone-else");
    const changed = [...entries];
    changed[2] = { ...entries[2], text, record: JSON.parse(text), hash: hashLine(text) };
    const errors = verifyChain(changed);
    assert.deepEqual(errors.map((e) => [e.lineNo, e.rule]), [[4, "prev_hash"]]);
  });

  it("detects reordered lines", () => {
    const entries = entriesOf(toSelected());
    const swapped = [entries[0], entries[2], entries[1], ...entries.slice(3)].map((e, i) => ({ ...e, lineNo: i + 1 }));
    const r = rules(verifyChain(swapped));
    assert.ok(r.includes("prev_hash"));
    assert.ok(r.includes("id"));
    assert.ok(r.includes("at"));
  });

  it("detects duplicate ids", () => {
    const entries = entriesOf([open(), proposed()]);
    const record = { ...entries[1].record, id: entries[0].record.id };
    const text = JSON.stringify(record);
    const errors = verifyChain([entries[0], { ...entries[1], record, text, hash: hashLine(text) }]);
    assert.ok(errors.some((e) => e.rule === "id" && /duplicate/.test(e.message)));
  });

  it("detects malformed ids and ids that do not match their place", () => {
    const entries = entriesOf([open()]);
    for (const id of ["r-0001", "2026-12-0002", "2026-11-0001", 7]) {
      const record = { ...entries[0].record, id };
      const text = JSON.stringify(record);
      assert.deepEqual(rules(verifyChain([{ ...entries[0], record, text, hash: hashLine(text) }])), ["id"], String(id));
    }
  });

  it("detects a decreasing at and a malformed at", () => {
    const entries = entriesOf([open(), proposed(), committed()]);
    const record = { ...entries[2].record, at: "2026-11-30T23:59:59Z" };
    const text = JSON.stringify(record);
    const errors = verifyChain([entries[0], entries[1], { ...entries[2], record, text, hash: hashLine(text) }]);
    assert.deepEqual(rules(errors), ["at"]);
    const record2 = { ...entries[1].record, at: "2026-12-01T00:01:00.000Z" };
    const text2 = JSON.stringify(record2);
    assert.ok(rules(verifyChain([entries[0], { ...entries[1], record: record2, text: text2, hash: hashLine(text2) }])).includes("at"));
  });

  it("allows equal at values", () => {
    const entries = entriesOf([open(), { ...proposed(), at: "2026-12-01T00:00:00Z" }]);
    assert.deepEqual(verifyChain(entries), []);
  });

  it("flags missing required fields", () => {
    const entries = entriesOf([open()]);
    const { actor, ...record } = entries[0].record;
    const text = JSON.stringify(record);
    assert.deepEqual(rules(verifyChain([{ ...entries[0], record, text, hash: hashLine(text) }])), ["record"]);
  });

  it("still advances the chain over a line that is not JSON", () => {
    const entries = entriesOf([open(), proposed()]);
    const broken = { text: "{oops", record: null, hash: hashLine("{oops"), file: "2026-12.jsonl", lineNo: 2 };
    const third = nextRecord([entries[0], broken], { ...committed(), at: "2026-12-01T00:05:00Z" });
    const errors = verifyChain([entries[0], broken, { text: third.line, record: third.record, hash: third.hash, file: third.file, lineNo: 3 }]);
    assert.deepEqual(errors, []);
  });

  it("checks file placement", () => {
    // A new file that does not start with cycle_opened.
    const a = entriesOf([open(), proposed()]);
    const moved = { ...a[1], file: "2027-01.jsonl", lineNo: 1 };
    const rec = { ...moved.record, id: "2027-01-0001" };
    const text = JSON.stringify(rec);
    assert.ok(verifyChain([a[0], { ...moved, record: rec, text, hash: hashLine(text) }]).some((e) => e.rule === "file"));
    // A cycle_opened in a file of another month.
    const b = entriesOf([{ ...open(), at: "2026-12-01T00:00:00Z" }]);
    const wrong = { ...b[0], file: "2026-11.jsonl" };
    const rec2 = { ...wrong.record, id: "2026-11-0001" };
    const text2 = JSON.stringify(rec2);
    assert.deepEqual(rules(verifyChain([{ ...wrong, record: rec2, text: text2, hash: hashLine(text2) }])), ["file"]);
    // A second cycle_opened in the same file.
    const c = entriesOf([open(), close()]);
    const second = nextRecordUnchecked(c, { ...open(), at: "2026-12-20T00:00:00Z" });
    assert.ok(verifyChain([...c, second]).some((e) => e.rule === "file"));
    // A first-ever record in a file of another month.
    const d = entriesOf([{ ...proposed(), at: "2026-11-20T00:00:00Z" }]);
    const rec3 = { ...d[0].record, id: "2026-12-0001" };
    const text3 = JSON.stringify(rec3);
    assert.deepEqual(rules(verifyChain([{ ...d[0], file: "2026-12.jsonl", record: rec3, text: text3, hash: hashLine(text3) }])), ["file"]);
  });
});

/** Places a record in the last file without targetFile's refusal (to build bad ledgers). */
function nextRecordUnchecked(entries, partial) {
  const last = entries.at(-1);
  const seq = entries.filter((e) => e.file === last.file).length + 1;
  const record = orderRecordKeys({ ...partial, id: formatRecordId(last.file.slice(0, 7), seq), prev_hash: last.hash, brief: partial.brief ?? null });
  const text = JSON.stringify(record);
  return { text, record, hash: hashLine(text), file: last.file, lineNo: seq };
}

describe("nextRecord and appendRecords", () => {
  it("fills id, at, prev_hash and brief, and orders keys with no spaces", () => {
    const { record, line, file, hash } = nextRecord([], { reason: "Opening.", phase: 0, actor: STEWARD, event: "cycle_opened", pool_gross_usd: 200, carried_in_usd: 0, amount_usd: 200 }, { now: Date.parse("2026-12-01T15:02:00.500Z") });
    assert.equal(file, "2026-12.jsonl");
    assert.equal(record.id, "2026-12-0001");
    assert.equal(record.at, "2026-12-01T15:02:00Z");
    assert.equal(record.prev_hash, GENESIS);
    assert.equal(record.brief, null);
    assert.deepEqual(Object.keys(record).slice(0, 6), ["id", "at", "prev_hash", "brief", "event", "actor"]);
    assert.deepEqual(Object.keys(record).slice(6), ["reason", "phase", "pool_gross_usd", "carried_in_usd", "amount_usd"]);
    assert.ok(!/[:,] /.test(line));
    assert.equal(line, JSON.stringify(record));
    assert.equal(hash, hashLine(line));
  });

  it("refuses records without an event or actor, a bad at, or an at earlier than the last", () => {
    const entries = entriesOf([open()]);
    assert.throws(() => nextRecord(entries, { actor: STEWARD }), /event/);
    assert.throws(() => nextRecord(entries, { event: "proposed" }), /actor/);
    assert.throws(() => nextRecord(entries, { ...proposed(), at: "2026-12-01" }), /ISO/);
    assert.throws(() => nextRecord(entries, { ...proposed(), at: "2026-11-30T00:00:00Z" }), /earlier/);
  });

  it("keeps records after cycle_closed in the closed cycle's file until the next cycle_opened", () => {
    const entries = entriesOf([open(), close({ at: "2026-12-31T23:00:00Z" })]);
    const reconciled = nextRecord(entries, { event: "cost_reconciled", actor: STEWARD, at: "2027-01-02T00:00:00Z", invoice_ref: "usage export" });
    assert.equal(reconciled.file, "2026-12.jsonl");
    assert.equal(reconciled.record.id, "2026-12-0003");
    const more = [...entries, { text: reconciled.line, record: reconciled.record, hash: reconciled.hash, file: reconciled.file, lineNo: 3 }];
    const opened = nextRecord(more, { ...open(), at: "2027-01-02T01:00:00Z" });
    assert.equal(opened.file, "2027-01.jsonl");
    assert.equal(opened.record.id, "2027-01-0001");
    assert.equal(opened.record.prev_hash, reconciled.hash);
  });

  it("puts a cycle's records in its opening file even when at moves into the next month", () => {
    const entries = entriesOf([open()]);
    const late = nextRecord(entries, { ...proposed(), at: "2027-01-03T00:00:00Z" });
    assert.equal(late.file, "2026-12.jsonl");
  });

  it("refuses a second cycle_opened in one file and a cycle file before the last", () => {
    const entries = entriesOf([open(), close()]);
    assert.throws(() => nextRecord(entries, { ...open(), at: "2026-12-20T00:00:00Z" }), /already holds a cycle_opened/);
    const jan = entriesOf([{ ...open(), at: "2027-01-01T00:00:00Z" }]);
    assert.equal(targetFile(jan, { event: "cycle_opened", at: "2026-12-31T00:00:00Z" }).error !== null, true);
  });

  it("lets proposals made before the first cycle share the opening month's file", () => {
    const entries = entriesOf([{ ...proposed(), at: "2026-12-01T00:00:00Z" }]);
    const opened = nextRecord(entries, { ...open(), at: "2026-12-01T00:01:00Z" });
    assert.equal(opened.file, "2026-12.jsonl");
    assert.equal(opened.record.id, "2026-12-0002");
  });

  it("appendRecords writes lines that read back and verify, with hashes of the bytes on disk", () => {
    const dir = join(tmp(), "ledger");
    const written = appendRecords(dir, [open(), { ...proposed(), at: "2026-12-01T00:01:00Z" }]);
    assert.equal(written.length, 2);
    const text = readFileSync(join(dir, "2026-12.jsonl"), "utf8");
    assert.ok(text.endsWith("\n"));
    assert.equal(text, `${written[0].line}\n${written[1].line}\n`);
    const { entries, errors } = readLedger(dir);
    assert.deepEqual(errors, []);
    assert.deepEqual(verifyChain(entries), []);
    assert.equal(entries[1].record.prev_hash, hashLine(text.split("\n")[0]));
    const more = appendRecords(dir, [{ ...committed(), at: "2026-12-01T00:02:00Z" }]);
    assert.equal(more[0].record.id, "2026-12-0003");
    assert.equal(more[0].record.prev_hash, entries[1].hash);
  });

  it("appendRecords uses now for at", () => {
    const dir = tmp();
    const [w] = appendRecords(dir, [{ event: "cycle_opened", actor: STEWARD, phase: 0 }], { now: new Date("2026-12-01T09:00:00Z") });
    assert.equal(w.record.at, "2026-12-01T09:00:00Z");
    rmSync(dir, { recursive: true });
  });

  it("appendRecords refuses a ledger that does not parse or verify, and writes nothing", () => {
    const dir = tmp();
    writeFileSync(join(dir, "2026-12.jsonl"), '{"a":1}');
    assert.throws(() => appendRecords(dir, [open()]), /does not verify/);
    assert.equal(readFileSync(join(dir, "2026-12.jsonl"), "utf8"), '{"a":1}');
    rmSync(dir, { recursive: true });
  });

  it("appendRecords writes nothing when one of several records cannot be placed", () => {
    const dir = tmp();
    assert.throws(() => appendRecords(dir, [open(), { ...proposed(), at: "2026-11-01T00:00:00Z" }]), /earlier/);
    assert.deepEqual(readLedger(dir).files, []);
    rmSync(dir, { recursive: true });
  });
});

describe("the fixture ledger", () => {
  it("test/fixtures/core/ledger reads cleanly and verifies", () => {
    const { entries, errors } = readLedger(join(fixtures, "ledger"));
    assert.deepEqual(errors, []);
    assert.ok(entries.length > 10);
    assert.deepEqual(verifyChain(entries), []);
    const state = replay(entries, { maintainers: readMaintainers(join(fixtures, "MAINTAINERS")) });
    assert.deepEqual(state.errors, []);
    assert.equal(state.briefs["2026-12-001"].state, "merged");
  });
});

// ---------------------------------------------------------------------------

describe("replay: lifecycle", () => {
  it("walks proposed -> reviewer_committed -> eligible -> selected -> running -> run_finished -> pr_opened -> merged", () => {
    const steps = [...toSelected(), runStarted(), runFinished(3.1234), prOpened(), review(), ev("merged", STEWARD, { amount_usd: 36.87 })];
    const entries = entriesOf(steps);
    const seen = [];
    const state = initialState();
    for (const entry of entries) {
      applyEntry(state, entry);
      if (entry.record.brief) seen.push(state.briefs[B].state);
    }
    assert.deepEqual(seen, ["proposed", "reviewer_committed", "eligible", "selected", "running", "run_finished", "pr_opened", "pr_opened", "merged"]);
    assert.deepEqual(state.errors, []);
    const b = state.briefs[B];
    assert.equal(b.proposer, "@test-proposer");
    assert.equal(b.currentReviewer, "@palizad");
    assert.equal(b.firstApprovedSha, SHA);
    assert.equal(b.approvedSha, SHA);
    assert.equal(b.maxUsd, 40);
    assert.equal(b.maxRuns, 3);
    assert.equal(b.selectedBy, "@palizadeh");
    assert.equal(b.selectedCycle, "2026-12");
    assert.equal(b.runs, 1);
    assert.deepEqual(b.prs, ["https://example.invalid/pull/1"]);
    assert.equal(b.lastPrOpenedAt, entries[8].record.at);
    assert.equal(b.reviews.length, 1);
    assert.equal(b.reviews[0].verdict, "approve");
    assert.deepEqual(b.costs.map((c) => [c.costUsd, c.ownCompute]), [[3.1234, false]]);
    assert.equal(briefCostCents(b), 313);
    assert.equal(remainingBudgetUsd(b), 36.8766);
    assert.equal(b.releasedCents, 3687);
    assert.equal(b.history.length, 9);
    assert.deepEqual(b.history[0], { event: "proposed", at: entries[2].record.at, recordId: entries[2].record.id });
    // The unspent part went back to the pool.
    assert.equal(state.cycle.reservations[B], 313);
    assert.equal(cycleUnreservedCents(state.cycle), 20000 - 313);
  });

  it("returned -> running -> run_finished -> pr_opened again", () => {
    const state = replay(entriesOf([...toSelected(), runStarted(), runFinished(5), prOpened(1), review(REVIEWER, "return"), ev("returned", REVIEWER, { reason: "Tests fail." }), runStarted(), runFinished(4), prOpened(2)]));
    const b = state.briefs[B];
    assert.deepEqual(state.errors, []);
    assert.equal(b.state, "pr_opened");
    assert.equal(b.runs, 2);
    assert.equal(b.prs.length, 2);
    assert.equal(remainingBudgetUsd(b), 31);
  });

  it("run_finished -> running for a next run without a pull request", () => {
    const state = replay(entriesOf([...toSelected(), runStarted(), runFinished(1), runStarted(), runFinished(1)]));
    assert.deepEqual(state.errors, []);
    assert.equal(state.briefs[B].state, "run_finished");
    assert.equal(state.briefs[B].runs, 2);
  });

  it("prompt_reopened: eligible -> reviewer_committed, and the next approval is the new first approval", () => {
    const state = replay(entriesOf([open(), proposed(), committed(), approved(REVIEWER, SHA), ev("prompt_reopened", REVIEWER, { reason: "Prompt fixed." }), approved(REVIEWER, SHA2)]));
    assert.deepEqual(state.errors, []);
    const b = state.briefs[B];
    assert.equal(b.state, "eligible");
    assert.equal(b.firstApprovedSha, SHA2);
    assert.equal(b.approvedSha, SHA2);
    const mid = replay(entriesOf([open(), proposed(), committed(), approved(), ev("prompt_reopened", REVIEWER)]));
    assert.equal(mid.briefs[B].state, "reviewer_committed");
    assert.equal(mid.briefs[B].approvedSha, null);
    assert.equal(mid.briefs[B].maxUsd, null);
  });

  it("prompt_reopened is refused outside eligible", () => {
    const state = replay(entriesOf([...toSelected(), ev("prompt_reopened", REVIEWER)]));
    assert.equal(state.briefs[B].state, "selected");
    assert.deepEqual(rules(state.errors), ["transition"]);
  });

  for (const [name, upTo] of [
    ["proposed", [open(), proposed()]],
    ["reviewer_committed", [open(), proposed(), committed()]],
    ["eligible", [open(), proposed(), committed(), approved()]],
  ]) {
    it(`rejected from ${name}`, () => {
      const state = replay(entriesOf([...upTo, ev("rejected", STEWARD, { reason: "Out of scope." })]));
      assert.deepEqual(state.errors, []);
      assert.equal(state.briefs[B].state, "rejected");
    });
  }

  it("rejected after selection is refused", () => {
    const state = replay(entriesOf([...toSelected(), ev("rejected", STEWARD)]));
    assert.equal(state.briefs[B].state, "selected");
    assert.deepEqual(rules(state.errors), ["transition"]);
  });

  for (const [name, upTo] of [
    ["reviewer_committed", [open(), proposed(), committed()]],
    ["eligible", [open(), proposed(), committed(), approved()]],
  ]) {
    it(`reviewer_released from ${name} returns the brief to proposed`, () => {
      const state = replay(entriesOf([...upTo, released(name)]));
      assert.deepEqual(state.errors, []);
      const b = state.briefs[B];
      assert.equal(b.state, "proposed");
      assert.equal(b.currentReviewer, null);
      assert.equal(b.awaiting, null);
      assert.equal(b.approvedSha, null);
      assert.ok(b.reviewers[0].releasedAt);
      assert.deepEqual([...releasedHandles(b)], ["@palizad"]);
    });
  }

  it("a new reviewer can commit after a release before selection", () => {
    const state = replay(entriesOf([open(), proposed(), committed(), released("reviewer_committed"), committed(REPLACEMENT), approved(REPLACEMENT, SHA2)]));
    assert.deepEqual(state.errors, []);
    assert.equal(state.briefs[B].state, "eligible");
    assert.equal(state.briefs[B].currentReviewer, "@test-replacement");
    assert.equal(state.briefs[B].firstApprovedSha, SHA2);
  });

  const openStates = {
    selected: [],
    running: [runStarted()],
    run_finished: [runStarted(), runFinished(1)],
    pr_opened: [runStarted(), runFinished(1), prOpened()],
    returned: [runStarted(), runFinished(1), prOpened(), ev("returned", REVIEWER)],
  };
  for (const [name, rest] of Object.entries(openStates)) {
    it(`abandoned from ${name}`, () => {
      const state = replay(entriesOf([...toSelected(), ...rest, ev("abandoned", STEWARD, { reason: "Out of runs." })]));
      assert.deepEqual(state.errors, []);
      assert.equal(state.briefs[B].state, "abandoned");
      assert.ok(state.briefs[B].endedAt);
    });
    it(`reviewer_released from ${name} moves to awaiting_reviewer with prior_state`, () => {
      const state = replay(entriesOf([...toSelected(), ...rest, released(name)]));
      assert.deepEqual(state.errors, []);
      const b = state.briefs[B];
      assert.equal(b.state, "awaiting_reviewer");
      assert.equal(b.awaiting.priorState, name);
      assert.equal(b.awaiting.resumeState, name);
      assert.equal(b.awaiting.totalMsSoFar, 0);
      assert.equal(b.currentReviewer, null);
    });
  }

  it("abandoned from awaiting_reviewer and from pre-selection states", () => {
    const a = replay(entriesOf([...toSelected(), released("selected"), ev("abandoned", STEWARD, { reason: "No replacement in 14 days." })]));
    assert.deepEqual(a.errors, []);
    assert.equal(a.briefs[B].state, "abandoned");
    assert.equal(a.briefs[B].awaiting, null);
    const b = replay(entriesOf([open(), proposed(), ev("abandoned", STEWARD)]));
    assert.equal(b.briefs[B].state, "proposed");
    assert.deepEqual(rules(b.errors), ["transition"]);
  });

  it("refuses invalid transitions, keeps the state and flags them", () => {
    const cases = [
      [[open(), proposed(), committed(), approved(), runStarted()], "eligible"],
      [[open(), proposed(), selected()], "proposed"],
      [[...toSelected(), runStarted(), runFinished(1), prOpened(), ev("returned", REVIEWER), ev("merged", STEWARD)], "returned"],
      [[...toSelected(), prOpened()], "selected"],
      [[...toSelected(), runFinished(1)], "selected"],
      [[open(), proposed(), proposed()], "proposed"],
      [[open(), proposed(), committed(), committed(REPLACEMENT)], "reviewer_committed"],
      [[...toSelected(), review()], "selected"],
      [[...toSelected(), runStarted(), runFinished(1), prOpened(), ev("merged", STEWARD), runStarted()], "merged"],
    ];
    for (const [steps, expected] of cases) {
      const state = replay(entriesOf(steps));
      assert.equal(state.briefs[B].state, expected, steps.at(-1).event);
      assert.ok(state.errors.some((e) => e.rule === "transition"), steps.at(-1).event);
      assert.ok(state.errors.every((e) => e.recordId && e.file && e.lineNo));
    }
  });

  it("still records costs and runs it refused, so checks see them", () => {
    const state = replay(entriesOf([open(), proposed(), committed(), approved(), runStarted(), runFinished(2)]));
    const b = state.briefs[B];
    assert.equal(b.runs, 1);
    assert.equal(b.costs.length, 1);
    assert.equal(b.state, "eligible");
  });

  it("flags a brief event with no proposed record, and one with no brief id", () => {
    const state = replay(entriesOf([open(), committed(), { event: "selected", actor: STEWARD, amount_usd: 1 }]));
    assert.equal(state.briefs[B].state, null);
    assert.deepEqual(rules(state.errors), ["transition", "record"]);
  });

  it("keeps and flags unknown events", () => {
    const state = replay(entriesOf([open(), { event: "teleported", actor: STEWARD }]));
    assert.equal(state.unknown.length, 1);
    assert.equal(state.unknown[0].record.event, "teleported");
    assert.deepEqual(rules(state.errors), ["event"]);
    assert.equal(state.events.teleported.length, 1);
  });

  it("indexes every record by event", () => {
    const state = replay(entriesOf(toSelected()));
    assert.equal(state.events.cycle_opened.length, 1);
    assert.equal(state.events.selected[0].brief, B);
    assert.equal(state.events.selected[0].lineNo, 6);
  });
});

describe("replay: reviewer drop-out", () => {
  it("replacement commit and approval leave the brief in awaiting_reviewer; resumed returns it to the recorded state", () => {
    const steps = [
      ...toSelected(),
      { ...released("selected"), at: "2026-12-02T00:00:00Z" },
      { event: "capacity_declared", actor: REPLACEMENT, reviewer: "@test-replacement", capacity: 1, at: "2026-12-03T00:00:00Z" },
      { ...committed(REPLACEMENT, { replaces: "@palizad" }), at: "2026-12-03T00:01:00Z" },
      { ...approved(REPLACEMENT, SHA), at: "2026-12-04T00:00:00Z" },
    ];
    const waiting = replay(entriesOf(steps));
    assert.deepEqual(waiting.errors, []);
    const w = waiting.briefs[B];
    assert.equal(w.state, "awaiting_reviewer");
    assert.equal(w.currentReviewer, "@test-replacement");
    assert.equal(w.reviewers[1].replaces, "@palizad");
    assert.equal(w.awaiting.replacementApprovedAt, "2026-12-04T00:00:00Z");
    assert.equal(w.approvals[1].replacement, true);
    assert.equal(w.firstApprovedSha, SHA);
    assert.equal(awaitingMs(w, "2026-12-05T00:00:00Z"), 3 * 86_400_000);

    const resumed = replay(entriesOf([...steps, { ...ev("resumed", STEWARD, { state: "selected", reason: "Replacement approved." }), at: "2026-12-05T00:00:00Z" }, runStarted()]));
    assert.deepEqual(resumed.errors, []);
    const r = resumed.briefs[B];
    assert.equal(r.state, "running");
    assert.equal(r.awaiting, null);
    assert.equal(r.awaitingTotalMs, 3 * 86_400_000);
    assert.equal(awaitingMs(r, "2026-12-30T00:00:00Z"), 3 * 86_400_000);
  });

  it("counts awaiting_reviewer time in total across releases", () => {
    const steps = [
      ...toSelected(),
      { ...released("selected"), at: "2026-12-02T00:00:00Z" },
      { ...committed(REPLACEMENT, { replaces: "@palizad" }), at: "2026-12-03T00:00:00Z" },
      { ...approved(REPLACEMENT), at: "2026-12-03T00:00:00Z" },
      { ...ev("resumed", STEWARD, { state: "selected" }), at: "2026-12-04T00:00:00Z" },
      { ...released("selected", { reviewer: "@test-replacement" }), at: "2026-12-10T00:00:00Z" },
    ];
    const state = replay(entriesOf(steps));
    assert.deepEqual(state.errors, []);
    const b = state.briefs[B];
    assert.equal(b.state, "awaiting_reviewer");
    assert.equal(b.awaitingTotalMs, 2 * 86_400_000);
    assert.equal(b.awaiting.totalMsSoFar, 2 * 86_400_000);
    assert.equal(b.awaiting.since, "2026-12-10T00:00:00Z");
    assert.equal(awaitingMs(b, "2026-12-22T00:00:00Z"), 14 * 86_400_000);
    assert.deepEqual([...releasedHandles(b)].sort(), ["@palizad", "@test-replacement"]);
  });

  it("a run in progress finishes during the wait: cost recorded, state stays, resume target becomes run_finished", () => {
    const steps = [...toSelected(), runStarted(), released("running"), runFinished(2.5)];
    const state = replay(entriesOf(steps));
    assert.deepEqual(state.errors, []);
    const b = state.briefs[B];
    assert.equal(b.state, "awaiting_reviewer");
    assert.equal(b.awaiting.priorState, "running");
    assert.equal(b.awaiting.resumeState, "run_finished");
    assert.equal(b.costs.length, 1);
    const resumedWrong = replay(entriesOf([...steps, committed(REPLACEMENT, { replaces: "@palizad" }), approved(REPLACEMENT), ev("resumed", STEWARD, { state: "running" })]));
    assert.deepEqual(rules(resumedWrong.errors), ["resumed"]);
    assert.equal(resumedWrong.briefs[B].state, "running");
    const resumedRight = replay(entriesOf([...steps, committed(REPLACEMENT, { replaces: "@palizad" }), approved(REPLACEMENT), ev("resumed", STEWARD, { state: "run_finished" }), prOpened()]));
    assert.deepEqual(resumedRight.errors, []);
    assert.equal(resumedRight.briefs[B].state, "pr_opened");
  });

  it("flags run_started and pr_opened while awaiting_reviewer", () => {
    const a = replay(entriesOf([...toSelected(), released("selected"), runStarted()]));
    assert.equal(a.briefs[B].state, "awaiting_reviewer");
    assert.deepEqual(rules(a.errors), ["transition"]);
    assert.equal(a.briefs[B].runsStarted.length, 1);
    const b = replay(entriesOf([...toSelected(), runStarted(), runFinished(1), released("run_finished"), prOpened()]));
    assert.deepEqual(rules(b.errors), ["transition"]);
    assert.equal(b.briefs[B].prs.length, 1);
  });

  it("flags a prior_state that differs from the brief's state", () => {
    const state = replay(entriesOf([...toSelected(), released("running")]));
    assert.deepEqual(rules(state.errors), ["prior_state"]);
    assert.equal(state.briefs[B].awaiting.priorState, "running");
    assert.equal(state.briefs[B].awaiting.resumeState, "selected");
  });

  it("flags resumed before a replacement's prompt_approved", () => {
    const state = replay(entriesOf([...toSelected(), released("selected"), ev("resumed", STEWARD, { state: "selected" })]));
    assert.deepEqual(rules(state.errors), ["resumed"]);
    assert.equal(state.briefs[B].state, "selected");
  });

  it("flags resumed outside awaiting_reviewer", () => {
    const state = replay(entriesOf([...toSelected(), ev("resumed", STEWARD, { state: "selected" })]));
    assert.deepEqual(rules(state.errors), ["transition"]);
  });

  it("flags a release with no committed reviewer", () => {
    const state = replay(entriesOf([...toSelected(), released("selected"), released("awaiting_reviewer")]));
    assert.deepEqual(rules(state.errors), ["transition"]);
    assert.equal(state.briefs[B].state, "awaiting_reviewer");
  });

  it("a replacement released before resume clears the replacement approval", () => {
    const state = replay(entriesOf([...toSelected(), released("selected"), committed(REPLACEMENT, { replaces: "@palizad" }), approved(REPLACEMENT), released("awaiting_reviewer", { reviewer: "@test-replacement" })]));
    assert.deepEqual(state.errors, []);
    assert.equal(state.briefs[B].awaiting.replacementApprovedAt, null);
    assert.equal(state.briefs[B].currentReviewer, null);
  });

  it("reviews by a released reviewer stop counting", () => {
    const steps = [...toSelected(), runStarted(), runFinished(1), prOpened(), review(REVIEWER, "approve"), released("pr_opened"), committed(REPLACEMENT, { replaces: "@palizad" }), approved(REPLACEMENT), ev("resumed", STEWARD, { state: "pr_opened" }), review(REPLACEMENT, "approve")];
    const state = replay(entriesOf(steps));
    assert.deepEqual(state.errors, []);
    const b = state.briefs[B];
    assert.equal(b.reviews.length, 2);
    assert.deepEqual(countingReviews(b).map((r) => r.handle), ["@test-replacement"]);
  });

  it("marks reviewers as maintainers when MAINTAINERS is given", () => {
    const maintainers = readMaintainers(join(fixtures, "MAINTAINERS"));
    const state = replay(entriesOf([...toSelected(), released("selected"), committed(REPLACEMENT)]), { maintainers });
    assert.deepEqual(state.briefs[B].reviewers.map((r) => r.isMaintainer), [true, false]);
    const without = replay(entriesOf(toSelected()));
    assert.equal(without.briefs[B].reviewers[0].isMaintainer, null);
    const asSet = replay(entriesOf(toSelected()), { maintainers: new Set(["@PALIZAD"]) });
    assert.equal(asSet.briefs[B].reviewers[0].isMaintainer, true);
  });
});

describe("replay: cycles, reservations, carries and own compute", () => {
  it("records the cycle, capacity and phase from the latest cycle_opened", () => {
    const state = replay(entriesOf([open(), { event: "capacity_declared", actor: REVIEWER, reviewer: "@palizad", capacity: 2 }, { event: "capacity_declared", actor: REVIEWER, reviewer: "@palizad", capacity: 3 }]));
    assert.equal(state.phase, 0);
    assert.deepEqual(state.capacity, { "@palizad": 3 });
    assert.equal(state.cycle.id, "2026-12");
    assert.equal(state.cycle.openedAt, "2026-12-01T00:00:00Z");
    assert.equal(state.cycle.poolGross, 20000);
    assert.equal(state.cycle.carriedIn, 0);
    assert.equal(state.cycle.net, 20000);
    assert.equal(state.cycle.closed, false);
    const next = replay(entriesOf([open(), { event: "capacity_declared", actor: REVIEWER, reviewer: "@palizad", capacity: 2 }, close(), { ...open({ phase: 1 }), at: "2027-01-01T00:00:00Z" }]));
    assert.equal(next.phase, 1);
    assert.deepEqual(next.capacity, {});
    assert.equal(next.cycles.length, 2);
    assert.equal(next.cycles[0].closed, true);
    assert.equal(next.cycle.id, "2027-01");
  });

  it("flags a cycle_opened while a cycle is open, a cycle_closed with none open, and a missing phase", () => {
    assert.deepEqual(rules(replay(entriesOf([close()], "2026-11-30T00:00:00Z")).errors), ["cycle"]);
    const noPhase = replay(entriesOf([{ ...open(), phase: undefined }]));
    assert.equal(noPhase.phase, null);
    assert.deepEqual(rules(noPhase.errors), ["cycle"]);
  });

  it("features follow cumulative allows and revokes", () => {
    const amend = (allows, revokes) => ({ event: "policy_amended", actor: STEWARD, allows, revokes, reason: "Counsel." });
    const state = replay(entriesOf([open(), amend(["own_compute", "funders"]), amend(undefined, ["funders"]), amend(["value_records"], [])]));
    assert.deepEqual([...state.features].sort(), ["own_compute", "value_records"]);
    const bad = replay(entriesOf([open(), amend(["tokens"])]));
    assert.deepEqual(rules(bad.errors), ["record"]);
    assert.equal(bad.features.size, 0);
  });

  it("repos follow opt-in and opt-out", () => {
    const state = replay(entriesOf([open(), { event: "repo_opted_in", actor: STEWARD, repo: "outside/one", consent_ref: "https://example.invalid/c", signer: "@x" }, { event: "repo_opted_in", actor: STEWARD, repo: "outside/two" }, { event: "repo_opted_out", actor: STEWARD, repo: "outside/one" }]));
    assert.deepEqual(state.repos, { "outside/one": "out", "outside/two": "in" });
  });

  it("phase_changed records are listed", () => {
    const state = replay(entriesOf([open(), { event: "phase_changed", actor: STEWARD, owners: ["@a", "@b"] }]));
    assert.equal(state.phaseChanges.length, 1);
  });

  it("maintenance_allocated reduces the unreserved balance", () => {
    const state = replay(entriesOf([open(), { event: "maintenance_allocated", actor: STEWARD, amount_usd: 50 }, proposed(), committed(), approved(), selected()]));
    assert.equal(state.cycle.maintenance, 5000);
    assert.equal(cycleUnreservedCents(state.cycle), 20000 - 5000 - 4000);
    assert.deepEqual(state.cycle.reservations, { [B]: 4000 });
    assert.equal(state.cycle.selections[0].balanceBeforeCents, 15000);
    assert.equal(state.cycle.firstSelectedRecordId, state.events.selected[0].recordId);
  });

  it("reservation_added changes no state and adds to the reservation", () => {
    const state = replay(entriesOf([...toSelected(), runStarted(), runFinished(10), ev("reservation_added", STEWARD, { amount_usd: 5, reason: "Takeover." })]));
    assert.deepEqual(state.errors, []);
    const b = state.briefs[B];
    assert.equal(b.state, "run_finished");
    assert.equal(b.reservedCents, 4500);
    assert.equal(state.cycle.reservations[B], 4500);
    assert.equal(state.cycle.firstClaims, 0);
    assert.deepEqual(unspentReservation(b), { e4: 350000, cents: 3500 });
  });

  it("reservation_added with first_claim counts as a first claim of the cycle", () => {
    const state = replay(entriesOf([...toSelected(), ev("reservation_added", STEWARD, { amount_usd: 5, first_claim: true })]));
    assert.equal(state.cycle.firstClaims, 500);
    assert.equal(state.cycle.firstClaimRecords[0].event, "reservation_added");
  });

  it("carries a brief across cycles: unspent reservation, carries count, state kept, open briefs at close", () => {
    const steps = [
      ...toSelected(),
      runStarted(),
      runFinished(12.3456),
      { ...close(), at: "2026-12-31T23:00:00Z" },
      { ...open({ pool_gross_usd: 200, carried_in_usd: 27.65, amount_usd: 172.35 }), at: "2027-01-01T00:00:00Z" },
      { ...ev("reservation_carried", STEWARD, { amount_usd: 27.65, from_cycle: "2026-12", carries: 1 }), at: "2027-01-01T00:01:00Z" },
    ];
    const state = replay(entriesOf(steps));
    assert.deepEqual(state.errors, []);
    assert.deepEqual(state.cycles[0].openAtClose, [B]);
    const b = state.briefs[B];
    assert.equal(b.state, "run_finished");
    assert.equal(b.carries, 1);
    const carry = b.carryRecords[0];
    assert.equal(carry.expectedE4, 400000 - 123456);
    assert.equal(carry.expectedCents, 2765);
    assert.equal(carry.cents, 2765);
    assert.equal(carry.fromCycle, "2026-12");
    assert.equal(carry.carriesField, 1);
    assert.equal(carry.cycle, "2027-01");
    assert.equal(state.cycle.firstClaims, 2765);
    assert.equal(state.cycle.reservations[B], 2765);
    assert.equal(state.cycle.carriedIn, 2765);
    assert.equal(state.cycle.net, 17235);
    // After the carry, only costs since the carry reduce the unspent reservation.
    assert.deepEqual(unspentReservation(b), { e4: 276500, cents: 2765 });
    const after = replay(entriesOf([...steps, runStarted(), runFinished(7.65)]));
    assert.deepEqual(unspentReservation(after.briefs[B]), { e4: 200000, cents: 2000 });
    // The whole budget still counts every cost.
    assert.equal(remainingBudgetUsd(after.briefs[B]), 20.0044);
  });

  it("an unspent reservation never goes below zero", () => {
    const state = replay(entriesOf([...toSelected(), runStarted(), runFinished(45)]));
    assert.deepEqual(unspentReservation(state.briefs[B]), { e4: 0, cents: 0 });
    assert.equal(remainingBudgetUsd(state.briefs[B]), -5);
  });

  it("abandoned releases the unspent reservation to its cycle", () => {
    const state = replay(entriesOf([...toSelected(), runStarted(), runFinished(10), ev("abandoned", STEWARD, { amount_usd: 30 })]));
    assert.equal(state.briefs[B].releasedCents, 3000);
    assert.equal(state.cycle.reservations[B], 1000);
    assert.deepEqual(openBriefs(state), []);
  });

  it("own compute: $0 reservation, member costs kept apart and not deducted from the reservation", () => {
    const MEMBER = { kind: "person", handle: "@test-member", role: "member" };
    const steps = [
      open(),
      { event: "policy_amended", actor: STEWARD, allows: ["own_compute"] },
      proposed(),
      committed(),
      approved(),
      selected({ amount_usd: 0, own_compute: true }),
      ev("run_started", MEMBER, { prompt_sha256: SHA, model: "claude-opus-5-5", own_compute: true }),
      ev("run_finished", MEMBER, { cost_usd: 6.5, own_compute: true }),
      ev("reservation_added", STEWARD, { amount_usd: 33.5, reason: "Runner takes over." }),
      runStarted(),
      runFinished(2.25),
    ];
    const state = replay(entriesOf(steps));
    assert.deepEqual(state.errors, []);
    const b = state.briefs[B];
    assert.equal(b.ownCompute, true);
    assert.equal(b.reservedCents, 3350);
    assert.deepEqual(briefCostBreakdown(b), { totalE4: 87500, stewardE4: 22500, ownComputeE4: 65000, totalCents: 875, stewardCents: 225, ownComputeCents: 650 });
    assert.equal(briefCostCents(b), 875);
    assert.equal(remainingBudgetUsd(b), 31.25);
    assert.deepEqual(unspentReservation(b), { e4: 312500, cents: 3125 });
    assert.deepEqual(b.runsStarted.map((r) => [r.ownCompute, r.actorKind]), [[true, "person"], [false, "agent"]]);
    assert.equal(state.cycle.ownComputeMaxCents, 4000);
    assert.equal(state.cycle.selections[0].ownComputeTotalCents, 4000);
    assert.equal(state.cycle.selections[0].balanceBeforeCents, 20000);
    assert.equal(state.features.has("own_compute"), true);
  });

  it("costs round up to cents and sum without float error", () => {
    const state = replay(entriesOf([...toSelected(), runStarted(), runFinished(0.1), runStarted(), runFinished(0.2), runStarted(), runFinished(0.0001)]));
    assert.equal(briefCostBreakdown(state.briefs[B]).totalE4, 3001);
    assert.equal(briefCostCents(state.briefs[B]), 31);
    assert.equal(remainingBudgetUsd(state.briefs[B]), 39.6999);
  });

  it("remainingBudgetUsd is 0 with no approved budget", () => {
    const state = replay(entriesOf([open(), proposed()]));
    assert.equal(remainingBudgetUsd(state.briefs[B]), 0);
  });

  it("replay is pure: the same entries give the same state and are not changed", () => {
    const entries = entriesOf([...toSelected(), runStarted(), runFinished(1)]);
    const before = JSON.stringify(entries);
    const a = replay(entries);
    const b = replay(entries);
    assert.equal(JSON.stringify(entries), before);
    assert.deepEqual(JSON.stringify({ ...a, features: [...a.features] }), JSON.stringify({ ...b, features: [...b.features] }));
    assert.notEqual(a.briefs[B], b.briefs[B]);
  });

  it("replay skips lines that are not JSON", () => {
    const entries = entriesOf([open(), proposed()]);
    const state = replay([entries[0], { text: "{x", record: null, hash: hashLine("{x"), file: "2026-12.jsonl", lineNo: 2 }]);
    assert.deepEqual(state.briefs, {});
  });
});

describe("maintainers", () => {
  it("parses the fixture: handles, names, notes, comments and blank lines", () => {
    const m = readMaintainers(join(fixtures, "MAINTAINERS"));
    assert.deepEqual(m.errors, []);
    assert.deepEqual(m.entries.map((e) => [e.handle, e.name, e.notes, e.lineNo]), [
      ["@palizadeh", "Parham", "steward for Phase 0", 2],
      ["@palizad", "Pierce", "reviewer", 3],
    ]);
    assert.ok(isMaintainer(m, "@PALIZAD"));
    assert.ok(!isMaintainer(m, "@test-proposer"));
    assert.ok(isMaintainer(["@a"], "@A"));
    assert.ok(!isMaintainer(null, "@a"));
  });
  it("reports a line without an @handle and a duplicate", () => {
    const m = parseMaintainers("palizad  Pierce\n@a  A\n@A  A again\r\n");
    assert.deepEqual(m.errors.map((e) => e.lineNo), [1, 3]);
    assert.deepEqual([...m.handles], ["@a"]);
  });
  it("a missing file gives no handles and one error", () => {
    const m = readMaintainers(join(tmpdir(), "na-no-maintainers-xyz"));
    assert.equal(m.handles.size, 0);
    assert.equal(m.errors.length, 1);
  });
});
