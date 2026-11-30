#!/usr/bin/env node
// Ledger pull-request check (ledger spec, section 6, the pull-request part; and
// the Phase 0 refusals in section 3).
//
//   node scripts/check-ledger.mjs [--dir ledger] [--base <git-ref>]
//     [--maintainers MAINTAINERS] [--briefs briefs] [--repo owner/name ...]
//     [--related-party @handle ...]
//
// Every rule is a named function that returns failures; the report names the
// rule and the file:line of the record that broke it. Exit 1 when any rule fails.
// An empty or missing ledger is clean.
//
// With --base, the check also reads the base ref's ledger files through git
// (`git ls-tree`, `git show`) and fails when a line present there was modified,
// removed or reordered: the ledger is append-only, and new cycle files may only
// come after the last existing one.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseBrief } from "../lib/brief.mjs";
import {
  CYCLE_FILE,
  RUNNER_HANDLE,
  OPEN_STATES,
  applyEntry,
  briefCostBreakdown,
  countingReviews,
  currentReplacement,
  cycleOfFile,
  hasAtMostDecimals,
  initialState,
  readLedger,
  releasedHandles,
  remainingBudgetUsd,
  sameHandle,
  unspentReservation,
  usdToCents,
  usdToE4,
  verifyChain,
} from "../lib/ledger.mjs";
import { isMaintainer, readMaintainers } from "../lib/maintainers.mjs";

/** The repository this ledger lives in; briefs that target it need no opt-in. */
export const DEFAULT_REPO = "northcastleventures/nativeagentic";

/** Events Phase 0 refuses until `phase_changed` (ledger spec, section 3). */
export const PHASE1_EVENTS = ["votes_tallied", "credits_voided", "maintenance_allocated"];

/** The feature a `policy_amended` record must allow before each event may appear. */
export const EVENT_FEATURES = {
  value_recorded: "value_records",
  reimbursement_claimed: "reimbursement",
  reimbursement_paid: "reimbursement",
  payout: "payouts",
  refund: "refunds",
  payment: "agent_spending",
};

/** Persons a `phase_changed` needs (ledger spec, section 6; brief spec, section 6). */
export const PHASE_CHANGE_PERSONS = 20;
export const PHASE_CHANGE_WINDOW = 6;
export const MAX_CAPACITY = 3;

// ---------------------------------------------------------------------------
// Helpers

const nonEmpty = (v) => typeof v === "string" && v.trim() !== "";
const lower = (h) => String(h).toLowerCase();
const isPerson = (record) => record?.actor?.kind === "person";
const isAgent = (record) => record?.actor?.kind === "agent";
const handleOf = (record) => record?.actor?.handle ?? null;
const usd = (e4) => (e4 / 10000).toFixed(4);
const cents = (c) => (c / 100).toFixed(2);

/** A failure at a ledger entry. The rule id is added by checkLedger. */
const at = (entry, message) => ({ file: entry.file, lineNo: entry.lineNo, message });

/**
 * Replays the ledger from the start, calling `before(entry, state)` just before
 * each record is applied and `after(entry, state, pre)` just after, where `pre`
 * is whatever `before` returned. Each rule walks on its own fresh state, so rules
 * stay independent. Returns the final state.
 */
function walk(ctx, { before, after } = {}) {
  const state = initialState();
  for (const entry of ctx.entries) {
    if (!entry.record) continue;
    const pre = before ? before(entry, state) : undefined;
    applyEntry(state, entry, { maintainers: ctx.maintainers });
    if (after) after(entry, state, pre);
  }
  return state;
}

/** The phase in force for a record: the latest cycle_opened's phase; 0 before any cycle. */
const phaseOf = (state) => (state.phase === 1 ? 1 : 0);

const briefOf = (state, record) => (typeof record.brief === "string" ? state.briefs[record.brief] ?? null : null);

/** Handles that have acted as steward so far. */
function stewardHandles(state) {
  const out = new Set();
  for (const refs of Object.values(state.events)) {
    for (const ref of refs) if (ref.record?.actor?.role === "steward" && nonEmpty(ref.record.actor.handle)) out.add(lower(ref.record.actor.handle));
  }
  return out;
}

/** Handles that have acted as agents so far, plus the runner's name. */
function agentHandles(state) {
  const out = new Set([lower(RUNNER_HANDLE)]);
  for (const refs of Object.values(state.events)) {
    for (const ref of refs) if (isAgent(ref.record) && nonEmpty(ref.record.actor.handle)) out.add(lower(ref.record.actor.handle));
  }
  return out;
}

function refsById(state) {
  const map = new Map();
  for (const refs of Object.values(state.events)) for (const ref of refs) if (ref.recordId) map.set(ref.recordId, ref);
  return map;
}

/** The brief's target repository, from its file (brief spec, section 3), or null. */
const repoOf = (ctx, briefId) => {
  const repo = ctx.briefs.get(briefId)?.frontMatter?.repo;
  return typeof repo === "string" ? repo : null;
};

const isControlledRepo = (ctx, repo) => ctx.repos.some((r) => lower(r) === lower(repo));

/** The latest repo_opted_in record for `repo`, while the repo is opted in. */
function optInRecord(state, repo) {
  if (state.repos[repo] !== "in") return null;
  const refs = (state.events.repo_opted_in ?? []).filter((ref) => ref.record.repo === repo);
  return refs.at(-1)?.record ?? null;
}

/**
 * Persons, not counting stewards and agents, who in the last six cycles proposed
 * a merged brief or made an approving review on one (brief spec, section 6).
 */
export function phaseChangePersons(state) {
  const window = new Set(state.cycles.slice(-PHASE_CHANGE_WINDOW).map((c) => c.id));
  const stewards = stewardHandles(state);
  const agents = agentHandles(state);
  const byId = refsById(state);
  const persons = new Set();
  const add = (record) => {
    const handle = handleOf(record);
    if (!isPerson(record) || !nonEmpty(handle)) return;
    if (stewards.has(lower(handle)) || agents.has(lower(handle))) return;
    persons.add(lower(handle));
  };
  for (const brief of Object.values(state.briefs)) {
    if (brief.state !== "merged") continue;
    const merged = [...brief.history].reverse().find((h) => h.event === "merged");
    const mergedRef = merged && byId.get(merged.recordId);
    if (!mergedRef || !window.has(cycleOfFile(mergedRef.file))) continue;
    const proposedRef = (state.events.proposed ?? []).find((ref) => ref.brief === brief.id);
    if (proposedRef) add(proposedRef.record);
    for (const review of countingReviews(brief)) {
      if (review.verdict === "approve") add(byId.get(review.recordId)?.record);
    }
  }
  return persons;
}

