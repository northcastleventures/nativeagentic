// Ledger core: read cycle files, verify the hash chain, build and append records,
// and replay the records into the state the checks and the runner read.
//
// Format decisions implemented here (the ledger spec is silent or loose on them):
// - One cycle file per cycle, `ledger/YYYY-MM.jsonl`, UTF-8, LF line endings, one
//   JSON object per line, and the file ends with a newline. Blank lines are errors.
// - Line hash = SHA-256 hex of the line's UTF-8 bytes, without the trailing "\n".
//   Hashes are always of the bytes on disk; existing lines are never re-serialized.
// - `prev_hash` = hash of the previous line in the same file; for a file's first
//   line, the hash of the last line of the previous file (lexical order); for the
//   first line ever, GENESIS (64 zeros).
// - New lines are `JSON.stringify` output with no spaces and keys in the order
//   id, at, prev_hash, brief, event, actor, then the record's other keys in their
//   own order.
// - Record id `<YYYY-MM>-<NNNN>`: the file's cycle and the 1-based line number in
//   that file, four digits. Ids are unique across files.
// - `at` is UTC ISO 8601 with `Z` and second precision, and never decreases.
// - File placement: a `cycle_opened` goes in the file named by its own `at` month
//   (a new file unless that file is already the last one and holds no earlier
//   `cycle_opened`); every other record goes in the last file. So a cycle's records
//   stay in the file its `cycle_opened` started, also after `cycle_closed`, until
//   the next `cycle_opened`. With no file yet, the first record's `at` month names
//   the first file.
// - Money is USD numbers: amounts at most 2 decimals, `cost_usd` at most 4. Sums
//   and comparisons use integers: cents for amounts, ten-thousandths ("E4") for
//   costs.
// - `actor.handle` is `@github-handle` for persons and `commons-runner` for the
//   runner.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export const GENESIS = "0".repeat(64);
export const RUNNER_HANDLE = "commons-runner";
export const CYCLE_FILE = /^(\d{4})-(\d{2})\.jsonl$/;
export const RECORD_ID = /^(\d{4}-\d{2})-(\d{4})$/;
export const AT_FORMAT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
export const HASH_FORMAT = /^[0-9a-f]{64}$/;

// Ledger spec section 3.
export const EVENTS = {
  brief: [
    "proposed",
    "reviewer_committed",
    "prompt_approved",
    "prompt_reopened",
    "rejected",
    "selected",
    "run_started",
    "run_finished",
    "pr_opened",
    "review",
    "returned",
    "merged",
    "abandoned",
    "reviewer_released",
    "resumed",
    "reservation_added",
    "reservation_carried",
  ],
  cycle: [
    "cycle_opened",
    "capacity_declared",
    "maintenance_allocated",
    "votes_tallied",
    "credits_voided",
    "cost_reconciled",
    "phase_changed",
    "funding_notice",
    "succession_invoked",
    "policy_amended",
    "repo_opted_in",
    "repo_opted_out",
    "cycle_closed",
  ],
  afterMerge: ["value_recorded", "release_published"],
  money: ["reimbursement_claimed", "reimbursement_paid", "payout", "refund", "payment"],
  any: ["correction"],
};
export const ALL_EVENTS = Object.freeze(Object.values(EVENTS).flat());
export const FEATURES = ["own_compute", "funders", "reimbursement", "payouts", "refunds", "value_records", "agent_spending"];
export const ACTOR_KINDS = ["person", "agent"];
export const ACTOR_ROLES = ["proposer", "reviewer", "maintainer", "member", "steward", "runner", "releaser"];

// Brief spec section 4.
export const BRIEF_STATES = [
  "proposed",
  "reviewer_committed",
  "eligible",
  "selected",
  "running",
  "run_finished",
  "pr_opened",
  "returned",
  "awaiting_reviewer",
  "merged",
  "rejected",
  "abandoned",
];
export const PRE_SELECTION_STATES = ["proposed", "reviewer_committed", "eligible"];
/** `selected` through `returned`: the states a reviewer release moves to awaiting_reviewer. */
export const SELECTED_STATES = ["selected", "running", "run_finished", "pr_opened", "returned"];
/** States that hold a reservation and must carry or be abandoned at cycle_closed. */
export const OPEN_STATES = [...SELECTED_STATES, "awaiting_reviewer"];
export const TERMINAL_STATES = ["merged", "rejected", "abandoned"];

const same = (states) => Object.fromEntries(states.map((s) => [s, s]));
const to = (states, target) => Object.fromEntries(states.map((s) => [s, target]));

/**
 * Lifecycle table: event -> { fromState: toState }. `null` is "no record yet".
 * `resumed` goes to the state its record names (marked "*").
 */
