#!/usr/bin/env node
// Daily scheduled check (ledger spec section 6, "Daily scheduled check").
//
//   node scripts/daily-check.mjs [--ledger ledger] [--now <ISO 8601>] [--open-issues] [--repo owner/name]
//
// Limits that depend on time cannot fail a pull request, so this job reads the
// ledger once a day and reports, for the steward:
// 1. a brief whose latest `pr_opened` is more than seven days old with no later
//    `review` and no later `reviewer_released` (the reviewer may have lapsed);
// 2. a replacement's `prompt_approved` more than two days old with no later
//    `resumed` or `abandoned`;
// 3. a brief that has spent more than 14 days in total in `awaiting_reviewer`
//    and is still waiting with no replacement's `prompt_approved`;
// 4. a month that passed with no `cycle_opened`, or with a pool of zero, when no
//    `funding_notice` recorded at least three cycles earlier names an earlier last
//    funded cycle, and no `succession_invoked` exists.
//
// Condition 4 reads "a month passes" as the calendar month (UTC) before `--now`,
// from the month of the first `cycle_opened` on; before the first cycle there is
// nothing to check.
//
// Each finding has a stable key, written in the issue title as `[key]`. With
// --open-issues, a finding whose key already has an open issue labelled
// `steward` gets a comment; otherwise a new issue is opened with that label (the
// label is created when the repository lacks it). The steward answers each issue
// with a ledger record and a reason. Exits 0 unless the ledger or `gh` fails.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { awaitingMs, isValidAt, readLedger, replay, verifyChain } from "../lib/ledger.mjs";

export const DAY_MS = 24 * 60 * 60 * 1000;
export const REVIEW_LAPSE_DAYS = 7;
export const RESUME_DAYS = 2;
export const AWAITING_LIMIT_DAYS = 14;
export const NOTICE_CYCLES = 3;
export const LABEL = "steward";

const ms = (at) => Date.parse(at);
const days = (n) => n * DAY_MS;
const fmtDays = (n) => `${(n / DAY_MS).toFixed(1)} days`;

/** "YYYY-MM" of a Date or ISO string, in UTC. */
export function monthKey(value) {
  return new Date(value).toISOString().slice(0, 7);
}

/** Whole months from `a` to `b` ("YYYY-MM" each): b - a. */
export function monthsBetween(a, b) {
  const [ay, am] = a.split("-").map(Number);
  const [by, bm] = b.split("-").map(Number);
  return (by - ay) * 12 + (bm - am);
}