/** Problems with a `phase_changed` record, given the state just before it. */
export function phaseChangeProblems(record, state) {
  const problems = [];
  if (!nonEmpty(record.succession_plan_ref)) problems.push("phase_changed has no succession_plan_ref");
  const owners = new Set((Array.isArray(record.owners) ? record.owners : []).filter(nonEmpty).map(lower));
  if (owners.size < 2) problems.push(`phase_changed names ${owners.size} owner(s); at least two are required`);
  const persons = phaseChangePersons(state);
  if (persons.size < PHASE_CHANGE_PERSONS) {
    problems.push(
      `phase_changed has ${persons.size} distinct person(s), not counting the steward, who proposed a merged brief or approved one in the last ${PHASE_CHANGE_WINDOW} cycles; ${PHASE_CHANGE_PERSONS} are required`,
    );
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Rules. Each: { id, summary, check(ctx) -> [{file, lineNo, message}] }

/** Lines that do not parse: bad JSON, blank lines, CR endings, missing final newline. */
function ruleFormat(ctx) {
  return ctx.readErrors.map((e) => ({ file: e.file, lineNo: e.lineNo, message: e.message }));
}

/** A `prev_hash` that does not match the previous line. */
function ruleChain(ctx) {
  return ctx.chainErrors.filter((e) => e.rule === "prev_hash").map((e) => ({ file: e.file, lineNo: e.lineNo, message: e.message }));
}

/** Required fields, id format, uniqueness and place, `at` format and order, file placement. */
function ruleRecord(ctx) {
  return ctx.chainErrors.filter((e) => e.rule !== "prev_hash").map((e) => ({ file: e.file, lineNo: e.lineNo, message: `${e.rule}: ${e.message}` }));
}

/** With --base: no line of the base ref's ledger is modified, removed or reordered. */
function ruleAppendOnly(ctx) {
  if (!ctx.base) return [];
  const failures = [];
  let baseFiles;
  try {
    baseFiles = readBaseLedger(ctx.git, ctx.dir, ctx.base);
  } catch (error) {
    return [{ file: null, lineNo: 0, message: `cannot read the ledger at base ${ctx.base}: ${error.message}` }];
  }
  const headNames = new Set(ctx.files.map((f) => f.name));
  const baseNames = baseFiles.map((f) => f.name);
  const lastBase = baseNames.at(-1) ?? null;
  for (const [index, baseFile] of baseFiles.entries()) {
    if (!headNames.has(baseFile.name)) {
      failures.push({ file: baseFile.name, lineNo: 0, message: `${baseFile.name} exists at ${ctx.base} and was removed` });
      continue;
    }
    const headLines = splitLines(readFileSync(join(ctx.dir, baseFile.name), "utf8"));
    baseFile.lines.forEach((text, i) => {
      const lineNo = i + 1;
      if (headLines[i] === undefined) failures.push({ file: baseFile.name, lineNo, message: `line ${lineNo} exists at ${ctx.base} and was removed` });
      else if (headLines[i] !== text) failures.push({ file: baseFile.name, lineNo, message: `line ${lineNo} differs from ${ctx.base}: existing lines are never edited, removed or reordered` });
    });
    const isLast = index === baseFiles.length - 1;
    if (!isLast && headLines.length > baseFile.lines.length) {
      failures.push({
        file: baseFile.name,
        lineNo: baseFile.lines.length + 1,
        message: `lines were appended to ${baseFile.name}, which is not the last cycle file at ${ctx.base} (${lastBase}); new lines go at the end of the ledger`,
      });
    }
  }
  for (const name of headNames) {
    if (!baseNames.includes(name) && lastBase && name < lastBase) {
      failures.push({ file: name, lineNo: 0, message: `new cycle file ${name} sorts before ${lastBase}, the last file at ${ctx.base}; new files only after the last existing one` });
    }
  }
  return failures;
}

/** Transitions the brief spec's lifecycle table does not allow, and cycle records out of order. */
function ruleLifecycle(ctx) {
  // `resumed` and replacement-approval problems are reported by their own rules.
  return ctx.state.errors.filter((e) => e.rule !== "resumed" && e.rule !== "replacement-approval").map((e) => ({ file: e.file, lineNo: e.lineNo, message: e.message }));
}

/** A `run_finished` record has no `cost_usd`. */
function ruleRunCost(ctx) {
  const failures = [];
  for (const entry of ctx.entries) {
    const r = entry.record;
    if (r?.event !== "run_finished") continue;
    if (!("cost_usd" in r)) failures.push(at(entry, "run_finished has no cost_usd"));
    else if (!hasAtMostDecimals(r.cost_usd, 4) || r.cost_usd < 0) failures.push(at(entry, `run_finished cost_usd ${JSON.stringify(r.cost_usd)} is not a non-negative USD number with at most 4 decimals`));
  }
  return failures;
}

/** A brief's recorded costs exceed the `max_usd` snapshot taken at its `prompt_approved`. */
function ruleBudget(ctx) {
  const failures = [];
  walk(ctx, {
    after(entry, state) {
      const r = entry.record;
      if (r.event !== "run_finished") return;
      const brief = briefOf(state, r);
      if (!brief) return;
      const maxE4 = usdToE4(brief.maxUsd);
      if (maxE4 === null) {
        failures.push(at(entry, `brief ${brief.id} has a run cost but no max_usd snapshot from prompt_approved`));
        return;
      }
      const { totalE4 } = briefCostBreakdown(brief);
      if (totalE4 > maxE4) failures.push(at(entry, `brief ${brief.id} has recorded costs of $${usd(totalE4)}, more than its max_usd snapshot of $${usd(maxE4)}`));
    },
  });
  return failures;
}

/** An agent record has no `on_behalf_of`. */
function ruleAgentOnBehalfOf(ctx) {
  return ctx.entries
    .filter((entry) => isAgent(entry.record) && !nonEmpty(entry.record.actor.on_behalf_of))
    .map((entry) => at(entry, `agent record ${entry.record.event} has no actor.on_behalf_of`));
}

/** A `review`, `merged`, `rejected` or `selected` record by an agent. */
function rulePersonOnly(ctx) {
  const events = ["review", "merged", "rejected", "selected"];
  return ctx.entries
    .filter((entry) => events.includes(entry.record?.event) && isAgent(entry.record))
    .map((entry) => at(entry, `${entry.record.event} must be made by a person, not an agent`));
}

/** A `merged` record lacks the approving reviews its phase requires. */
function ruleMergeReviews(ctx) {
  const failures = [];
  walk(ctx, {
    before(entry, state) {
      const r = entry.record;
      if (r.event !== "merged") return;
      const brief = briefOf(state, r);
      if (!brief) return;
      // Reviews by released reviewers do not count; a reviewer's latest verdict stands.
      const latest = new Map();
      for (const review of countingReviews(brief)) latest.set(lower(review.handle), { handle: review.handle, verdict: review.verdict });
      const approvers = [...latest.values()].filter((v) => v.verdict === "approve").map((v) => v.handle);
      const accountable = brief.currentReviewer;
      const approvedBy = (handle) => approvers.some((a) => sameHandle(a, handle));
      if (phaseOf(state) === 0) {
        if (!accountable) failures.push(at(entry, `brief ${brief.id} is merged with no committed reviewer`));
        else if (!approvedBy(accountable)) failures.push(at(entry, `Phase 0 merge of ${brief.id} needs an approving review by the latest committed reviewer ${accountable}`));
        return;
      }
      const eligible = approvers.filter((a) => !sameHandle(a, brief.proposer));
      const problems = [];
      if (eligible.length < 2) problems.push(`two approving reviews from distinct persons other than the proposer (found ${eligible.length})`);
      if (!accountable || !approvedBy(accountable)) problems.push(`an approval by the latest committed reviewer${accountable ? ` ${accountable}` : ""}`);
      if (!eligible.some((a) => isMaintainer(ctx.maintainers, a))) problems.push("an approval by a maintainer listed in MAINTAINERS");
      if (problems.length) failures.push(at(entry, `Phase 1 merge of ${brief.id} needs ${problems.join("; ")}`));
    },
  });
  return failures;
}

/** A `reviewer_committed` names the proposer, or in Phase 0 a non-maintainer. */
function ruleReviewerEligible(ctx) {
  const failures = [];
  walk(ctx, {
    before(entry, state) {
      const r = entry.record;
      if (r.event !== "reviewer_committed") return;
      const brief = briefOf(state, r);
      const handle = r.reviewer ?? handleOf(r);
      if (brief && sameHandle(handle, brief.proposer)) failures.push(at(entry, `reviewer ${handle} is the proposer of ${brief.id}`));
      if (phaseOf(state) !== 0) return;
      if (isMaintainer(ctx.maintainers, handle)) return;
      const repo = repoOf(ctx, r.brief);
      const optIn = repo && !isControlledRepo(ctx, repo) ? optInRecord(state, repo) : null;
      if (optIn && sameHandle(optIn.signer, handle)) return;
      const where = ctx.maintainersFound ? "is not in MAINTAINERS" : `is not in MAINTAINERS (${ctx.maintainersPath} was not found)`;
      failures.push(at(entry, `Phase 0 reviewer ${handle} ${where} and is not the maintainer of record who opted in the target repository`));
    },
  });
  return failures;
}

/** A `run_started` record's `prompt_sha256` differs from the brief's `prompt_approved`. */
function ruleRunPrompt(ctx) {
  const failures = [];
  walk(ctx, {
    before(entry, state) {
      const r = entry.record;
      if (r.event !== "run_started") return;
      const brief = briefOf(state, r);
      if (!brief) return;
      if (!brief.approvedSha) failures.push(at(entry, `run_started for ${brief.id} has no prompt_approved to match`));
      else if (r.prompt_sha256 !== brief.approvedSha) failures.push(at(entry, `run_started prompt_sha256 ${String(r.prompt_sha256)} differs from the approved ${brief.approvedSha}`));
    },
  });
  return failures;
}

/** A `run_started` or `pr_opened` while the brief waits for a replacement reviewer. */
function ruleAwaitingHold(ctx) {
  const failures = [];
  walk(ctx, {
    before(entry, state) {
      const r = entry.record;
      if (r.event !== "run_started" && r.event !== "pr_opened") return;
      const brief = briefOf(state, r);
      if (brief?.state === "awaiting_reviewer") failures.push(at(entry, `${r.event} for ${brief.id} after reviewer_released and before resumed`));
    },
  });
  return failures;
}

/**
 * A `prompt_approved` while awaiting_reviewer: it must come from the replacement
 * committed after the latest release, approve the first approval's prompt hash,
 * and carry the first approval's max_usd and max_runs (the budget is fixed at
 * selection; brief spec sections 3 and 4).
 */
function ruleReplacementApproval(ctx) {
  const failures = [];
  walk(ctx, {
    before(entry, state) {
      const r = entry.record;
      if (r.event !== "prompt_approved") return;
      const brief = briefOf(state, r);
      if (brief?.state !== "awaiting_reviewer") return;
      if (r.prompt_sha256 !== brief.firstApprovedSha) {
        failures.push(at(entry, `replacement prompt_approved for ${brief.id} has prompt_sha256 ${String(r.prompt_sha256)}, not the first approval's ${brief.firstApprovedSha}`));
      }
      if (usdToCents(r.max_usd) === null || usdToCents(r.max_usd) !== usdToCents(brief.maxUsd)) {
        failures.push(at(entry, `replacement prompt_approved for ${brief.id} has max_usd ${JSON.stringify(r.max_usd)}, not the first approval's ${JSON.stringify(brief.maxUsd)}; the budget does not change after selection`));
      }
      if (r.max_runs !== brief.maxRuns) {
        failures.push(at(entry, `replacement prompt_approved for ${brief.id} has max_runs ${JSON.stringify(r.max_runs)}, not the first approval's ${JSON.stringify(brief.maxRuns)}; the budget does not change after selection`));
      }
      const replacement = currentReplacement(brief);
      if (!replacement) {
        failures.push(at(entry, `prompt_approved for ${brief.id} while awaiting_reviewer, but no replacement has recorded reviewer_committed since the latest reviewer_released`));
      } else if (!sameHandle(handleOf(r), replacement.handle)) {
        failures.push(at(entry, `prompt_approved for ${brief.id} while awaiting_reviewer is by ${handleOf(r)}, not the replacement reviewer ${replacement.handle}`));
      }
    },
  });
  return failures;
}

/** A `resumed` names a state other than the last one reached, or comes before the replacement's approval. */
function ruleResumedState(ctx) {
  const failures = [];
  walk(ctx, {
    before(entry, state) {
      const r = entry.record;
      if (r.event !== "resumed") return;
      const brief = briefOf(state, r);
      if (!brief?.awaiting) return; // not awaiting: the lifecycle rule reports it
      const expected = brief.awaiting.resumeState;
      if (r.state !== expected) failures.push(at(entry, `resumed state ${JSON.stringify(r.state)} is not the last state ${brief.id} reached (${expected})`));
      if (!brief.awaiting.replacementApprovedAt) failures.push(at(entry, `resumed for ${brief.id} before a replacement's prompt_approved`));
    },
  });
  return failures;
}

/**
 * A replacement (any `reviewer_committed` while the brief is awaiting_reviewer,
 * or one with `replaces`) names a reviewer already released from that brief, or
 * a `reviewer_committed` while awaiting_reviewer has no `replaces`.
 */
function ruleReplacementReleased(ctx) {
  const failures = [];
  walk(ctx, {
    before(entry, state) {
      const r = entry.record;
      if (r.event !== "reviewer_committed") return;
      const brief = briefOf(state, r);
      if (!brief) return;
      const awaiting = brief.state === "awaiting_reviewer";
      if (!awaiting && !("replaces" in r)) return;
      const handle = r.reviewer ?? handleOf(r);
      const released = releasedHandles(brief);
      if (released.has(lower(handle))) failures.push(at(entry, `replacement reviewer ${handle} was already released from ${brief.id}`));
      if (awaiting && !nonEmpty(r.replaces)) failures.push(at(entry, `reviewer_committed for ${brief.id} while awaiting_reviewer has no replaces naming the released reviewer`));
      else if (awaiting && !released.has(lower(r.replaces))) {
        failures.push(at(entry, `reviewer_committed for ${brief.id} replaces ${r.replaces}, who has not been released from the brief`));
      }
      const earlier = awaiting ? currentReplacement(brief) : null;
      if (earlier) {
        failures.push(at(entry, `reviewer_committed for ${brief.id} while the earlier replacement ${earlier.handle} is still committed; release that reviewer first`));
      }
    },
  });
  return failures;
}

/** A runner `run_started` on an own-compute brief without a reservation covering its remaining budget. */
function ruleTakeoverReservation(ctx) {
  const failures = [];
  walk(ctx, {
    before(entry, state) {
      const r = entry.record;
      if (r.event !== "run_started" || !isAgent(r)) return;
      const brief = briefOf(state, r);
      if (!brief?.ownCompute) return;
      const remainingE4 = Math.max(0, (usdToE4(brief.maxUsd) ?? 0) - briefCostBreakdown(brief).totalE4);
      const held = unspentReservation(brief).e4;
      if (held < remainingE4) {
        failures.push(at(entry, `runner run_started on own-compute brief ${brief.id} holds a reservation of $${usd(held)}, less than its remaining budget of $${usd(remainingE4)}; record reservation_added first`));
      }
    },
  });
  return failures;
}

/** A `selected` amount differs from the `max_usd` snapshot (or is not 0 for own compute without reimbursement). */
function ruleSelectedAmount(ctx) {
  const failures = [];
  walk(ctx, {
    before(entry, state) {
      const r = entry.record;
      if (r.event !== "selected") return;
      const brief = briefOf(state, r);
      if (!brief) return;
      const amount = usdToCents(r.amount_usd);
      if (amount === null) {
        failures.push(at(entry, `selected for ${brief.id} has no amount_usd`));
        return;
      }
      if (r.own_compute === true && !state.features.has("reimbursement")) {
        if (amount !== 0) failures.push(at(entry, `own-compute selection of ${brief.id} must reserve 0 while reimbursement is off, found $${cents(amount)}`));
        return;
      }
      const max = usdToCents(brief.maxUsd);
      if (max === null) failures.push(at(entry, `selected for ${brief.id} has no max_usd snapshot from prompt_approved`));
      else if (amount !== max) failures.push(at(entry, `selected amount_usd $${cents(amount)} differs from ${brief.id}'s max_usd snapshot $${cents(max)}`));
    },
  });
  return failures;
}

/** `own_compute: true` while own compute is off; a brief file names a funder while funders are off. */
function ruleFeatureOff(ctx) {
  const failures = [];
  const state = walk(ctx, {
    before(entry, s) {
      if (entry.record.own_compute === true && !s.features.has("own_compute")) {
        failures.push(at(entry, `${entry.record.event} carries own_compute: true while no policy_amended record allows own_compute`));
      }
    },
  });
  if (!state.features.has("funders")) {
    for (const [id, brief] of ctx.briefs) {
      const funder = brief.frontMatter?.funder;
      if (funder !== undefined && funder !== null) {
        failures.push({ path: brief.path, lineNo: brief.funderLine, message: `brief ${id} names a funder while no policy_amended record allows funders` });
      }
    }
  }
  return failures;
}

/** Section 3: what Phase 0 refuses while the latest cycle_opened has phase 0. */
function rulePhase0Refused(ctx) {
  const failures = [];
  walk(ctx, {
    before(entry, state) {
      const r = entry.record;
      if (phaseOf(state) !== 0) return;
      if (PHASE1_EVENTS.includes(r.event)) failures.push(at(entry, `${r.event} is refused in Phase 0; it waits for phase_changed`));
      const feature = EVENT_FEATURES[r.event];
      if (feature && !state.features.has(feature)) failures.push(at(entry, `${r.event} is refused in Phase 0 until a policy_amended record allows ${feature}`));
    },
  });
  return failures;
}

/** Outside Phase 0: a money event (or a value record) while its feature is not on. */
function ruleFeatureEvents(ctx) {
  const failures = [];
  walk(ctx, {
    before(entry, state) {
      const r = entry.record;
      if (phaseOf(state) === 0) return; // the phase0-refused rule reports these
      const feature = EVENT_FEATURES[r.event];
      if (feature && !state.features.has(feature)) failures.push(at(entry, `${r.event} appears while ${feature} is not on`));
    },
  });
  return failures;
}

/** Phase 1 needs a valid earlier phase_changed; going back to Phase 0 needs a policy_amended reason. */
function rulePhaseCycle(ctx) {
  const failures = [];
  let validPhaseChange = false;
  let reasonedAmendSincePhase1 = false;
  walk(ctx, {
    before(entry, state) {
      const r = entry.record;
      if (r.event === "phase_changed" && phaseChangeProblems(r, state).length === 0) validPhaseChange = true;
      if (r.event === "policy_amended" && nonEmpty(r.reason)) reasonedAmendSincePhase1 = true;
      if (r.event !== "cycle_opened") return;
      if (r.phase === 1 && !validPhaseChange) failures.push(at(entry, "cycle_opened with phase 1 has no earlier phase_changed record that passes the phase-changed rule"));
      if (r.phase === 0 && state.cycle?.phase === 1 && !reasonedAmendSincePhase1) {
        failures.push(at(entry, "cycle_opened returns to phase 0 without a policy_amended record with a reason since the last phase 1 cycle_opened"));
      }
      if (r.phase === 1) reasonedAmendSincePhase1 = false;
    },
  });
  return failures;
}

/** cycle_opened: amount = gross - carried; carried = the first claims that follow; gross >= carried. */
function ruleCyclePool(ctx) {
  const failures = [];
  const byId = ctx.entryById;
  for (const cycle of ctx.state.cycles) {
    const entry = byId.get(cycle.recordId);
    if (!entry) continue;
    const r = entry.record;
    const missing = ["pool_gross_usd", "carried_in_usd", "amount_usd"].filter((k) => usdToCents(r[k]) === null);
    if (missing.length) {
      failures.push(at(entry, `cycle_opened lacks ${missing.join(", ")}`));
      continue;
    }
    const { poolGross, carriedIn, net, firstClaims } = cycle;
    if (net !== poolGross - carriedIn) failures.push(at(entry, `cycle_opened amount_usd $${cents(net)} is not pool_gross_usd $${cents(poolGross)} less carried_in_usd $${cents(carriedIn)}`));
    if (poolGross < carriedIn) failures.push(at(entry, `cycle_opened pool_gross_usd $${cents(poolGross)} is less than carried_in_usd $${cents(carriedIn)}`));
    if (carriedIn !== firstClaims) failures.push(at(entry, `cycle_opened carried_in_usd $${cents(carriedIn)} is not the sum of the first claims that follow it ($${cents(firstClaims)})`));
  }
  return failures;
}

/** Money fields that must be USD numbers with at most two decimals. */
export const AMOUNT_FIELDS = ["amount_usd", "max_usd", "pool_gross_usd", "carried_in_usd"];

/** An amount field with more than two decimals, or not a number. */
function ruleAmountFormat(ctx) {
  const failures = [];
  for (const entry of ctx.entries) {
    const r = entry.record;
    if (!r) continue;
    for (const key of AMOUNT_FIELDS) {
      if (key in r && !hasAtMostDecimals(r[key], 2)) failures.push(at(entry, `${r.event} ${key} ${JSON.stringify(r[key])} is not a USD number with at most 2 decimals`));
    }
  }
  return failures;
}

/** A first claim (reservation_carried, or reservation_added with first_claim) after the cycle's first selected or maintenance_allocated. */
function ruleFirstClaimOrder(ctx) {
  const failures = [];
  walk(ctx, {
    before(entry, state) {
      const r = entry.record;
      const firstClaim = r.event === "reservation_carried" || (r.event === "reservation_added" && r.first_claim === true);
      if (!firstClaim || !state.cycle) return;
      const after = state.cycle.firstSelectedRecordId ?? state.cycle.firstMaintenanceRecordId;
      if (after) {
        const what = r.event === "reservation_added" ? "reservation_added with first_claim" : r.event;
        failures.push(at(entry, `${what} for ${r.brief} comes after ${after} in cycle ${state.cycle.id}; first claims are recorded right after cycle_opened, before any selection or maintenance share`));
      }
    },
  });
  return failures;
}

/** Own-compute max_usd selected in a cycle exceeds the unreserved, non-maintenance balance. */
function ruleOwnComputePool(ctx) {
  const failures = [];
  for (const cycle of ctx.state.cycles) {
    for (const s of cycle.selections) {
      if (!s.ownCompute) continue;
      if (s.ownComputeTotalCents > s.balanceBeforeCents) {
        const entry = ctx.entryById.get(s.recordId);
        failures.push(
          at(entry, `own-compute selections in cycle ${cycle.id} total $${cents(s.ownComputeTotalCents)} of max_usd, more than the unreserved non-maintenance balance of $${cents(s.balanceBeforeCents)} at this selection`),
        );
      }
    }
  }
  return failures;
}

/** Briefs open at cycle_closed carry or end before the next first selection; carry amounts and counts. */
function ruleCarry(ctx) {
  const failures = [];
  const { state, entryIndex, entryById } = ctx;
  const idx = (recordId) => entryIndex.get(recordId) ?? -1;
  const closes = state.events.cycle_closed ?? [];
  state.cycles.forEach((cycle, i) => {
    const next = state.cycles[i + 1];
    if (!cycle.closed || !cycle.openAtClose?.length || !next?.firstSelectedRecordId) return;
    const openIdx = idx(cycle.recordId);
    const nextOpenIdx = idx(next.recordId);
    const closeRef = closes.find((ref) => idx(ref.recordId) > openIdx && idx(ref.recordId) < nextOpenIdx);
    const closeIdx = closeRef ? idx(closeRef.recordId) : openIdx;
    const firstSelIdx = idx(next.firstSelectedRecordId);
    for (const briefId of cycle.openAtClose) {
      // Only a carry or an abandonment handles it (ledger spec section 6); a
      // merge in the next cycle with no carried claim on the new pool does not.
      const handled = ["reservation_carried", "abandoned"].some((event) =>
        (state.events[event] ?? []).some((ref) => ref.brief === briefId && idx(ref.recordId) > closeIdx && idx(ref.recordId) < firstSelIdx),
      );
      if (!handled) {
        failures.push(at(entryById.get(next.firstSelectedRecordId), `brief ${briefId} was open at cycle ${cycle.id}'s cycle_closed and has neither reservation_carried nor abandoned before cycle ${next.id}'s first selected`));
      }
    }
  });
  for (const brief of Object.values(state.briefs)) {
    for (const c of brief.carryRecords) {
      const entry = entryById.get(c.recordId);
      if (c.cents !== c.expectedCents) {
        failures.push(at(entry, `reservation_carried for ${brief.id} carries $${cents(c.cents)}; its reservations less steward-account run costs come to $${cents(c.expectedCents)}`));
      }
      if (c.carriesField !== c.count) failures.push(at(entry, `reservation_carried for ${brief.id} has carries ${JSON.stringify(c.carriesField)}; this is carry ${c.count}`));
      if (c.count === 3 && !nonEmpty(c.reason)) failures.push(at(entry, `third carry of ${brief.id} has no reason`));
      if (c.count >= 4) failures.push(at(entry, `${brief.id} carries a ${c.count}th time; no brief carries a fourth time`));
    }
  }
  return failures;
}

/** A reviewer's open briefs in a cycle exceed their declared capacity (at most three). */
function ruleReviewerCapacity(ctx) {
  const failures = [];
  const reported = new Set();
  const checkReviewer = (entry, state, handle) => {
    if (!nonEmpty(handle) || !state.cycle) return;
    const key = `${state.cycle.id}|${lower(handle)}`;
    if (reported.has(key)) return;
    const open = Object.values(state.briefs).filter((b) => OPEN_STATES.includes(b.state) && sameHandle(b.currentReviewer, handle));
    const declared = Object.entries(state.capacity).find(([h]) => sameHandle(h, handle))?.[1];
    const capacity = typeof declared === "number" ? declared : 0;
    if (open.length > capacity) {
      reported.add(key);
      const what = typeof declared === "number" ? `capacity ${capacity}` : "no capacity_declared this cycle";
      failures.push(at(entry, `reviewer ${handle} has ${open.length} open brief(s) in cycle ${state.cycle.id} (${open.map((b) => b.id).join(", ")}) with ${what}`));
    }
  };
  walk(ctx, {
    after(entry, state) {
      const r = entry.record;
      if (r.event === "capacity_declared") {
        if (!Number.isInteger(r.capacity) || r.capacity < 0 || r.capacity > MAX_CAPACITY) {
          failures.push(at(entry, `capacity ${JSON.stringify(r.capacity)} is not a whole number from 0 to ${MAX_CAPACITY}`));
        }
      }
      if (r.event === "reviewer_committed" && OPEN_STATES.includes(briefOf(state, r)?.state)) checkReviewer(entry, state, r.reviewer ?? handleOf(r));
      if (state.cycle?.firstSelectedRecordId) {
        const reviewers = new Set(Object.values(state.briefs).filter((b) => OPEN_STATES.includes(b.state) && b.currentReviewer).map((b) => b.currentReviewer));
        for (const handle of reviewers) checkReviewer(entry, state, handle);
      }
    },
  });
  return failures;
}

/** A `release_published` by an agent, or without a provenance link. */
function ruleReleasePublished(ctx) {
  const failures = [];
  for (const entry of ctx.entries) {
    const r = entry.record;
    if (r?.event !== "release_published") continue;
    if (!isPerson(r)) failures.push(at(entry, "release_published must be made by a person (a releaser), not an agent"));
    const provenance = r.release && typeof r.release === "object" ? r.release.provenance : null;
    if (!nonEmpty(provenance)) failures.push(at(entry, "release_published has no provenance link (release.provenance)"));
  }
  return failures;
}

/** A `reimbursement_claimed` without `usage_export_ref`, or claiming more than the remaining budget. */
function ruleReimbursementClaim(ctx) {
  const failures = [];
  walk(ctx, {
    before(entry, state) {
      const r = entry.record;
      if (r.event !== "reimbursement_claimed") return;
      if (!nonEmpty(r.usage_export_ref)) failures.push(at(entry, "reimbursement_claimed has no usage_export_ref"));
      const brief = briefOf(state, r);
      if (!brief) {
        failures.push(at(entry, "reimbursement_claimed names no known brief"));
        return;
      }
      const claimE4 = usdToE4(r.amount_usd);
      // The remaining budget already nets out every recorded run cost, own-compute
      // runs included. Earlier claims use it up only where they go beyond the
      // own-compute costs already recorded, so a claim for a recorded run is not
      // counted twice, and repeated claims still cannot add up past max_usd.
      const claimedE4 = brief.reimbursementClaims.reduce((sum, c) => sum + c.e4, 0);
      const excessE4 = Math.max(0, claimedE4 - briefCostBreakdown(brief).ownComputeE4);
      const remainingE4 = usdToE4(remainingBudgetUsd(brief)) - excessE4;
      const earlier = claimedE4 ? ` after earlier claims of $${usd(claimedE4)}` : "";
      if (claimE4 === null) failures.push(at(entry, "reimbursement_claimed has no amount_usd"));
      else if (claimE4 > remainingE4) failures.push(at(entry, `reimbursement_claimed $${usd(claimE4)} is more than ${brief.id}'s remaining budget of $${usd(remainingE4)}${earlier}`));
    },
  });
  return failures;
}

/** A `payout` or `reimbursement_paid` to the steward, a related party of the steward, or an agent. */
function rulePayee(ctx) {
  const failures = [];
  walk(ctx, {
    before(entry, state) {
      const r = entry.record;
      if (r.event !== "payout" && r.event !== "reimbursement_paid") return;
      const payee = r.payee;
      if (!nonEmpty(payee)) {
        failures.push(at(entry, `${r.event} has no payee`));
        return;
      }
      if (stewardHandles(state).has(lower(payee))) failures.push(at(entry, `${r.event} pays ${payee}, who has acted as the steward`));
      if (ctx.relatedParties.some((p) => sameHandle(p, payee))) failures.push(at(entry, `${r.event} pays ${payee}, a related party of the steward`));
      if (agentHandles(state).has(lower(payee)) || !payee.startsWith("@")) failures.push(at(entry, `${r.event} pays ${payee}, which is not a person's @handle`));
    },
  });
  return failures;
}

/** A `value_recorded` without `value_source`. */
function ruleValueSource(ctx) {
  return ctx.entries
    .filter((entry) => entry.record?.event === "value_recorded" && !nonEmpty(entry.record.value_source))
    .map((entry) => at(entry, "value_recorded has no value_source (a source, or UNSUPPORTED)"));
}

/** A `selected` targets an outside repository that has not opted in, or opted out. */
function ruleOptIn(ctx) {
  const failures = [];
  walk(ctx, {
    before(entry, state) {
      const r = entry.record;
      if (r.event !== "selected" || typeof r.brief !== "string") return;
      const repo = repoOf(ctx, r.brief);
      if (!repo) {
        failures.push(at(entry, `selected ${r.brief}, but briefs/${r.brief}.md is missing or names no repo, so its target repository cannot be checked`));
        return;
      }
      if (isControlledRepo(ctx, repo)) return;
      if (state.repos[repo] === undefined) failures.push(at(entry, `selected ${r.brief} targets outside repository ${repo}, which has no repo_opted_in record`));
      else if (state.repos[repo] !== "in") failures.push(at(entry, `selected ${r.brief} targets outside repository ${repo}, whose latest record is repo_opted_out`));
    },
  });
  return failures;
}

/** A `phase_changed` without a succession plan, two owners, and 20 qualifying persons. */
function rulePhaseChanged(ctx) {
  const failures = [];
  walk(ctx, {
    before(entry, state) {
      if (entry.record.event !== "phase_changed") return;
      for (const problem of phaseChangeProblems(entry.record, state)) failures.push(at(entry, problem));
    },
  });
  return failures;
}

export const RULES = [
  { id: "format", summary: "every line is one JSON object; LF endings; no blank lines; the file ends with a newline", check: ruleFormat },
  { id: "chain", summary: "each prev_hash is the SHA-256 of the previous line", check: ruleChain },
  { id: "record", summary: "required fields, id, at and file placement", check: ruleRecord },
  { id: "append-only", summary: "with --base, no existing line is modified, removed or reordered", check: ruleAppendOnly },
  { id: "lifecycle", summary: "brief events follow the brief spec's lifecycle table", check: ruleLifecycle },
  { id: "run-cost", summary: "run_finished has cost_usd", check: ruleRunCost },
  { id: "budget", summary: "a brief's recorded costs stay within its max_usd snapshot", check: ruleBudget },
  { id: "agent-on-behalf-of", summary: "agent records carry on_behalf_of", check: ruleAgentOnBehalfOf },
  { id: "person-only", summary: "review, merged, rejected and selected are made by persons", check: rulePersonOnly },
  { id: "merge-reviews", summary: "merged has the approving reviews its phase requires", check: ruleMergeReviews },
  { id: "reviewer-eligible", summary: "a committed reviewer is not the proposer and, in Phase 0, is a maintainer", check: ruleReviewerEligible },
  { id: "run-prompt", summary: "run_started's prompt_sha256 equals the approved prompt", check: ruleRunPrompt },
  { id: "awaiting-hold", summary: "no run or pull request while awaiting a replacement reviewer", check: ruleAwaitingHold },
  { id: "replacement-approval", summary: "a replacement's approval is by the replacement, with the first approval's prompt hash and budget", check: ruleReplacementApproval },
  { id: "resumed-state", summary: "resumed names the last state reached, after the replacement's approval", check: ruleResumedState },
  { id: "replacement-released", summary: "a replacement names replaces and is not a reviewer already released from the brief", check: ruleReplacementReleased },
  { id: "takeover-reservation", summary: "a runner run on an own-compute brief has its remaining budget reserved", check: ruleTakeoverReservation },
  { id: "selected-amount", summary: "selected reserves the max_usd snapshot (0 for own compute without reimbursement)", check: ruleSelectedAmount },
  { id: "feature-off", summary: "own_compute and funders only while their feature is on", check: ruleFeatureOff },
  { id: "phase0-refused", summary: "Phase 0 refuses votes, credits, maintenance, and value and money events until allowed", check: rulePhase0Refused },
  { id: "feature-events", summary: "money and value events only while their feature is on", check: ruleFeatureEvents },
  { id: "phase-cycle", summary: "phase 1 cycles follow a valid phase_changed; a return to phase 0 has a policy_amended reason", check: rulePhaseCycle },
  { id: "amount-format", summary: "amount_usd, max_usd, pool_gross_usd and carried_in_usd have at most 2 decimals", check: ruleAmountFormat },
  { id: "first-claim-order", summary: "first claims come before the cycle's first selection or maintenance share", check: ruleFirstClaimOrder },
  { id: "cycle-pool", summary: "cycle_opened's pool, carried claims and net pool add up", check: ruleCyclePool },
  { id: "own-compute-pool", summary: "own-compute max_usd fits the cycle's unreserved non-maintenance balance", check: ruleOwnComputePool },
  { id: "carry", summary: "briefs open at cycle_closed carry or are abandoned; carry amounts and counts", check: ruleCarry },
  { id: "reviewer-capacity", summary: "a reviewer's open briefs stay within their declared capacity", check: ruleReviewerCapacity },
  { id: "release-published", summary: "releases are made by persons with a provenance link", check: ruleReleasePublished },
  { id: "reimbursement-claim", summary: "a reimbursement claim has a usage export and fits the remaining budget", check: ruleReimbursementClaim },
  { id: "payee", summary: "no payout to the steward, its related parties or an agent", check: rulePayee },
  { id: "value-source", summary: "value_recorded has value_source", check: ruleValueSource },
  { id: "opt-in", summary: "selected briefs target this repository or an opted-in one", check: ruleOptIn },
  { id: "phase-changed", summary: "phase_changed has a succession plan, two owners and 20 qualifying persons", check: rulePhaseChanged },
];

// ---------------------------------------------------------------------------
// Git (for --base) and inputs

function splitLines(text) {
  const parts = text.split("\n");
  if (parts.at(-1) === "") parts.pop();
  return parts;
}

/** Runs git with arguments (no shell) and returns stdout. */
export function defaultGit(args, { cwd }) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
}

/** The ledger's cycle files at `base`: [{ name, lines }] in lexical order. */
export function readBaseLedger(git, dir, base) {
  const abs = resolve(dir);
  const existing = existsSync(abs) ? abs : dirname(abs);
  const cwd = realpathSync(existing);
  const top = git(["rev-parse", "--show-toplevel"], { cwd }).trim();
  const real = existsSync(abs) ? realpathSync(abs) : join(cwd, basename(abs));
  const rel = relative(realpathSync(top), real).split("\\").join("/");
  git(["rev-parse", "--verify", "--quiet", `${base}^{commit}`], { cwd });
  const listing = git(["ls-tree", "--full-tree", "--name-only", base, "--", rel ? `${rel}/` : "."], { cwd: top });
  const names = listing
    .split("\n")
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => p.split("/").at(-1))
    .filter((n) => CYCLE_FILE.test(n))
    .sort();
  return names.map((name) => ({ name, lines: splitLines(git(["show", `${base}:${rel ? `${rel}/` : ""}${name}`], { cwd: top })) }));
}

