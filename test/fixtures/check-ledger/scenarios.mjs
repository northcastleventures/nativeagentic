// Fixture ledgers for test/check-ledger.test.mjs. A scenario is a list of record
// partials; materialize() builds them with the core library (real ids and
// hashes) into a temporary repository layout: ledger/, briefs/, MAINTAINERS.
// Static files next to this module (MAINTAINERS, briefs/) are copied in; a
// brief named in the records without a file gets a default one that targets the
// controlled repository.
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildRecords, formatAt } from "../../../lib/ledger.mjs";

export const FIXTURE_DIR = fileURLToPath(new URL("./", import.meta.url));
export const REPO = "northcastleventures/nativeagentic";
export const OUTSIDE_REPO = "test-org/outside-tool";

export const SHA = "a".repeat(64);
export const SHA2 = "b".repeat(64);
export const STEWARD = { kind: "person", handle: "@palizadeh", role: "steward" };
export const REVIEWER = { kind: "person", handle: "@palizad", role: "reviewer" };
export const MAINT2 = { kind: "person", handle: "@test-maint-2", role: "reviewer" };
export const OUTSIDER = { kind: "person", handle: "@test-outsider", role: "reviewer" };
export const OUTSIDE_MAINT = { kind: "person", handle: "@test-outside-maint", role: "reviewer" };
export const PROPOSER = { kind: "person", handle: "@test-proposer", role: "proposer" };
export const MEMBER = { kind: "person", handle: "@test-member", role: "member" };
export const RELEASER = { kind: "person", handle: "@palizad", role: "releaser" };
export const RUNNER = { kind: "agent", handle: "commons-runner", role: "runner", on_behalf_of: "@palizadeh" };

export const B1 = "2026-12-001";
export const B2 = "2026-12-002";
export const B3 = "2026-12-003";

// ---------------------------------------------------------------------------
// Record builders

export const open = (at = "2026-12-01T00:00:00Z", extra = {}) => ({
  at,
  event: "cycle_opened",
  actor: STEWARD,
  phase: 0,
  pool_gross_usd: 200,
  carried_in_usd: 0,
  amount_usd: 200,
  reason: "Test cycle.",
  ...extra,
});
export const close = (extra = {}) => ({ event: "cycle_closed", actor: STEWARD, ...extra });
export const capacity = (actor = REVIEWER, n = 3) => ({ event: "capacity_declared", actor, reviewer: actor.handle, capacity: n });
export const policy = (allows, extra = {}) => ({ event: "policy_amended", actor: STEWARD, allows, reason: "Test policy.", ...extra });
export const ev = (brief, event, actor, extra = {}) => ({ brief, event, actor, ...extra });
export const proposed = (b = B1, actor = PROPOSER) => ev(b, "proposed", actor);
export const committed = (b = B1, actor = REVIEWER, extra = {}) => ev(b, "reviewer_committed", actor, extra);
export const approved = (b = B1, actor = REVIEWER, sha = SHA, extra = {}) => ev(b, "prompt_approved", actor, { prompt_sha256: sha, max_usd: 40, max_runs: 3, ...extra });
export const selected = (b = B1, extra = {}) => ev(b, "selected", STEWARD, { amount_usd: 40, reason: "Test selection.", ...extra });
export const runStarted = (b = B1, extra = {}) => ev(b, "run_started", RUNNER, { prompt_sha256: SHA, model: "claude-opus-5-5", own_compute: false, ...extra });
export const runFinished = (b = B1, cost = 3.1234, extra = {}) => ev(b, "run_finished", RUNNER, { cost_usd: cost, own_compute: false, ...extra });
export const prOpened = (b = B1, n = 1) => ev(b, "pr_opened", RUNNER, { pr: `https://example.invalid/pull/${n}` });
export const review = (b = B1, actor = REVIEWER, verdict = "approve") => ev(b, "review", actor, { verdict });
export const merged = (b = B1, extra = {}) => ev(b, "merged", STEWARD, { amount_usd: 36.87, ...extra });
export const released = (b, prior, extra = {}) => ev(b, "reviewer_released", STEWARD, { prior_state: prior, reason: "Lapsed.", ...extra });
export const resumed = (b, state) => ev(b, "resumed", STEWARD, { state, reason: "Replacement approved." });

/** A brief from proposed to selected (no cycle records). */
export const toSelected = (b = B1, reviewer = REVIEWER, extra = {}) => [proposed(b), committed(b, reviewer), approved(b, reviewer), selected(b, extra)];

/** A brief from selected to merged with one approving review. */
export const runToMerged = (b = B1, reviewer = REVIEWER, n = 1) => [runStarted(b), runFinished(b), prOpened(b, n), review(b, reviewer), merged(b)];