/** The month before "YYYY-MM". */
export function previousMonth(month) {
  const [y, m] = month.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

/** Records for one brief after record index `afterIndex` in ledger order. */
function laterEvents(entries, briefId, afterIndex, events) {
  return entries.slice(afterIndex + 1).filter((e) => e.record?.brief === briefId && events.includes(e.record.event));
}

/**
 * Runs the four conditions over ledger `entries` as of `now` (a Date, ms or ISO
 * string). Returns findings [{key, kind, brief, title, body}].
 */
export function dailyFindings(entries, { now = Date.now() } = {}) {
  const nowMs = typeof now === "number" ? now : new Date(now).getTime();
  if (!Number.isFinite(nowMs)) throw new Error(`daily-check: --now ${JSON.stringify(now)} is not a date`);
  const nowIso = new Date(nowMs).toISOString();
  const state = replay(entries);
  const findings = [];
  const recordsOf = (briefId, event) =>
    entries.map((e, i) => ({ e, i })).filter(({ e }) => e.record?.brief === briefId && e.record.event === event);

  for (const brief of Object.values(state.briefs)) {
    // 1. Latest pr_opened older than seven days with no later review or reviewer_released.
    const prs = recordsOf(brief.id, "pr_opened");
    const lastPr = prs.at(-1);
    if (lastPr && isValidAt(lastPr.e.record.at) && !["merged", "rejected", "abandoned"].includes(brief.state)) {
      const age = nowMs - ms(lastPr.e.record.at);
      const answered = laterEvents(entries, brief.id, lastPr.i, ["review", "reviewer_released"]).length > 0;
      if (age > days(REVIEW_LAPSE_DAYS) && !answered) {
        const reviewer = brief.currentReviewer ?? "the committed reviewer";
        findings.push({
          key: `review-lapse.${brief.id}.${lastPr.e.record.id}`,
          kind: "review-lapse",
          brief: brief.id,
          title: `Brief ${brief.id}: no review ${REVIEW_LAPSE_DAYS} days after its pull request opened`,
          body: [
            `Brief ${brief.id}'s latest \`pr_opened\` (${lastPr.e.record.id}, ${lastPr.e.record.at}${lastPr.e.record.pr ? `, ${lastPr.e.record.pr}` : ""}) is ${fmtDays(age)} old, and the ledger has no later \`review\` or \`reviewer_released\` for it.`,
            "",
            `Under brief spec section 4 a reviewer lapses when they have not reviewed a pull request seven days after its latest \`pr_opened\`. Accountable reviewer: ${reviewer}.`,
            "",
            "Answer with a ledger record and a reason: `reviewer_released` (with `prior_state`) if the reviewer has lapsed or withdrawn, or `abandoned`.",
          ].join("\n"),
        });
      }
    }

    // 2. A replacement's prompt_approved more than two days old with no resumed or abandoned.
    // Only while the brief still waits on that approval: a replacement released
    // since then (which clears it) is condition 3's case.
    const lastReplacement = brief.awaiting?.replacementApprovedAt ? brief.approvals.filter((a) => a.replacement).at(-1) : null;
    if (lastReplacement && isValidAt(lastReplacement.at)) {
      const idx = entries.findIndex((e) => e.record?.id === lastReplacement.recordId && e.record?.brief === brief.id);
      const answered = idx >= 0 && laterEvents(entries, brief.id, idx, ["resumed", "abandoned"]).length > 0;
      const age = nowMs - ms(lastReplacement.at);
      if (!answered && age > days(RESUME_DAYS)) {
        findings.push({
          key: `resume-overdue.${brief.id}.${lastReplacement.recordId}`,
          kind: "resume-overdue",
          brief: brief.id,
          title: `Brief ${brief.id}: replacement approved more than ${RESUME_DAYS} days ago with no resumed`,
          body: [
            `A replacement reviewer (${lastReplacement.handle ?? "unknown"}) recorded \`prompt_approved\` for brief ${brief.id} (${lastReplacement.recordId}, ${lastReplacement.at}), ${fmtDays(age)} ago, and the ledger has no later \`resumed\` or \`abandoned\` for it.`,
            "",
            "Brief spec section 4: within two days of a replacement's `prompt_approved` the steward records `resumed`, naming the last state the brief reached before or during the wait.",
            "",
            `Answer with a ledger record and a reason: \`resumed\` (state \`${brief.awaiting?.resumeState ?? "the last state reached"}\`) or \`abandoned\`.`,
          ].join("\n"),
        });
      }
    }

    // 3. More than 14 days in total in awaiting_reviewer, still waiting with no replacement's prompt_approved.
    if (brief.state === "awaiting_reviewer" && brief.awaiting && !brief.awaiting.replacementApprovedAt) {
      const total = awaitingMs(brief, nowIso);
      if (total > days(AWAITING_LIMIT_DAYS)) {
        findings.push({
          key: `awaiting-limit.${brief.id}.${brief.awaiting.recordId}`,
          kind: "awaiting-limit",
          brief: brief.id,
          title: `Brief ${brief.id}: more than ${AWAITING_LIMIT_DAYS} days awaiting a reviewer`,
          body: [
            `Brief ${brief.id} has spent ${fmtDays(total)} in total in \`awaiting_reviewer\` (this wait began at ${brief.awaiting.since}, record ${brief.awaiting.recordId}), and no replacement has recorded \`prompt_approved\`.`,
            "",
            "Brief spec section 4: a brief may spend at most 14 days in total in `awaiting_reviewer`, counted across every release. When they run out without a replacement's `prompt_approved`, the steward records `abandoned` and the unspent reservation is released.",
            "",
            "Answer with a ledger record and a reason: `abandoned`.",
          ].join("\n"),
        });
      }
    }
  }

  // 4. The month before `now` had no cycle_opened, or a pool of zero.
  const firstCycle = state.cycles[0];
  if (firstCycle) {
    const month = previousMonth(monthKey(nowMs));
    const firstMonth = firstCycle.id ?? monthKey(firstCycle.openedAt);
    if (monthsBetween(firstMonth, month) >= 0) {
      const cycle = state.cycles.find((c) => c.id === month);
      const pool = cycle ? (cycle.poolGross ?? cycle.net ?? 0) : null;
      const problem = !cycle ? "missing" : pool === 0 ? "zero-pool" : null;
      if (problem) {
        const excused = excuse(entries, state, month);
        if (!excused) {
          findings.push({
            key: `cycle-${problem}.${month}`,
            kind: `cycle-${problem}`,
            brief: null,
            title: problem === "missing" ? `Cycle ${month}: no cycle_opened` : `Cycle ${month}: the pool was zero`,
            body: [
              problem === "missing"
                ? `The month ${month} passed with no \`cycle_opened\` record in the ledger.`
                : `The cycle opened for ${month} (${cycle.recordId}, ${cycle.openedAt}) has a pool of zero.`,
              "",
              `No \`funding_notice\` recorded at least ${NOTICE_CYCLES} cycles before ${month} names an earlier last funded cycle, and no \`succession_invoked\` exists (brief spec section 13: the steward gives at least three cycles' notice before ending funding).`,
              "",
              "Answer with a ledger record and a reason: open the cycle, or record `succession_invoked` if the steward cannot act.",
            ].join("\n"),
          });
        }
      }
    }
  }

  return findings.map((f) => ({ ...f, checkedAt: nowIso }));
}

/** True when a funding notice or succession_invoked excuses a missing or empty cycle in `month`. */
function excuse(entries, state, month) {
  if ((state.events.succession_invoked ?? []).length > 0) return true;
  for (const ref of state.events.funding_notice ?? []) {
    const at = ref.record.at;
    const last = typeof ref.record.last_funded_cycle === "string" ? ref.record.last_funded_cycle.slice(0, 7) : null;
    if (!isValidAt(at) || !last || !/^\d{4}-\d{2}$/.test(last)) continue;
    const noticeMonth = at.slice(0, 7);
    if (monthsBetween(noticeMonth, month) >= NOTICE_CYCLES && monthsBetween(last, month) > 0) return true;
  }
  return false;
}

/** Default `gh` runner: returns stdout; throws with gh's message on failure. */
export function defaultGh(args) {
  return execFileSync("gh", args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}

/** The issue title carrying the finding's key. */
export const issueTitle = (finding) => `${finding.title} [${finding.key}]`;

/**
 * Opens or comments on one `steward` issue per finding. `gh(args)` returns
 * stdout. Returns [{key, action: "created"|"commented", number|null}].
 */
export function openIssues(findings, { gh = defaultGh, repo = null } = {}) {
  if (findings.length === 0) return [];
  const withRepo = (args) => (repo ? [...args, "--repo", repo] : args);
  ensureLabel(gh, withRepo);
  const results = [];
  for (const finding of findings) {
    const marker = `[${finding.key}]`;
    const listed = JSON.parse(
      gh(withRepo(["issue", "list", "--label", LABEL, "--state", "open", "--search", `"${finding.key}" in:title`, "--json", "number,title", "--limit", "100"])) || "[]",
    );
    const existing = listed.find((issue) => typeof issue.title === "string" && issue.title.includes(marker));
    const body = `${finding.body}\n\nChecked at ${finding.checkedAt} by the daily scheduled check (ledger spec section 6).`;
    if (existing) {
      gh(withRepo(["issue", "comment", String(existing.number), "--body", `Still open on ${finding.checkedAt}.\n\n${finding.body}`]));
      results.push({ key: finding.key, action: "commented", number: existing.number });
    } else {
      const out = gh(withRepo(["issue", "create", "--title", issueTitle(finding), "--label", LABEL, "--body", body]));
      const match = String(out).match(/\/issues\/(\d+)/);
      results.push({ key: finding.key, action: "created", number: match ? Number(match[1]) : null });
    }
  }
  return results;
}

function ensureLabel(gh, withRepo) {
  const labels = JSON.parse(gh(withRepo(["label", "list", "--search", LABEL, "--json", "name", "--limit", "100"])) || "[]");
  if (labels.some((l) => typeof l.name === "string" && l.name.toLowerCase() === LABEL)) return;
  gh(withRepo(["label", "create", LABEL, "--description", "For the steward: answer with a ledger record and a reason", "--color", "D93F0B"]));
}

function parseArgs(argv) {
  const opts = { ledgerDir: "ledger", now: null, openIssues: false, repo: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith("--")) throw new Error(`${arg} needs a value`);
      i += 1;
      return v;
    };
    if (arg === "--ledger") opts.ledgerDir = value();
    else if (arg === "--now") opts.now = value();
    else if (arg === "--open-issues") opts.openIssues = true;
    else if (arg === "--repo") opts.repo = value();
    else throw new Error(`unknown argument ${arg}`);
  }
  if (opts.now !== null && !Number.isFinite(Date.parse(opts.now))) throw new Error(`--now ${JSON.stringify(opts.now)} is not an ISO 8601 date`);
  return opts;
}

export function main(argv = process.argv.slice(2), { gh = defaultGh, log = console.log, error = console.error, now = Date.now() } = {}) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    error(`daily-check: ${e.message}`);
    error("usage: node scripts/daily-check.mjs [--ledger ledger] [--now <ISO 8601>] [--open-issues] [--repo owner/name]");
    return 2;
  }
  const ledger = readLedger(opts.ledgerDir);
  const problems = [...ledger.errors, ...verifyChain(ledger.entries)];
  for (const p of problems) error(`warning: ${p.file}:${p.lineNo}: ${p.message} (the ledger check reports this on pull requests)`);
  const findings = dailyFindings(ledger.entries, { now: opts.now ?? now });
  if (findings.length === 0) log("daily-check: nothing for the steward");
  for (const f of findings) log(`${f.key}: ${f.title}`);
  if (opts.openIssues && findings.length) {
    try {
      for (const r of openIssues(findings, { gh, repo: opts.repo })) {
        log(`${r.action === "created" ? "opened" : "commented on"} issue${r.number ? ` #${r.number}` : ""} for ${r.key}`);
      }
    } catch (e) {
      error(`daily-check: gh failed: ${String(e.stderr || e.message).trim()}`);
      return 1;
    }
  }
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main();
}