export const TRANSITIONS = Object.freeze({
  proposed: { null: "proposed" },
  reviewer_committed: { proposed: "reviewer_committed", awaiting_reviewer: "awaiting_reviewer" },
  prompt_approved: { reviewer_committed: "eligible", awaiting_reviewer: "awaiting_reviewer" },
  prompt_reopened: { eligible: "reviewer_committed" },
  rejected: to(PRE_SELECTION_STATES, "rejected"),
  selected: { eligible: "selected" },
  run_started: to(["selected", "run_finished", "returned"], "running"),
  run_finished: { running: "run_finished", awaiting_reviewer: "awaiting_reviewer" },
  pr_opened: { run_finished: "pr_opened" },
  review: same(["pr_opened", "awaiting_reviewer"]),
  returned: { pr_opened: "returned" },
  merged: { pr_opened: "merged" },
  abandoned: to(OPEN_STATES, "abandoned"),
  reviewer_released: {
    reviewer_committed: "proposed",
    eligible: "proposed",
    ...to(SELECTED_STATES, "awaiting_reviewer"),
    awaiting_reviewer: "awaiting_reviewer",
  },
  resumed: { awaiting_reviewer: "*" },
  reservation_added: same(OPEN_STATES),
  reservation_carried: same(OPEN_STATES),
});

// ---------------------------------------------------------------------------
// Small pure helpers

/** SHA-256 hex of a line's UTF-8 bytes (no trailing newline). */
export function hashLine(line) {
  return createHash("sha256").update(line, "utf8").digest("hex");
}

/** "2026-12.jsonl" -> "2026-12"; null when the name is not a cycle file. */
export function cycleOfFile(name) {
  return CYCLE_FILE.test(name) ? name.slice(0, 7) : null;
}

/** "2026-12" -> "2026-12.jsonl". */
export function fileOfCycle(cycle) {
  return `${cycle}.jsonl`;
}

/** Second-precision UTC ISO string with Z. */
export function formatAt(date) {
  return new Date(date).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** True when `at` has the exact format and names a real instant. */
export function isValidAt(at) {
  if (typeof at !== "string" || !AT_FORMAT.test(at)) return false;
  const ms = Date.parse(at);
  return Number.isFinite(ms) && formatAt(ms) === at;
}

/** "2026-12-01T15:02:00Z" -> "2026-12". */
export function monthOf(at) {
  return typeof at === "string" ? at.slice(0, 7) : null;
}

export function formatRecordId(cycle, seq) {
  return `${cycle}-${String(seq).padStart(4, "0")}`;
}

/** "2026-12-0007" -> { cycle: "2026-12", seq: 7 }; null when malformed. */
export function parseRecordId(id) {
  const m = typeof id === "string" ? RECORD_ID.exec(id) : null;
  return m ? { cycle: m[1], seq: Number(m[2]) } : null;
}

/** True when `value` is a finite number with at most `places` decimals. */
export function hasAtMostDecimals(value, places) {
  if (typeof value !== "number" || !Number.isFinite(value)) return false;
  const scaled = value * 10 ** places;
  return Math.abs(scaled - Math.round(scaled)) < 1e-6;
}

/** USD number -> integer units at `10^places` (null when not a finite number). */
export function usdToUnits(value, places) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.round(value * 10 ** places);
}
export const usdToCents = (value) => usdToUnits(value, 2);
export const usdToE4 = (value) => usdToUnits(value, 4);
export const centsToUsd = (cents) => cents / 100;
export const e4ToUsd = (e4) => e4 / 10000;

/** Handles compare without case (GitHub handles are case-insensitive). */
export function sameHandle(a, b) {
  return typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();
}

/** Orders a record's keys: id, at, prev_hash, brief, event, actor, then the rest. */
export function orderRecordKeys(record) {
  const head = ["id", "at", "prev_hash", "brief", "event", "actor"];
  const out = {};
  for (const key of head) if (key in record) out[key] = record[key];
  for (const [key, value] of Object.entries(record)) if (!head.includes(key)) out[key] = value;
  return out;
}

export function serializeRecord(record) {
  return JSON.stringify(orderRecordKeys(record));
}

// ---------------------------------------------------------------------------
// Reading

/**
 * Parses one cycle file's text. Never throws: bad lines are reported in `errors`
 * and kept as lines with `record: null`, so the chain can still be hashed.
 */
export function parseCycleFile(name, text) {
  const cycle = cycleOfFile(name);
  const lines = [];
  const errors = [];
  if (text === "") {
    errors.push({ file: name, lineNo: 0, rule: "format", message: "the cycle file is empty" });
    return { name, cycle, lines, errors };
  }
  const parts = text.split("\n");
  if (parts.at(-1) === "") parts.pop();
  else errors.push({ file: name, lineNo: parts.length, rule: "format", message: "the file does not end with a newline" });
  parts.forEach((textLine, index) => {
    const lineNo = index + 1;
    if (textLine.trim() === "") {
      errors.push({ file: name, lineNo, rule: "format", message: "blank line" });
      return;
    }
    if (textLine.endsWith("\r")) errors.push({ file: name, lineNo, rule: "format", message: "line ends with CR; use LF line endings" });
    let record = null;
    try {
      const parsed = JSON.parse(textLine);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) record = parsed;
      else errors.push({ file: name, lineNo, rule: "format", message: "line is not a JSON object" });
    } catch (error) {
      errors.push({ file: name, lineNo, rule: "format", message: `line is not JSON (${error.message})` });
    }
    lines.push({ text: textLine, record, hash: hashLine(textLine), file: name, lineNo });
  });
  return { name, cycle, lines, errors };
}