function readBriefs(briefsDir) {
  const briefs = new Map();
  if (!briefsDir || !existsSync(briefsDir)) return briefs;
  for (const name of readdirSync(briefsDir).filter((n) => /^\d{4}-\d{2}-\d{3}\.md$/.test(n)).sort()) {
    const path = join(briefsDir, name);
    const text = readFileSync(path, "utf8");
    const parsed = parseBrief(text, { path });
    const funderLine = text.split("\n").findIndex((line) => /^funder\s*:/.test(line)) + 1;
    briefs.set(name.slice(0, -3), { path, frontMatter: parsed.frontMatter, funderLine });
  }
  return briefs;
}

/** owner/name of the repository holding `dir`, from GITHUB_REPOSITORY or the origin remote. */
export function detectRepo(dir, git = defaultGit) {
  if (nonEmpty(process.env.GITHUB_REPOSITORY)) return process.env.GITHUB_REPOSITORY;
  try {
    const cwd = existsSync(dir) ? dir : dirname(resolve(dir));
    const url = git(["remote", "get-url", "origin"], { cwd }).trim();
    const m = /[/:]([^/:]+\/[^/]+?)(?:\.git)?$/.exec(url);
    if (m) return m[1];
  } catch {
    // No git or no origin: fall back below.
  }
  return DEFAULT_REPO;
}

