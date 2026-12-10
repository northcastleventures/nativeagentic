// Cycle report figures (ledger spec, section 7; design/pages/cycle-report/copy.md).
//
// cycleReport(entries, cycle) is a pure function of the ledger entries that readLedger
// (lib/ledger.mjs) returns. It reads the cycle's own file (`ledger/<cycle>.jsonl`, which
// also holds the records made after cycle_closed and before the next cycle_opened) and,
// for reservations carried out, the next cycle file. Nothing is invented: a figure with
// no record behind it is null, and the page shows the empty text copy.md gives.
//
// Choices made here (the spec and copy.md are silent on them):
// - Brief counts are distinct briefs with that event in the cycle's file: `selected`,
//   `merged`, `returned` (at least once), `abandoned`; `carried` counts the briefs
//   with a `reservation_carried` in the next cycle file whose `from_cycle` is this cycle.
// - The briefs table lists, in order of first appearance in the file, every brief that
//   was selected, carried in, run, reviewed, returned, merged, abandoned or rejected there.
// - State at close, reviewer at close and pull request come from replaying every record
//   up to and including this cycle's `cycle_closed` (lib/ledger.mjs replay).
// - Money: amounts are integer cents; metered costs (up to four decimals, lib/ledger.mjs)
//   are summed exactly in integer ten-thousandths (E4), with cents rounded up as in
//   briefCostBreakdown. Review hours are summed in integer hundredths.
// - Reconciliation is the latest `cost_reconciled` record in the cycle's file.
import { applyEntry, fileOfCycle, initialState, sameHandle, usdToCents, usdToE4 } from "./ledger.mjs";

const TABLE_EVENTS = new Set([
  "selected",
  "reservation_carried",
  "reservation_added",
  "run_started",
  "run_finished",
  "pr_opened",
  "review",
  "returned",
  "merged",
  "abandoned",
  "rejected",
  "reviewer_released",
  "resumed",
]);

const e4ToCentsUp = (e4) => Math.ceil(e4 / 100);
const key = (handle) => String(handle).toLowerCase();

/** The cycles that have a cycle_closed record in their own file, oldest first. */
export function closedCycles(entries) {
  const out = [];
  for (const e of entries) {
    if (e.record?.event !== "cycle_closed") continue;
    const cycle = e.file.replace(/\.jsonl$/, "");
    if (!out.includes(cycle)) out.push(cycle);
  }
  return out;
}

/**
 * Every figure of the cycle report for `cycle` ("2027-01"), or null when the cycle's
 * file has no cycle_opened or no cycle_closed record (an open cycle gets no report).
 */