/** Reads every `YYYY-MM.jsonl` in `dir`, in lexical order. Parse only; no rule checks. */
export function readLedger(dir) {
  const files = [];
  const errors = [];
  if (dir && existsSync(dir)) {
    const names = readdirSync(dir).filter((n) => CYCLE_FILE.test(n)).sort();
    for (const name of names) {
      const parsed = parseCycleFile(name, readFileSync(join(dir, name), "utf8"));
      files.push({ name: parsed.name, cycle: parsed.cycle, lines: parsed.lines });
      errors.push(...parsed.errors);
    }
  }
  return { files, entries: files.flatMap((f) => f.lines), errors };
}

// ---------------------------------------------------------------------------
// Chain verification

const where = (entry) => ({ file: entry.file, lineNo: entry.lineNo });

/** Checks a record's always-required fields (ledger spec section 2). */
export function checkRequiredFields(record) {
  const problems = [];
  for (const key of ["id", "at", "prev_hash", "brief", "event", "actor"]) {
    if (!(key in record)) problems.push(`missing required field "${key}"`);
  }
  if ("brief" in record && record.brief !== null && typeof record.brief !== "string") problems.push(`"brief" must be a brief id or null`);
  if ("event" in record && typeof record.event !== "string") problems.push(`"event" must be a string`);
  if ("actor" in record) {
    const actor = record.actor;
    if (!actor || typeof actor !== "object" || Array.isArray(actor)) problems.push(`"actor" must be an object`);
    else {
      if (!ACTOR_KINDS.includes(actor.kind)) problems.push(`"actor.kind" must be "person" or "agent"`);
      if (typeof actor.handle !== "string" || actor.handle.trim() === "") problems.push(`"actor.handle" is missing`);
      if (!ACTOR_ROLES.includes(actor.role)) problems.push(`"actor.role" must be one of ${ACTOR_ROLES.join(", ")}`);
    }
  }
  return problems;
}

/**
 * Where a record must go, given the entries before it (see the header comment).
 * Returns { file, error } where error is a message when no file is allowed.
 */
export function targetFile(entries, record) {
  const last = entries.at(-1);
  if (record.event === "cycle_opened") {
    const month = monthOf(record.at);
    const file = fileOfCycle(month);
    if (!last) return { file, error: null };
    if (file < last.file) return { file, error: `cycle_opened at ${record.at} would open ${file}, before the last file ${last.file}` };
    if (file === last.file && entries.some((e) => e.file === file && e.record?.event === "cycle_opened")) {
      return { file, error: `${file} already holds a cycle_opened; a new cycle needs a new month's file` };
    }
    return { file, error: null };
  }
  if (!last) return { file: fileOfCycle(monthOf(record.at)), error: null };
  return { file: last.file, error: null };
}

/**
 * Verifies the chain over entries in ledger order: prev_hash, id format and
 * uniqueness, sequence within the file, `at` format and order, required fields
 * and file placement. Returns errors [{file, lineNo, rule, message}].
 */
export function verifyChain(entries) {
  const errors = [];
  const seen = new Map();
  let prevHash = GENESIS;
  let prevAt = null;
  let prevFile = null;
  const fileHasCycleOpened = new Set();
  entries.forEach((entry, index) => {
    const err = (rule, message) => errors.push({ ...where(entry), rule, message });
    const record = entry.record;
    const startsFile = entry.file !== prevFile;
    if (record) {
      for (const problem of checkRequiredFields(record)) err("record", problem);
      if (record.prev_hash !== prevHash) {
        err("prev_hash", `prev_hash does not match the previous line (expected ${prevHash}, found ${String(record.prev_hash)})`);
      }
      const parsedId = parseRecordId(record.id);
      if (!parsedId) err("id", `id ${JSON.stringify(record.id)} is not <YYYY-MM>-<NNNN>`);
      else {
        const fileCycle = cycleOfFile(entry.file);
        if (parsedId.cycle !== fileCycle || parsedId.seq !== entry.lineNo) {
          err("id", `id ${record.id} does not match its place (expected ${formatRecordId(fileCycle, entry.lineNo)})`);
        }
      }
      if (typeof record.id === "string") {
        if (seen.has(record.id)) {
          const first = seen.get(record.id);
          err("id", `duplicate id ${record.id} (first at ${first.file}:${first.lineNo})`);
        } else seen.set(record.id, where(entry));
      }
      if (!isValidAt(record.at)) err("at", `at ${JSON.stringify(record.at)} is not UTC ISO 8601 with second precision and Z`);
      else {
        if (prevAt && record.at < prevAt) err("at", `at ${record.at} is earlier than the previous record's ${prevAt}`);
        prevAt = record.at;
      }
      // File placement.
      const fileCycle = cycleOfFile(entry.file);
      if (record.event === "cycle_opened") {
        if (isValidAt(record.at) && monthOf(record.at) !== fileCycle) {
          err("file", `cycle_opened at ${record.at} belongs in ${fileOfCycle(monthOf(record.at))}, not ${entry.file}`);
        }
        if (fileHasCycleOpened.has(entry.file)) err("file", `${entry.file} already holds a cycle_opened; a new cycle needs a new file`);
        fileHasCycleOpened.add(entry.file);
      } else if (startsFile) {
        if (index > 0) err("file", `${entry.file} must start with cycle_opened; other records stay in ${prevFile}`);
        else if (isValidAt(record.at) && monthOf(record.at) !== fileCycle) {
          err("file", `the first record (at ${record.at}) belongs in ${fileOfCycle(monthOf(record.at))}, not ${entry.file}`);
        }
      }
    }
    prevHash = entry.hash;
    prevFile = entry.file;
  });
  return errors;
}