/**
 * Runs every rule over the ledger in `dir`.
 * Options: base (git ref for the append-only comparison), maintainersPath
 * (default ../MAINTAINERS next to the ledger), briefsDir (default ../briefs),
 * repos (repositories the commons controls; default this repository),
 * relatedParties (handles of the steward's related parties), git (injected
 * runner for tests), rules (subset of RULES).
 * Returns { failures:[{rule, file, path, lineNo, message}], records, state }.
 */
export function checkLedger({ dir = "ledger", base = null, maintainersPath, briefsDir, repos, relatedParties = [], git = defaultGit, rules = RULES } = {}) {
  const root = dirname(resolve(dir));
  const mPath = maintainersPath ?? join(root, "MAINTAINERS");
  const maintainersFile = readMaintainers(mPath);
  const ledger = readLedger(dir);
  const entries = ledger.entries;
  const ctx = {
    dir,
    base,
    git,
    files: ledger.files,
    entries,
    readErrors: ledger.errors,
    chainErrors: verifyChain(entries),
    maintainers: maintainersFile.handles,
    maintainersPath: mPath,
    maintainersFound: existsSync(mPath),
    briefs: readBriefs(briefsDir ?? join(root, "briefs")),
    repos: repos ?? [detectRepo(dir, git)],
    relatedParties,
    entryById: new Map(),
    entryIndex: new Map(),
  };
  entries.forEach((entry, index) => {
    const id = entry.record?.id;
    if (typeof id === "string" && !ctx.entryById.has(id)) {
      ctx.entryById.set(id, entry);
      ctx.entryIndex.set(id, index);
    }
  });
  const state = initialState();
  for (const entry of entries) applyEntry(state, entry, { maintainers: ctx.maintainers });
  ctx.state = state;

  const failures = [];
  for (const rule of rules) {
    for (const f of rule.check(ctx)) {
      const path = f.path ?? (f.file ? join(dir, f.file) : dir);
      failures.push({ rule: rule.id, file: f.file ?? null, path, lineNo: f.lineNo ?? 0, message: f.message });
    }
  }
  return { failures, records: entries.length, state };
}