/** The clean Phase 0 path for one brief. */
export const happy = () => [open(), capacity(), ...toSelected(), ...runToMerged()];

/**
 * A December 2026 Phase 0 cycle in which 20 distinct proposers each have a
 * merged brief, then a valid phase_changed, cycle_closed, and a January 2027
 * cycle in phase 1.
 */
export function phase1Ledger({ persons = 20, phaseChanged = {} } = {}) {
  const records = [open("2026-12-01T00:00:00Z", { pool_gross_usd: 1000, amount_usd: 1000 }), capacity()];
  for (let i = 1; i <= persons; i += 1) {
    const b = `2026-12-${String(100 + i)}`;
    const proposer = { kind: "person", handle: `@test-person-${String(i).padStart(2, "0")}`, role: "proposer" };
    records.push(proposed(b, proposer), committed(b), approved(b), selected(b), ...runToMerged(b, REVIEWER, i));
  }
  records.push({
    event: "phase_changed",
    actor: STEWARD,
    succession_plan_ref: "https://example.invalid/succession-plan",
    owners: ["@palizadeh", "@palizad"],
    reason: "Twenty persons took part in the last six cycles.",
    ...phaseChanged,
  });
  records.push(close());
  records.push(open("2027-01-01T00:00:00Z", { phase: 1 }));
  return records;
}

// ---------------------------------------------------------------------------
// Materializing

export function briefText({ id, repo = REPO, funder = null, proposer = "@test-proposer", reviewer = "@palizad" }) {
  return [
    "---",
    `id: ${id}`,
    "title: A test brief",
    `repo: ${repo}`,
    "kind: maintenance",
    `proposer: "${proposer}"`,
    `reviewer: "${reviewer}"`,
    `funder: ${funder === null ? "null" : JSON.stringify(funder)}`,
    "budget:",
    "  max_usd: 40",
    "  max_runs: 3",
    "licence: Apache-2.0",
    "done_when: >",
    "  The test passes.",
    "---",
    "",
    "## Scope",
    "",
    "In: one test.",
    "",
    "## Prompt",
    "",
    "Write one test.",
    "",
  ].join("\n");
}

/** Gives records without `at` one minute after the previous record. */
export function timed(partials, start = "2026-12-01T00:00:00Z") {
  let t = Date.parse(start);
  return partials.map((p) => {
    if (p.at) {
      t = Date.parse(p.at);
      return p;
    }
    t += 60_000;
    return { ...p, at: formatAt(t) };
  });
}

/** Builds the ledger files' text: { [fileName]: text }. */
export function ledgerFiles(partials) {
  const files = {};
  for (const item of buildRecords([], timed(partials))) files[item.file] = (files[item.file] ?? "") + `${item.line}\n`;
  return files;
}

/** Writes ledger files into `ledgerDir`. */
export function writeLedger(ledgerDir, partials) {
  mkdirSync(ledgerDir, { recursive: true });
  for (const [name, text] of Object.entries(ledgerFiles(partials))) writeFileSync(join(ledgerDir, name), text);
}

/**
 * Creates a temporary root with ledger/, briefs/ and MAINTAINERS.
 * Options: briefs ({id: text|null}; null means no file), maintainers (text).
 * Returns { root, ledger, briefs, maintainers }.
 */
export function materialize(partials, { briefs = {}, maintainers, root } = {}) {
  root ??= mkdtempSync(join(tmpdir(), "na-check-ledger-"));
  const ledger = join(root, "ledger");
  const briefsDir = join(root, "briefs");
  mkdirSync(briefsDir, { recursive: true });
  cpSync(join(FIXTURE_DIR, "briefs"), briefsDir, { recursive: true });
  const mPath = join(root, "MAINTAINERS");
  if (maintainers === undefined) cpSync(join(FIXTURE_DIR, "MAINTAINERS"), mPath);
  else if (maintainers !== null) writeFileSync(mPath, maintainers);
  const ids = new Set(partials.map((p) => p.brief).filter((b) => typeof b === "string"));
  for (const id of ids) {
    const path = join(briefsDir, `${id}.md`);
    if (id in briefs) continue;
    if (!existsSync(path)) writeFileSync(path, briefText({ id }));
  }
  for (const [id, text] of Object.entries(briefs)) {
    const path = join(briefsDir, `${id}.md`);
    if (text === null) rmSync(path, { force: true });
    else writeFileSync(path, text);
  }
  writeLedger(ledger, partials);
  return { root, ledger, briefs: briefsDir, maintainers: mPath };
}