// ---------------------------------------------------------------------------
// Building and appending records

/**
 * Builds the next line for `partial` after `entries`: fills id, at (when
 * missing; from `now`), prev_hash and brief (null when missing), orders keys,
 * and picks the file. Throws when the record cannot be placed.
 */
export function nextRecord(entries, partial, { now } = {}) {
  if (!partial || typeof partial !== "object") throw new Error("nextRecord: record must be an object");
  if (typeof partial.event !== "string" || partial.event === "") throw new Error("nextRecord: record needs an event");
  if (!partial.actor || typeof partial.actor !== "object") throw new Error("nextRecord: record needs an actor");
  const at = partial.at ?? formatAt(now ?? Date.now());
  if (!isValidAt(at)) throw new Error(`nextRecord: at ${JSON.stringify(at)} is not UTC ISO 8601 with second precision and Z`);
  const last = entries.at(-1);
  const lastAt = [...entries].reverse().find((e) => e.record && isValidAt(e.record.at))?.record.at;
  if (lastAt && at < lastAt) throw new Error(`nextRecord: at ${at} is earlier than the last record's ${lastAt}`);
  const draft = { ...partial, at };
  const { file, error } = targetFile(entries, draft);
  if (error) throw new Error(`nextRecord: ${error}`);
  const seq = entries.filter((e) => e.file === file).length + 1;
  const record = orderRecordKeys({
    ...draft,
    id: formatRecordId(cycleOfFile(file), seq),
    prev_hash: last ? last.hash : GENESIS,
    brief: partial.brief ?? null,
  });
  const line = JSON.stringify(record);
  return { record, line, file, hash: hashLine(line), lineNo: seq };
}

/** Builds several records in order on top of `entries`, without writing. */
export function buildRecords(entries, partials, { now } = {}) {
  const work = [...entries];
  const out = [];
  for (const partial of partials) {
    const next = nextRecord(work, partial, { now });
    out.push(next);
    work.push({ text: next.line, record: next.record, hash: next.hash, file: next.file, lineNo: next.lineNo });
  }
  return out;
}

/**
 * Appends records to the ledger in `dir`. Refuses (throws) when the ledger on
 * disk does not parse cleanly or its chain does not verify, so a bad file is
 * never extended. Returns [{record, line, file, hash, lineNo}].
 */
export function appendRecords(dir, partials, { now } = {}) {
  const ledger = readLedger(dir);
  const problems = [...ledger.errors, ...verifyChain(ledger.entries)];
  if (problems.length) {
    const list = problems.map((p) => `${p.file}:${p.lineNo} ${p.message}`).join("; ");
    throw new Error(`appendRecords: the ledger does not verify, nothing written: ${list}`);
  }
  const built = buildRecords(ledger.entries, partials, { now });
  mkdirSync(dir, { recursive: true });
  for (const item of built) appendFileSync(join(dir, item.file), `${item.line}\n`, "utf8");
  return built;
}

// ---------------------------------------------------------------------------
// Replay

function toHandleSet(maintainers) {
  if (!maintainers) return null;
  const list = maintainers instanceof Set || Array.isArray(maintainers) ? [...maintainers] : maintainers.handles ? [...maintainers.handles] : [];
  return new Set(list.filter((h) => typeof h === "string").map((h) => h.toLowerCase()));
}

export function initialState() {
  return {
    phase: null,
    cycle: null,
    cycles: [],
    features: new Set(),
    repos: {},
    capacity: {},
    briefs: {},
    phaseChanges: [],
    events: {},
    unknown: [],
    errors: [],
  };
}

function newBrief(id) {
  return {
    id,
    state: null,
    proposer: null,
    proposedAt: null,
    reviewers: [],
    currentReviewer: null,
    firstApprovedSha: null,
    approvedSha: null,
    approvals: [],
    maxUsd: null,
    maxRuns: null,
    ownCompute: false,
    selectedBy: null,
    selectedAt: null,
    selectedCycle: null,
    reservedCents: 0,
    reservations: [],
    reservationCycle: null,
    carryEpoch: 0,
    costs: [],
    runs: 0,
    runInProgress: false,
    runsStarted: [],
    prs: [],
    lastPrOpenedAt: null,
    reviews: [],
    reimbursementClaims: [],
    awaiting: null,
    awaitingTotalMs: 0,
    carries: 0,
    carryRecords: [],
    releasedCents: null,
    endedAt: null,
    history: [],
  };
}