/** "ledger/2026-12.jsonl:7 [run-cost] run_finished has no cost_usd" */
export function formatFailure(f) {
  return `${f.path}:${f.lineNo} [${f.rule}] ${f.message}`;
}

export function parseArgs(argv) {
  const opts = { dir: "ledger", base: null, maintainersPath: undefined, briefsDir: undefined, repos: undefined, relatedParties: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith("--")) throw new Error(`${arg} needs a value`);
      i += 1;
      return v;
    };
    if (arg === "--dir") opts.dir = value();
    else if (arg === "--base") opts.base = value();
    else if (arg === "--maintainers") opts.maintainersPath = value();
    else if (arg === "--briefs") opts.briefsDir = value();
    else if (arg === "--repo") (opts.repos ??= []).push(value());
    else if (arg === "--related-party") opts.relatedParties.push(value());
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else throw new Error(`unknown argument ${arg}`);
  }
  return opts;
}

export function main(argv = process.argv.slice(2), { log = console.log, error = console.error } = {}) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    error(`check-ledger: ${e.message}`);
    return 2;
  }
  if (opts.help) {
    log("usage: node scripts/check-ledger.mjs [--dir ledger] [--base <git-ref>] [--maintainers MAINTAINERS] [--briefs briefs] [--repo owner/name] [--related-party @handle]");
    log("rules:");
    for (const rule of RULES) log(`  ${rule.id}: ${rule.summary}`);
    return 0;
  }
  const { failures, records } = checkLedger(opts);
  if (failures.length) {
    error(failures.map((f) => `check-ledger: ${formatFailure(f)}`).join("\n"));
    error(`check-ledger: ${failures.length} failure(s) in ${records} record(s)`);
    return 1;
  }
  log(`check-ledger: clean (${records} record(s)${opts.base ? `, append-only against ${opts.base}` : ""})`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