export function cycleReport(entries, cycle) {
  const file = fileOfCycle(cycle);
  const files = [...new Set(entries.map((e) => e.file))];
  const own = entries.filter((e) => e.file === file && e.record);
  const opened = own.find((e) => e.record.event === "cycle_opened");
  const closed = own.find((e) => e.record.event === "cycle_closed");
  if (!opened || !closed) return null;
  const nextFile = files[files.indexOf(file) + 1] ?? null;
  const nextCycle = nextFile ? nextFile.replace(/\.jsonl$/, "") : null;

  // One pass over the ledger up to the end of this cycle's file, with lib/ledger.mjs's
  // own replay, noting what the report needs as it goes.
  const state = initialState();
  const lastIndex = entries.lastIndexOf(own.at(-1));
  let atClose = null;
  const released = new Map(); // reviewer key -> count
  for (const entry of entries.slice(0, lastIndex + 1)) {
    const r = entry.record;
    if (r && entry.file === file && r.event === "reviewer_released" && typeof r.brief === "string") {
      const handle = r.reviewer ?? state.briefs[r.brief]?.currentReviewer ?? null;
      if (handle) released.set(key(handle), (released.get(key(handle)) ?? 0) + 1);
    }
    applyEntry(state, entry);
    if (entry === closed) {
      atClose = Object.fromEntries(
        Object.values(state.briefs).map((b) => [b.id, { state: b.state, reviewer: b.currentReviewer, pr: b.prs.at(-1) ?? null }]),
      );
    }
  }

  const records = own.map((e) => e.record);
  const ofEvent = (event) => records.filter((r) => r.event === event);
  const briefsWith = (event) => new Set(ofEvent(event).map((r) => r.brief).filter((b) => typeof b === "string"));

  // Reservations carried out: the next cycle's reservation_carried records from this cycle.
  const carriedOutRecords = nextFile
    ? entries.filter((e) => e.file === nextFile && e.record?.event === "reservation_carried" && e.record.from_cycle === cycle).map((e) => e.record)
    : [];
  const carriedOutIds = [...new Set(carriedOutRecords.map((r) => r.brief))];
  const carriedOut = { cents: carriedOutRecords.reduce((sum, r) => sum + (usdToCents(r.amount_usd) ?? 0), 0), briefs: carriedOutIds };

  const o = opened.record;
  const phase = o.phase === 0 || o.phase === 1 ? o.phase : null;

  const maintenanceRecords = ofEvent("maintenance_allocated");
  const maintenance =
    phase === 0
      ? { off: true, cents: null }
      : { off: false, cents: maintenanceRecords.length ? maintenanceRecords.reduce((s, r) => s + (usdToCents(r.amount_usd) ?? 0), 0) : null };

  const runs = ofEvent("run_finished");
  const costE4 = (list) => list.reduce((sum, r) => sum + (usdToE4(r.cost_usd) ?? 0), 0);
  const totalE4 = costE4(runs);

  const reconciledEntry = own.filter((e) => e.record.event === "cost_reconciled").at(-1) ?? null;
  const reconciliation = reconciledEntry
    ? { reconciled: true, recordId: reconciledEntry.record.id ?? null, anchor: `${cycle}-${reconciledEntry.lineNo}`, invoiceRef: reconciledEntry.record.invoice_ref ?? null }
    : { reconciled: false, recordId: null, anchor: null, invoiceRef: null };

  // Briefs table.
  const briefIds = [];
  for (const r of records) if (TABLE_EVENTS.has(r.event) && typeof r.brief === "string" && !briefIds.includes(r.brief)) briefIds.push(r.brief);
  const briefs = briefIds.map((id) => {
    const close = atClose[id] ?? null;
    const ending = records.filter((r) => r.brief === id && (r.event === "abandoned" || r.event === "rejected")).at(-1) ?? null;
    const e4 = costE4(runs.filter((r) => r.brief === id));
    const carry = carriedOutRecords.find((r) => r.brief === id) ?? null;
    return {
      id,
      stateAtClose: close?.state ?? null,
      carriedTo: carry ? nextCycle : null,
      reviewer: close?.reviewer ?? null,
      costE4: e4,
      costCents: e4ToCentsUp(e4),
      pr: close?.pr ?? null,
      reason: ending && typeof ending.reason === "string" && ending.reason.trim() ? ending.reason : null,
      reasonEvent: ending ? ending.event : null,
    };
  });

  // Reviewers table.
  const reviewers = new Map();
  const reviewer = (handle) => {
    if (typeof handle !== "string" || !handle) return null;
    if (!reviewers.has(key(handle))) {
      reviewers.set(key(handle), { handle, capacity: null, committed: new Set(), reviews: 0, released: 0, replaced: 0, hoursHundredths: null });
    }
    return reviewers.get(key(handle));
  };
  for (const r of records) {
    if (r.event === "capacity_declared") {
      const rv = reviewer(r.reviewer ?? r.actor?.handle);
      if (rv && Number.isInteger(r.capacity)) rv.capacity = r.capacity;
    } else if (r.event === "reviewer_committed") {
      const rv = reviewer(r.reviewer ?? r.actor?.handle);
      if (rv && typeof r.brief === "string") rv.committed.add(r.brief);
      if (typeof r.replaces === "string") {
        const old = reviewer(r.replaces);
        if (old) old.replaced += 1;
      }
    } else if (r.event === "review") {
      const rv = reviewer(r.actor?.handle);
      if (!rv) continue;
      rv.reviews += 1;
      if (typeof r.review_hours === "number" && Number.isFinite(r.review_hours)) rv.hoursHundredths = (rv.hoursHundredths ?? 0) + Math.round(r.review_hours * 100);
    }
  }
  // A brief counts for the reviewer committed to it at close, also when that commitment
  // was recorded in an earlier cycle (a carried brief).
  for (const b of briefs) if (b.reviewer) reviewer(b.reviewer)?.committed.add(b.id);
  for (const [k, count] of released) {
    const rv = [...reviewers.values()].find((x) => sameHandle(x.handle, k)) ?? reviewer(k);
    rv.released += count;
  }

  const valueRecordsOn = state.features.has("value_records");
  return {
    cycle,
    nextCycle,
    openedAt: o.at ?? null,
    closedAt: closed.record.at ?? null,
    phase,
    briefCounts: {
      selected: briefsWith("selected").size,
      merged: briefsWith("merged").size,
      returned: briefsWith("returned").size,
      abandoned: briefsWith("abandoned").size,
      carried: carriedOutIds.length,
    },
    poolGrossCents: usdToCents(o.pool_gross_usd),
    carriedInCents: usdToCents(o.carried_in_usd),
    poolNetCents: usdToCents(o.amount_usd),
    carriedOut,
    maintenance,
    totalCost: { e4: totalE4, cents: e4ToCentsUp(totalE4) },
    reconciliation,
    briefs,
    reviewers: [...reviewers.values()].map((rv) => ({
      handle: rv.handle,
      capacity: rv.capacity,
      committed: rv.committed.size,
      reviews: rv.reviews,
      released: rv.released,
      replaced: rv.replaced,
      reviewHoursHundredths: rv.hoursHundredths,
    })),
    valueRecordsOn,
    valueRecords: ofEvent("value_recorded").map((r) => ({ recordId: r.id ?? null, brief: r.brief ?? null, kind: r.value_kind ?? null, value: r.value ?? null, source: r.value_source ?? null })),
    releases: ofEvent("release_published").map((r) => {
      const release = r.release && typeof r.release === "object" ? r.release : {};
      return {
        recordId: r.id ?? null,
        brief: r.brief ?? null,
        tag: typeof r.release === "string" ? r.release : (release.tag ?? null),
        at: r.at ?? null,
        by: { kind: r.actor?.kind === "agent" ? "agent" : "person", handle: r.actor?.handle ?? null },
        provenance: typeof release.provenance === "string" ? release.provenance : null,
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// Text forms (integer arithmetic only).

/** Integer cents -> "200.00". */
export function centsText(cents) {
  if (!Number.isInteger(cents)) return null;
  const abs = Math.abs(cents);
  return `${cents < 0 ? "-" : ""}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** Integer ten-thousandths -> at least two decimals, up to four ("3.50", "1.2345"). */
export function e4Text(e4) {
  if (!Number.isInteger(e4)) return null;
  const abs = Math.abs(e4);
  const frac = String(abs % 10000).padStart(4, "0").replace(/0{1,2}$/, "");
  return `${e4 < 0 ? "-" : ""}${Math.floor(abs / 10000)}.${frac}`;
}

/** Integer hundredths of an hour -> "1.5", "2". */
export function hoursText(hundredths) {
  if (!Number.isInteger(hundredths)) return null;
  const whole = Math.floor(hundredths / 100);
  const frac = String(hundredths % 100).padStart(2, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : String(whole);
}