function ms(at) {
  const value = Date.parse(at);
  return Number.isFinite(value) ? value : null;
}

/** Steward-account cost since the brief's latest carry, in ten-thousandths. */
function stewardCostE4SinceCarry(brief) {
  return brief.costs
    .filter((c) => !c.ownCompute && c.epoch === brief.carryEpoch)
    .reduce((sum, c) => sum + (usdToE4(c.costUsd) ?? 0), 0);
}

/**
 * Unspent reservation: every reservation the brief holds (since its latest carry,
 * which replaced the earlier ones) less the cost of runs on the steward's
 * accounts since then; never below zero. { e4, cents } with cents rounded down.
 */
export function unspentReservation(brief) {
  const e4 = Math.max(0, brief.reservedCents * 100 - stewardCostE4SinceCarry(brief));
  return { e4, cents: Math.floor(e4 / 100) };
}

/** Costs in ten-thousandths and cents (cents rounded up). */
export function briefCostBreakdown(brief) {
  let stewardE4 = 0;
  let ownComputeE4 = 0;
  for (const c of brief.costs) {
    const e4 = usdToE4(c.costUsd) ?? 0;
    if (c.ownCompute) ownComputeE4 += e4;
    else stewardE4 += e4;
  }
  const totalE4 = stewardE4 + ownComputeE4;
  const cents = (e4) => Math.ceil(e4 / 100);
  return { totalE4, stewardE4, ownComputeE4, totalCents: cents(totalE4), stewardCents: cents(stewardE4), ownComputeCents: cents(ownComputeE4) };
}

/** Total recorded cost of a brief's runs (steward and own compute), integer cents rounded up. */
export function briefCostCents(brief) {
  return briefCostBreakdown(brief).totalCents;
}

/** The approved `max_usd` less every recorded cost; 0 when no budget is recorded. May be negative. */
export function remainingBudgetUsd(brief) {
  if (typeof brief.maxUsd !== "number") return 0;
  return ((usdToE4(brief.maxUsd) ?? 0) - briefCostBreakdown(brief).totalE4) / 10000;
}

/** Total milliseconds in awaiting_reviewer across every release, as of `nowAt`. */
export function awaitingMs(brief, nowAt) {
  const open = brief.awaiting && nowAt ? Math.max(0, (ms(nowAt) ?? 0) - (ms(brief.awaiting.since) ?? 0)) : 0;
  return brief.awaitingTotalMs + open;
}

/** Handles released from this brief (lower-cased). */
export function releasedHandles(brief) {
  return new Set(brief.reviewers.filter((r) => r.releasedAt).map((r) => r.handle.toLowerCase()));
}

/**
 * While a brief is awaiting_reviewer: the reviewer committed after its latest
 * release and not released since (the replacement), or null.
 */
export function currentReplacement(brief) {
  if (!brief?.awaiting || !brief.currentReviewer) return null;
  const reviewer = [...brief.reviewers].reverse().find((rv) => sameHandle(rv.handle, brief.currentReviewer) && !rv.releasedAt);
  if (!reviewer || !(reviewer.seq > (brief.awaiting.lastReleaseSeq ?? Infinity))) return null;
  return reviewer;
}

/**
 * Reviews that still count. A review by a handle never released from the brief
 * counts. For a handle that was released, a review counts only when it was
 * written during a commitment that has not been released since: a review
 * written before a release, or while the handle stood released, does not.
 * So a reviewer released before selection who commits again can still approve.
 */
export function countingReviews(brief) {
  const released = releasedHandles(brief);
  return brief.reviews.filter((review) => {
    const handle = String(review.handle).toLowerCase();
    if (!released.has(handle)) return true;
    const seq = review.seq ?? Infinity;
    const period = brief.reviewers
      .filter((rv) => String(rv.handle).toLowerCase() === handle && (rv.seq ?? -Infinity) < seq)
      .at(-1);
    return Boolean(period && !period.releasedAt);
  });
}

/** A cycle's net pool less its reservations and maintenance share, in cents. */
export function cycleUnreservedCents(cycle) {
  if (!cycle) return 0;
  const reserved = Object.values(cycle.reservations).reduce((a, b) => a + b, 0);
  return (cycle.net ?? 0) - reserved - cycle.maintenance;
}

/** Briefs in an open state (selected through returned, or awaiting_reviewer). */
export function openBriefs(state) {
  return Object.values(state.briefs).filter((b) => OPEN_STATES.includes(b.state));
}

function reserve(state, brief, cents, entry, extra = {}) {
  brief.reservations.push({ recordId: entry.record.id, event: entry.record.event, cents, cycle: state.cycle?.id ?? null, ...extra });
  if (state.cycle) {
    state.cycle.reservations[brief.id] = (state.cycle.reservations[brief.id] ?? 0) + cents;
    brief.reservationCycle = state.cycle.id;
  }
}

function releaseReservation(state, brief) {
  const { cents } = unspentReservation(brief);
  const cycle = state.cycles.find((c) => c.id === brief.reservationCycle);
  if (cycle && cycle.reservations[brief.id] !== undefined) {
    cycle.reservations[brief.id] = Math.max(0, cycle.reservations[brief.id] - cents);
  }
  return cents;
}

function endAwaiting(brief, at) {
  if (!brief.awaiting) return;
  brief.awaitingTotalMs += Math.max(0, (ms(at) ?? 0) - (ms(brief.awaiting.since) ?? 0));
  brief.awaiting = null;
}

/** Applies a cycle-level or after-merge/money record. */
function applyCycleEvent(state, entry, flag) {
  const r = entry.record;
  switch (r.event) {
    case "cycle_opened": {
      const cycle = {
        id: cycleOfFile(entry.file) ?? monthOf(r.at),
        recordId: r.id,
        openedAt: r.at,
        closed: false,
        closedAt: null,
        phase: r.phase ?? null,
        poolGross: usdToCents(r.pool_gross_usd),
        carriedIn: usdToCents(r.carried_in_usd),
        net: usdToCents(r.amount_usd),
        firstClaims: 0,
        firstClaimRecords: [],
        reservations: {},
        maintenance: 0,
        selections: [],
        ownComputeMaxCents: 0,
        firstSelectedRecordId: null,
        firstMaintenanceRecordId: null,
        openAtClose: null,
      };
      if (state.cycle && !state.cycle.closed) flag("cycle", `cycle_opened while cycle ${state.cycle.id} is not closed`);
      state.cycle = cycle;
      state.cycles.push(cycle);
      state.capacity = {};
      state.phase = r.phase === 0 || r.phase === 1 ? r.phase : null;
      if (state.phase === null) flag("cycle", `cycle_opened has no phase 0 or 1`);
      break;
    }
    case "cycle_closed":
      if (!state.cycle) flag("cycle", "cycle_closed with no open cycle");
      else {
        if (state.cycle.closed) flag("cycle", `cycle ${state.cycle.id} is already closed`);
        state.cycle.closed = true;
        state.cycle.closedAt = r.at;
        state.cycle.openAtClose = openBriefs(state).map((b) => b.id);
      }
      break;
    case "capacity_declared": {
      const handle = r.reviewer ?? r.actor?.handle;
      if (typeof handle !== "string") flag("record", "capacity_declared names no reviewer");
      else state.capacity[handle] = r.capacity;
      break;
    }
    case "maintenance_allocated":
      if (state.cycle) {
        state.cycle.maintenance += usdToCents(r.amount_usd) ?? 0;
        state.cycle.firstMaintenanceRecordId ??= r.id;
      }
      break;
    case "policy_amended":
      for (const f of Array.isArray(r.allows) ? r.allows : []) {
        if (FEATURES.includes(f)) state.features.add(f);
        else flag("record", `policy_amended allows unknown feature ${JSON.stringify(f)}`);
      }
      for (const f of Array.isArray(r.revokes) ? r.revokes : []) {
        if (FEATURES.includes(f)) state.features.delete(f);
        else flag("record", `policy_amended revokes unknown feature ${JSON.stringify(f)}`);
      }
      break;
    case "repo_opted_in":
    case "repo_opted_out":
      if (typeof r.repo !== "string") flag("record", `${r.event} names no repo`);
      else state.repos[r.repo] = r.event === "repo_opted_in" ? "in" : "out";
      break;
    case "phase_changed":
      state.phaseChanges.push({ recordId: r.id, at: r.at });
      break;
    case "reimbursement_claimed": {
      const brief = typeof r.brief === "string" ? state.briefs[r.brief] : null;
      const e4 = usdToE4(r.amount_usd);
      if (brief && e4 !== null) brief.reimbursementClaims.push({ recordId: r.id, at: r.at, e4 });
      break;
    }
    default:
      break;
  }
}

/** Applies a brief record. `flag(rule, message)` reports without stopping. */
function applyBriefEvent(state, entry, flag, maintainers) {
  const r = entry.record;
  const id = r.brief;
  if (typeof id !== "string") {
    flag("record", `${r.event} needs a brief id`);
    return;
  }
  let brief = state.briefs[id];
  if (!brief) {
    brief = newBrief(id);
    state.briefs[id] = brief;
    if (r.event !== "proposed") flag("transition", `brief ${id} has no proposed record before ${r.event}`);
  }
  const from = brief.state;
  const table = TRANSITIONS[r.event];
  const target = table[String(from)];
  brief.history.push({ event: r.event, at: r.at, recordId: r.id });
  if (target === undefined) {
    if (from !== null) flag("transition", `${r.event} is not allowed for brief ${id} in state ${from}`);
    // Still record facts that do not depend on the state, so checks can see them.
    if (r.event === "run_finished") brief.costs.push({ recordId: r.id, at: r.at, costUsd: r.cost_usd, ownCompute: r.own_compute === true, epoch: brief.carryEpoch });
    if (r.event === "run_started") {
      brief.runs += 1;
      brief.runsStarted.push(runInfo(r));
    }
    if (r.event === "pr_opened") {
      if (typeof r.pr === "string") brief.prs.push(r.pr);
      brief.lastPrOpenedAt = r.at;
    }
    if (r.event === "review") brief.reviews.push({ handle: r.actor?.handle, verdict: r.verdict, at: r.at, recordId: r.id, seq: brief.history.length });
    return;
  }
  const actorHandle = r.actor?.handle ?? null;
  let next = target;
  switch (r.event) {
    case "proposed":
      brief.proposer = actorHandle;
      brief.proposedAt = r.at;
      break;
    case "reviewer_committed": {
      const handle = r.reviewer ?? actorHandle;
      brief.reviewers.push({
        handle,
        committedAt: r.at,
        releasedAt: null,
        recordId: r.id,
        seq: brief.history.length,
        replaces: r.replaces ?? null,
        isMaintainer: maintainers ? maintainers.has(String(handle).toLowerCase()) : null,
      });
      brief.currentReviewer = handle;
      // A new replacement takes over the approval: an earlier replacement's
      // prompt_approved does not let the brief resume under this one.
      if (from === "awaiting_reviewer") brief.awaiting.replacementApprovedAt = null;
      break;
    }
    case "prompt_approved": {
      const sha = r.prompt_sha256 ?? null;
      const approval = { handle: actorHandle, sha, at: r.at, recordId: r.id, maxUsd: r.max_usd ?? null, maxRuns: r.max_runs ?? null, inAwaiting: false, replacement: false };
      brief.approvals.push(approval);
      if (from === "awaiting_reviewer") {
        // A replacement re-approves the original prompt under the original budget:
        // the max_usd/max_runs snapshot and the first approval never change here.
        // It counts as the replacement's approval only when its actor is the
        // replacement committed after the latest release (brief spec section 4).
        approval.inAwaiting = true;
        const replacementReviewer = currentReplacement(brief);
        approval.replacement = Boolean(replacementReviewer && sameHandle(actorHandle, replacementReviewer.handle));
        if (approval.replacement) {
          brief.approvedSha = sha;
          brief.awaiting.replacementApprovedAt = r.at;
        } else {
          flag("replacement-approval", `prompt_approved for brief ${id} while awaiting_reviewer is not by a replacement committed after the latest reviewer_released`);
        }
        break;
      }
      brief.approvedSha = sha;
      if (brief.firstApprovedSha === null) brief.firstApprovedSha = brief.approvedSha;
      if (typeof r.max_usd === "number") brief.maxUsd = r.max_usd;
      if (typeof r.max_runs === "number") brief.maxRuns = r.max_runs;
      break;
    }
    case "prompt_reopened":
      brief.approvedSha = null;
      brief.firstApprovedSha = null;
      brief.maxUsd = null;
      brief.maxRuns = null;
      break;
    case "rejected":
      brief.endedAt = r.at;
      break;
    case "selected": {
      brief.ownCompute = r.own_compute === true;
      brief.selectedBy = actorHandle;
      brief.selectedAt = r.at;
      brief.selectedCycle = state.cycle?.id ?? null;
      const cents = usdToCents(r.amount_usd) ?? 0;
      const maxCents = usdToCents(brief.maxUsd) ?? 0;
      const balanceBefore = cycleUnreservedCents(state.cycle);
      reserve(state, brief, cents, entry);
      brief.reservedCents = cents;
      if (state.cycle) {
        if (brief.ownCompute) state.cycle.ownComputeMaxCents += maxCents;
        if (!state.cycle.firstSelectedRecordId) state.cycle.firstSelectedRecordId = r.id;
        state.cycle.selections.push({
          brief: id,
          recordId: r.id,
          amountCents: cents,
          ownCompute: brief.ownCompute,
          maxCents,
          balanceBeforeCents: balanceBefore,
          ownComputeTotalCents: state.cycle.ownComputeMaxCents,
        });
      }
      break;
    }
    case "run_started":
      brief.runs += 1;
      brief.runInProgress = true;
      brief.runsStarted.push(runInfo(r));
      break;
    case "run_finished":
      if (!brief.runInProgress) flag("transition", `run_finished for brief ${id} with no run in progress`);
      brief.runInProgress = false;
      brief.costs.push({ recordId: r.id, at: r.at, costUsd: r.cost_usd, ownCompute: r.own_compute === true, epoch: brief.carryEpoch });
      if (from === "awaiting_reviewer") brief.awaiting.resumeState = "run_finished";
      break;
    case "pr_opened":
      if (typeof r.pr === "string") brief.prs.push(r.pr);
      brief.lastPrOpenedAt = r.at;
      break;
    case "review":
      brief.reviews.push({ handle: actorHandle, verdict: r.verdict, at: r.at, recordId: r.id, seq: brief.history.length });
      break;
    case "returned":
      break;
    case "merged":
    case "abandoned":
      if (from === "awaiting_reviewer") endAwaiting(brief, r.at);
      brief.releasedCents = releaseReservation(state, brief);
      brief.endedAt = r.at;
      break;
    case "reviewer_released": {
      const handle = r.reviewer ?? brief.currentReviewer;
      const reviewer = [...brief.reviewers].reverse().find((rv) => sameHandle(rv.handle, handle) && !rv.releasedAt);
      if (!reviewer) {
        flag("transition", `reviewer_released for brief ${id} with no committed reviewer to release`);
        next = from;
        break;
      }
      reviewer.releasedAt = r.at;
      reviewer.releaseRecordId = r.id;
      if (sameHandle(brief.currentReviewer, reviewer.handle)) brief.currentReviewer = null;
      if (from !== "awaiting_reviewer" && r.prior_state !== from) {
        flag("prior_state", `reviewer_released prior_state ${JSON.stringify(r.prior_state)} differs from the brief's state ${from}`);
      }
      if (PRE_SELECTION_STATES.includes(from)) {
        brief.approvedSha = null;
        brief.firstApprovedSha = null;
        brief.maxUsd = null;
        brief.maxRuns = null;
      } else if (from === "awaiting_reviewer") {
        brief.awaiting.replacementApprovedAt = null;
        brief.awaiting.lastReleaseSeq = brief.history.length;
      } else {
        brief.awaiting = {
          since: r.at,
          recordId: r.id,
          lastReleaseSeq: brief.history.length,
          priorState: r.prior_state ?? from,
          resumeState: from,
          totalMsSoFar: brief.awaitingTotalMs,
          replacementApprovedAt: null,
        };
      }
      break;
    }
    case "resumed": {
      const expected = brief.awaiting.resumeState;
      if (r.state !== expected) flag("resumed", `resumed state ${JSON.stringify(r.state)} is not the last state the brief reached (${expected})`);
      if (!brief.awaiting.replacementApprovedAt) flag("resumed", `resumed for brief ${id} before a replacement's prompt_approved`);
      next = SELECTED_STATES.includes(r.state) ? r.state : expected;
      endAwaiting(brief, r.at);
      break;
    }
    case "reservation_added": {
      const cents = usdToCents(r.amount_usd) ?? 0;
      const firstClaim = r.first_claim === true;
      reserve(state, brief, cents, entry, { firstClaim });
      brief.reservedCents += cents;
      if (firstClaim && state.cycle) {
        state.cycle.firstClaims += cents;
        state.cycle.firstClaimRecords.push({ recordId: r.id, brief: id, cents, event: r.event });
      }
      break;
    }
    case "reservation_carried": {
      const expected = unspentReservation(brief);
      const cents = usdToCents(r.amount_usd) ?? 0;
      brief.carries += 1;
      brief.carryRecords.push({
        recordId: r.id,
        at: r.at,
        cents,
        expectedCents: expected.cents,
        expectedE4: expected.e4,
        fromCycle: r.from_cycle ?? null,
        carriesField: r.carries ?? null,
        count: brief.carries,
        reason: r.reason ?? null,
        cycle: state.cycle?.id ?? null,
      });
      brief.carryEpoch += 1;
      brief.reservedCents = 0;
      reserve(state, brief, cents, entry, { firstClaim: true });
      brief.reservedCents = cents;
      if (state.cycle) {
        state.cycle.firstClaims += cents;
        state.cycle.firstClaimRecords.push({ recordId: r.id, brief: id, cents, event: r.event });
      }
      break;
    }
    default:
      break;
  }
  brief.state = next;
}

function runInfo(r) {
  return {
    recordId: r.id,
    at: r.at,
    promptSha: r.prompt_sha256 ?? null,
    ownCompute: r.own_compute === true,
    actorKind: r.actor?.kind ?? null,
    actorHandle: r.actor?.handle ?? null,
    onBehalfOf: r.actor?.on_behalf_of ?? null,
    model: r.model ?? null,
  };
}

/** Folds one entry into `state` (mutates and returns it). */
export function applyEntry(state, entry, { maintainers } = {}) {
  const r = entry.record;
  if (!r) return state;
  const flag = (rule, message) => state.errors.push({ file: entry.file, lineNo: entry.lineNo, recordId: r.id ?? null, rule, message });
  const ref = { recordId: r.id ?? null, at: r.at, brief: r.brief ?? null, file: entry.file, lineNo: entry.lineNo, record: r };
  (state.events[r.event] ??= []).push(ref);
  if (!ALL_EVENTS.includes(r.event)) {
    state.unknown.push(ref);
    flag("event", `unknown event ${JSON.stringify(r.event)}`);
    return state;
  }
  if (EVENTS.brief.includes(r.event)) applyBriefEvent(state, entry, flag, toHandleSet(maintainers));
  else applyCycleEvent(state, entry, flag);
  return state;
}

/**
 * Pure fold of the entries into State (see the build contract). Replay does not
 * judge the ledger's rules, but flags in `errors` what it cannot apply: unknown
 * events, transitions the lifecycle table does not allow (state unchanged), a
 * `prior_state` or `resumed` state that does not match, and similar.
 */
export function replay(entries, { maintainers } = {}) {
  const state = initialState();
  for (const entry of entries) applyEntry(state, entry, { maintainers });
  return state;
}
