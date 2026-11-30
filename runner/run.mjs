// `run <brief-id>`: run one selected brief on Claude Managed Agents.
//
// The planning functions at the top are pure: preconditions from the ledger
// replay, budget and margin maths in integer units, records, commit messages
// and pull request bodies. `runBrief` drives the side effects through injected
// adapters (git, gh, the Anthropic client, the Keychain), so tests run the
// whole flow with fakes.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir as osTmpdir } from "node:os";
import { join } from "node:path";
import { parseBrief, promptSha256, promptText, validateBriefShape } from "../lib/brief.mjs";
import {
  CYCLE_FILE,
  RUNNER_HANDLE,
  appendRecords,
  buildRecords,
  formatAt,
  parseCycleFile,
  remainingBudgetUsd,
  replay,
  sameHandle,
  unspentReservation,
  usdToE4,
  verifyChain,
  briefCostBreakdown,
} from "../lib/ledger.mjs";
import { parseMaintainers } from "../lib/maintainers.mjs";
import { COMMIT_EMAIL } from "./git.mjs";
import { REDACTED, makeRedactor } from "./keys.mjs";
import {
  MODEL,
  OUTPUT_PATCH,
  OUTPUT_SUMMARY,
  agentRequest,
  createManagedAgents,
  environmentRequest,
  initialMessageText,
  listCostCents,
  loadAgentText,
  sessionRequest,
} from "./managed-agents.mjs";
import { DEFAULT_MAX_PATCH_BYTES, neutralizeForGitHub, numstatReasons, stagedPathReasons, validatePatch } from "./patch.mjs";

/** States a runner run may start from (brief spec section 4). */
export const RUNNABLE_STATES = ["selected", "run_finished", "returned"];
/** Default margin: the larger of $1.50 and 10% of what is left (one model request can cross the cap). */
export const MIN_MARGIN_E4 = 15000;
/** The run must have more than $0.50 to spend after the margin. */
export const MIN_SPEND_E4 = 5000;
export const DEFAULT_TIMEOUT_MINUTES = 120;

export class RefusalError extends Error {
  constructor(reasons) {
    super(`The runner refuses to start:\n${reasons.map((r) => `- ${r}`).join("\n")}`);
    this.reasons = reasons;
  }
}

// ---------------------------------------------------------------------------
// Pure planning

const fmtUsd = (e4) => `$${(e4 / 10000).toFixed(2)}`;

/**
 * Budget for the next run, all in ten-thousandths of a dollar (E4).
 * available = the smaller of the approved max_usd less every recorded cost and
 * the unspent reservation; margin = --margin, or the larger of $1.50 and 10% of
 * available; cap = available - margin, refused when it is $0.50 or less.
 * capCents rounds down.
 */
export function budgetPlan(brief, { marginUsd = null } = {}) {
  const remainingE4 = Math.round(remainingBudgetUsd(brief) * 10000);
  const unspentE4 = unspentReservation(brief).e4;
  const availableE4 = Math.min(remainingE4, unspentE4);
  let marginE4;
  if (marginUsd === null || marginUsd === undefined) marginE4 = Math.max(MIN_MARGIN_E4, Math.ceil(Math.max(0, availableE4) / 10));
  else {
    marginE4 = usdToE4(Number(marginUsd));
    if (marginE4 === null || marginE4 < 0) throw new Error(`--margin must be a non-negative number of dollars, found ${JSON.stringify(marginUsd)}`);
  }
  const capE4 = availableE4 - marginE4;
  const ok = capE4 > MIN_SPEND_E4;
  return {
    remainingE4,
    unspentE4,
    availableE4,
    marginE4,
    capE4,
    capCents: ok ? Math.floor(capE4 / 100) : 0,
    ok,
    reason: ok ? null : `the budget left (${fmtUsd(availableE4)}) less the safety margin (${fmtUsd(marginE4)}) is ${fmtUsd(capE4)}, not more than $0.50`,
  };
}

/**
 * Checks every precondition for a runner run. Pure: takes the replayed state
 * and the brief file's text. Returns { ok, refusals:[...], plan }.
 */
export function checkPreconditions({ briefId, state, ledgerErrors = [], briefText, commonsRepo, marginUsd = null }) {
  const refusals = [];
  const refuse = (m) => refusals.push(m);
  if (ledgerErrors.length) {
    refuse(`the ledger does not verify (${ledgerErrors.length} problem(s)), first: ${ledgerErrors[0].file}:${ledgerErrors[0].lineNo} ${ledgerErrors[0].message}`);
  }
  const brief = state.briefs[briefId];
  if (!brief) {
    refuse(`brief ${briefId} has no records in the ledger`);
    return { ok: false, refusals, plan: null };
  }
  if (brief.state === "awaiting_reviewer") {
    refuse(`brief ${briefId} is awaiting_reviewer: no run starts until a replacement reviewer approves the prompt and the steward records resumed`);
  } else if (!RUNNABLE_STATES.includes(brief.state)) {
    refuse(`brief ${briefId} is ${brief.state}; a run starts only from selected, run_finished or returned`);
  }
  if (brief.runInProgress) refuse(`brief ${briefId} has a run_started with no run_finished`);
  if (!state.cycle || state.cycle.closed) refuse("no cycle is open: a run waits for the next cycle_opened and, for a carried brief, its reservation_carried");
  else if (!brief.ownCompute && brief.reservationCycle !== state.cycle.id) {
    refuse(`brief ${briefId}'s reservation belongs to cycle ${brief.reservationCycle ?? "none"}, not the open cycle ${state.cycle.id}: record reservation_carried first`);
  }
  if (brief.ownCompute) {
    const added = brief.reservations.some((r) => r.event === "reservation_added" && r.cents > 0);
    const remainingE4 = Math.round(remainingBudgetUsd(brief) * 10000);
    if (!added || unspentReservation(brief).e4 < remainingE4) {
      refuse(`brief ${briefId} was selected for own compute: a runner takeover needs a reservation_added covering its remaining budget (${fmtUsd(Math.max(0, remainingE4))})`);
    }
  }
  if (!brief.currentReviewer) refuse(`brief ${briefId} has no committed reviewer to be accountable for the pull request`);

  // The brief file and the approved prompt.
  let parsed = null;
  let prompt = null;
  let sha = null;
  if (typeof briefText !== "string") refuse(`briefs/${briefId}.md does not exist at the pinned commit`);
  else {
    parsed = parseBrief(briefText, { path: `briefs/${briefId}.md` });
    const shapeErrors = validateBriefShape(parsed, { fundersAllowed: state.features.has("funders") });
    for (const e of shapeErrors) refuse(`briefs/${briefId}.md: ${e.message}`);
    if (parsed.frontMatter && parsed.frontMatter.id !== briefId) refuse(`briefs/${briefId}.md names id ${JSON.stringify(parsed.frontMatter.id)}`);
    prompt = promptText(briefText);
    sha = promptSha256(briefText);
    if (sha === null) refuse(`briefs/${briefId}.md has no ## Prompt section`);
    else if (!brief.approvedSha) refuse(`brief ${briefId} has no prompt_approved record`);
    else {
      if (sha !== brief.approvedSha) refuse(`the Prompt's SHA-256 (${sha}) differs from the latest prompt_approved (${brief.approvedSha})`);
      if (brief.firstApprovedSha && sha !== brief.firstApprovedSha) refuse(`the Prompt's SHA-256 (${sha}) differs from the first approval (${brief.firstApprovedSha})`);
    }
  }

  // Where it may run.
  const repo = parsed?.frontMatter?.repo ?? null;
  const isCommons = typeof repo === "string" && typeof commonsRepo === "string" && repo.toLowerCase() === commonsRepo.toLowerCase();
  if (typeof repo === "string" && !isCommons && state.repos[repo] !== "in") {
    refuse(`brief ${briefId} targets ${repo}, which is neither this repository (${commonsRepo}) nor opted in (repo_opted_in)`);
  }

  // Runs and budget.
  if (typeof brief.maxRuns !== "number" || typeof brief.maxUsd !== "number") refuse(`brief ${briefId} has no max_usd/max_runs snapshot from prompt_approved`);
  else if (brief.runs >= brief.maxRuns) refuse(`brief ${briefId} has used ${brief.runs} of ${brief.maxRuns} runs (max_runs)`);
  let budget = null;
  if (typeof brief.maxUsd === "number") {
    budget = budgetPlan(brief, { marginUsd });
    if (!budget.ok) refuse(`brief ${briefId}: ${budget.reason}`);
  }

  const plan = {
    briefId,
    runNumber: brief.runs + 1,
    onBehalfOf: brief.selectedBy,
    reviewer: brief.currentReviewer,
    promptSha: sha,
    prompt,
    title: parsed?.frontMatter?.title ?? null,
    repo,
    isCommons,
    budget,
    costSoFar: briefCostBreakdown(brief),
  };
  if (!plan.onBehalfOf) refuse(`brief ${briefId} has no selected record naming who selected it (on_behalf_of)`);
  return { ok: refusals.length === 0, refusals, plan };
}

export function ledgerBranchName(briefId, n) {
  return `ledger/${briefId}-run-${n}`;
}
export function workBranchName(briefId, n) {
  return `brief/${briefId}-run-${n}`;
}

function agentActor(onBehalfOf) {
  return { kind: "agent", handle: RUNNER_HANDLE, role: "runner", on_behalf_of: onBehalfOf };
}

export function runStartedRecord(plan) {
  return { brief: plan.briefId, event: "run_started", actor: agentActor(plan.onBehalfOf), prompt_sha256: plan.promptSha, model: MODEL, own_compute: false };
}

/** cents (integer) -> USD number with at most two decimals. */
export function centsToCostUsd(cents) {
  return Math.round(cents) / 100;
}

export function runFinishedRecord(plan, costCents) {
  return { brief: plan.briefId, event: "run_finished", actor: agentActor(plan.onBehalfOf), cost_usd: centsToCostUsd(costCents), own_compute: false };
}

export function prOpenedRecord(plan, url) {
  return { brief: plan.briefId, event: "pr_opened", actor: agentActor(plan.onBehalfOf), pr: url };
}

export function signOffTrailers(onBehalfOf) {
  return [`Signed-off-by: ${RUNNER_HANDLE} on behalf of ${onBehalfOf} <${COMMIT_EMAIL}>`, "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"];
}

export function ledgerCommitMessage(plan, event) {
  return [`ledger: ${plan.briefId} run ${plan.runNumber} ${event.replace(/^run_/, "").replace("pr_opened", "pull request opened")}`, "", `Appends ${event} for brief ${plan.briefId}.`, "", ...signOffTrailers(plan.onBehalfOf)].join("\n") + "\n";
}

export function workCommitMessage(plan) {
  const title = String(plan.title ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
  return [
    `brief ${plan.briefId} run ${plan.runNumber}: ${title}`,
    "",
    "An agent wrote this change, from the brief's approved prompt",
    `(sha256 ${plan.promptSha}). A person reviews it before any merge.`,
    "",
    ...signOffTrailers(plan.onBehalfOf),
  ].join("\n") + "\n";
}

const usd2 = (cents) => `$${(cents / 100).toFixed(2)}`;

/** The ledger PR's body for the run's current status. */
export function ledgerPrBody(s) {
  const lines = [
    `Run ${s.runNumber} of brief ${s.briefId}, by ${RUNNER_HANDLE} on behalf of ${s.onBehalfOf}.`,
    "",
    `- Brief: ${s.briefUrl}`,
    `- Target: ${s.targetRepo} at ${s.pinnedSha} (origin/${s.targetBase} when the run started)`,
    `- Approved prompt sha256: \`${s.promptSha}\``,
    `- Session budget: ${usd2(s.capCents)} (remaining budget less a safety margin of ${fmtUsd(s.marginE4)})`,
    `- ${BOUND_LABEL}: ${usd2(s.boundCents ?? s.capCents)} (the session budget plus the margin)`,
    "",
    "Records on this branch:",
    ...s.records.map((r) => `- \`${r.id}\` ${r.event}`),
    "",
  ];
  const sessionIds = s.sessionIds ?? {};
  if (Object.values(sessionIds).some(Boolean)) {
    lines.push(`${SESSION_IDS_HEADING} (\`node runner/cli.mjs run ${s.briefId} --finish\` reads them if the runner stopped before run_finished):`);
    for (const [key, label] of SESSION_ID_LABELS) if (sessionIds[key]) lines.push(`- ${label}: \`${sessionIds[key]}\``);
    lines.push("");
  }
  if (s.phase === "started") lines.push("Status: the run is in progress.");
  if (s.costCents !== undefined && s.costCents !== null) lines.push(`Metered cost: ${usd2(s.costCents)} (session list cost)${s.costNote ? `; ${s.costNote}` : ""}.`);
  if (s.overrun) lines.push(`**Over budget:** ${s.overrun}`);
  if (s.stopReason) lines.push(`The session stopped with \`${s.stopReason}\`.`);
  if (s.workPr) lines.push(`Work pull request: ${s.workPr}`);
  if (s.noPrReason) lines.push(`No work pull request: ${neutralizeForGitHub(s.noPrReason)}`);
  // Rejection reasons and failures quote patch paths and git's output, which the
  // agent controls: neutralize them so they cannot mention people or close issues.
  if (s.patchReasons?.length) lines.push("", "Why the patch was rejected:", ...s.patchReasons.map((r) => `- ${neutralizeForGitHub(r).replace(/\n/g, " ")}`));
  if (s.failure) lines.push("", `The run failed after run_started: ${neutralizeForGitHub(s.failure)}`, "run_finished records the cost read from the session before the runner stopped.");
  lines.push("", "The runner never merges. Record ids may change if `node runner/cli.mjs ledger rebase` is needed after main moves.");
  return `${lines.join("\n")}\n`;
}

export const BOUND_LABEL = "Upper bound on this run's cost";
export const SESSION_IDS_HEADING = "Session objects";
export const SESSION_ID_LABELS = [
  ["sessionId", "Session"],
  ["agentId", "Agent"],
  ["environmentId", "Environment"],
  ["fileId", "Uploaded file"],
];

/** Reads the session object ids and the cost bound back from a ledger PR body. */
export function parseLedgerPrBody(body) {
  const text = String(body ?? "");
  const ids = {};
  for (const [key, label] of SESSION_ID_LABELS) {
    const m = new RegExp(`^- ${label}: \`([A-Za-z0-9_-]+)\`$`, "m").exec(text);
    ids[key] = m ? m[1] : null;
  }
  const bound = new RegExp(`^- ${BOUND_LABEL}: \\$(\\d+)\\.(\\d{2})`, "m").exec(text);
  return { ids, boundCents: bound ? Number(bound[1]) * 100 + Number(bound[2]) : null };
}

/** The work PR's body (brief spec section 7 and 9). */
export function workPrBody(s) {
  const summary = s.summary ? neutralizeForGitHub(s.summary) : null;
  const lines = [
    "An agent wrote this pull request.",
    "",
    `- Brief: [${s.briefId}](${s.briefUrl})`,
    `- Approved prompt sha256: \`${s.promptSha}\``,
    `- Run records: ${s.recordIds.map((id) => `\`${id}\``).join(", ")} (ledger pull request: ${s.ledgerPr}; the ids change if that pull request is rebased onto a newer main)`,
    `- Pinned commit: ${s.pinnedSha}`,
    `- Metered cost of this run: ${usd2(s.costCents)} (session list cost)`,
    `- Accountable reviewer: ${s.reviewer} (the latest reviewer_committed in the ledger)`,
    `- Runner: ${RUNNER_HANDLE} on behalf of ${s.onBehalfOf}, model ${MODEL}`,
    "",
    "The commit carries the runner's sign-off. The runner never merges; a person reviews and decides.",
  ];
  if (summary) {
    lines.push("", "<details><summary>The agent's summary (agent-written; mentions and links neutralized)</summary>", "", "~~~text", summary, "~~~", "", "</details>");
  }
  return `${lines.join("\n")}\n`;
}

/**
 * The cost to record when the real one cannot be read: the session budget plus
 * the safety margin, in cents, rounded down. This is the budget available when
 * the run started, so recording it never takes a brief past its max_usd. It is
 * not a hard ceiling on what a run can cost: the one request that crosses the
 * cap can cost more than the margin (see overrunNote).
 */
export function costBoundCents(budget) {
  return Math.max(0, Math.floor((budget.capE4 + budget.marginE4) / 100));
}

/**
 * The cost to record in run_finished. Read from the settled session, retried a
 * few times; failing that, from the last session.usage event, but only when the
 * session stopped with budget_reached (the usage event just before that idle is
 * final; any other usage event is a periodic snapshot and may be too low);
 * failing that, the upper bound, never 0, when a session existed: a 0 would
 * hand the next run the whole budget again. 0 only when no session was created.
 * Returns { cents, note }.
 */
export async function readRunCost({ agents, sessionId, settled = true, stopReason = null, lastUsageCents = null, boundCents, attempts = 3, sleep = async () => {}, retryMs = 2000, log = () => {} }) {
  if (!sessionId) return { cents: 0, note: null };
  let cents = null;
  if (agents && settled) {
    for (let i = 0; i < attempts && cents === null; i += 1) {
      if (i > 0) await sleep(retryMs);
      try {
        cents = await agents.sessionCostCents(sessionId);
      } catch (error) {
        log(`could not read the session's cost: ${error.message ?? error}`);
      }
    }
    if (cents === null && lastUsageCents !== null && stopReason === "budget_reached") {
      return { cents: lastUsageCents, note: "read from the session.usage event that came just before the budget_reached stop, because the session could not be read" };
    }
  }
  if (cents !== null) return { cents, note: null };
  const why = settled ? "the session's cost could not be read" : "the session did not stop, so its cost could still grow";
  return { cents: boundCents, note: `${why}; recorded the upper bound (session budget plus margin) so no later run gets this budget again; \`reconcile --record\` records the difference from the usage export` };
}

/**
 * When a run's recorded cost is more than the budget available when it started
 * (the brief's max_usd less earlier costs, or its unspent reservation), the
 * text the ledger pull request carries; null otherwise. The cost is still
 * recorded as read: the ledger check then fails on the brief's costs, and the
 * steward decides how to resolve it (runner/README.md, "When a run goes over").
 */
export function overrunNote({ costCents, availableE4 }) {
  if (costCents === null || costCents === undefined) return null;
  const overE4 = costCents * 100 - availableE4;
  if (overE4 <= 0) return null;
  return `this run cost ${usd2(costCents)}, ${fmtUsd(overE4)} more than the ${fmtUsd(availableE4)} the brief had left when it started, so the brief's recorded costs now exceed its max_usd and the ledger check fails on this pull request. The one request that crossed the session budget cost more than the safety margin. The cost is recorded as metered. The steward decides what happens next (runner/README.md, "When a run goes over"); the runner does not start this brief again.`;
}

// ---------------------------------------------------------------------------
// Reading the ledger at a git ref

export async function readLedgerAtRef(git, { cwd, ref, dir = "ledger" }) {
  const names = (await git.listTree({ cwd, ref, dir })).filter((n) => CYCLE_FILE.test(n)).sort();
  const files = [];
  const errors = [];
  for (const name of names) {
    const parsed = parseCycleFile(name, (await git.showFile({ cwd, ref, path: `${dir}/${name}` })) ?? "");
    files.push(parsed);
    errors.push(...parsed.errors);
  }
  const entries = files.flatMap((f) => f.lines);
  return { entries, errors: [...errors, ...verifyChain(entries)] };
}

// ---------------------------------------------------------------------------
// The run flow

/**
 * Runs one brief. `deps`:
 *   git, gh                    adapters (runner/git.mjs, runner/github.mjs)
 *   readRunKey(briefId, {fromEnv}) -> key   (runner/keys.mjs)
 *   createClient(key) -> Anthropic client
 *   createAgents(client)       defaults to createManagedAgents
 *   now() -> Date, log(line), tmpdir() -> path, agentText {system, preamble}
 * Returns { outcome, ... }; throws RefusalError when a precondition fails.
 */
export async function runBrief(options, deps) {
  const {
    briefId,
    cwd = process.cwd(),
    dryRun = false,
    keyFromEnv = false,
    marginUsd = null,
    base = "main",
    targetDir = null,
    targetBase = "main",
    timeoutMs = DEFAULT_TIMEOUT_MINUTES * 60 * 1000,
    maxPatchBytes = DEFAULT_MAX_PATCH_BYTES,
    fetch = true,
  } = options;
  const { git, gh } = deps;
  const now = deps.now ?? (() => new Date());
  const redact = makeRedactor();
  const log = (line) => (deps.log ?? ((l) => process.stderr.write(`${l}\n`)))(redact(line));
  const tmpRoot = deps.tmpdir ? deps.tmpdir() : osTmpdir();
  const agentText = deps.agentText ?? loadAgentText();

  // Read everything at origin/<base>: the ledger branch starts there.
  if (fetch) await git.fetch({ cwd });
  const commonsRepo = await git.remoteRepo({ cwd });
  const commonsSha = await git.revParse({ cwd, ref: `origin/${base}` });
  const ledger = await readLedgerAtRef(git, { cwd, ref: commonsSha });
  const maintainers = parseMaintainers((await git.showFile({ cwd, ref: commonsSha, path: "MAINTAINERS" })) ?? "");
  const state = replay(ledger.entries, { maintainers });
  const briefText = await git.showFile({ cwd, ref: commonsSha, path: `briefs/${briefId}.md` });
  const pre = checkPreconditions({ briefId, state, ledgerErrors: ledger.errors, briefText, commonsRepo, marginUsd });
  const plan = pre.plan;

  // The target repository and the pinned commit.
  let targetCwd = cwd;
  if (plan && plan.repo && !plan.isCommons) {
    if (!targetDir) pre.refusals.push(`brief ${briefId} targets ${plan.repo}: pass --target-dir with a local clone of it`);
    else {
      targetCwd = targetDir;
      const targetRemote = await git.remoteRepo({ cwd: targetDir });
      if (!targetRemote || targetRemote.toLowerCase() !== plan.repo.toLowerCase()) pre.refusals.push(`--target-dir's origin is ${targetRemote}, not ${plan.repo}`);
    }
  }
  const ledgerBranch = plan ? ledgerBranchName(briefId, plan.runNumber) : null;
  const workBranch = plan ? workBranchName(briefId, plan.runNumber) : null;
  if (plan) {
    if (!fetch) log(`--no-fetch: not checking origin for an existing ${ledgerBranch}`);
    else if (await git.remoteBranchExists({ cwd, branch: ledgerBranch })) pre.refusals.push(`${ledgerBranch} already exists on origin: an earlier attempt at run ${plan.runNumber} is not merged; merge or close its ledger pull request first`);
    if (await git.localBranchExists({ cwd, branch: ledgerBranch })) pre.refusals.push(`a local branch ${ledgerBranch} exists; delete it before retrying`);
    if (await git.localBranchExists({ cwd: targetCwd, branch: workBranch })) pre.refusals.push(`a local branch ${workBranch} exists; delete it before retrying`);
    if (fetch && (await git.remoteBranchExists({ cwd: targetCwd, branch: workBranch }))) {
      pre.refusals.push(`${workBranch} already exists on origin${plan.isCommons ? "" : ` of ${plan.repo}`}: an earlier attempt pushed it; delete it there before retrying, or the push after the paid session would fail`);
    }
  }
  const lastAt = ledger.entries.map((e) => e.record?.at).filter((at) => typeof at === "string").sort().at(-1);
  if (lastAt && formatAt(now()) < lastAt) pre.refusals.push(`this computer's clock (${formatAt(now())}) is earlier than the ledger's last record (${lastAt})`);
  if (pre.refusals.length) throw new RefusalError(pre.refusals);

  if (!plan.isCommons && fetch) await git.fetch({ cwd: targetCwd });
  const pinnedSha = plan.isCommons ? commonsSha : await git.revParse({ cwd: targetCwd, ref: `origin/${targetBase}` });
  const briefUrl = `https://github.com/${commonsRepo}/blob/${commonsSha}/briefs/${briefId}.md`;
  const { budget } = plan;

  const key = await deps.readRunKey(briefId, { fromEnv: keyFromEnv });
  redact.add(key);

  const runStarted = runStartedRecord(plan);
  const message = initialMessageText({ preamble: agentText.preamble, prompt: plan.prompt });
  const names = { name: `commons-runner ${briefId} run ${plan.runNumber}` };
  const metadata = { brief: briefId, run: String(plan.runNumber), ledger_branch: ledgerBranch };

  const status = {
    briefId,
    runNumber: plan.runNumber,
    onBehalfOf: plan.onBehalfOf,
    briefUrl,
    targetRepo: plan.repo,
    targetBase,
    pinnedSha,
    promptSha: plan.promptSha,
    capCents: budget.capCents,
    marginE4: budget.marginE4,
    boundCents: costBoundCents(budget),
    records: [],
    phase: "started",
  };

  log(`brief ${briefId} run ${plan.runNumber}: ${plan.repo} at ${pinnedSha}; session budget ${usd2(budget.capCents)} (available ${fmtUsd(budget.availableE4)}, margin ${fmtUsd(budget.marginE4)})`);

  const work = mkdtempSync(join(tmpRoot, `commons-runner-${briefId}-run-${plan.runNumber}-`));
  const tarball = join(work, "repo.tar.gz");
  try {
    if (dryRun) {
      await git.archive({ cwd: targetCwd, ref: pinnedSha, out: tarball });
      const tarBytes = readFileSync(tarball).length;
      const [built] = buildRecords(ledger.entries, [runStarted], { now: now() });
      const preview = {
        dryRun: true,
        ledgerBranch,
        workBranch,
        record: built.line,
        file: `ledger/${built.file}`,
        client: { apiKey: REDACTED, keySource: keyFromEnv ? "ANTHROPIC_API_KEY" : `Keychain anthropic-commons-${briefId}` },
        upload: { filename: "repo.tar.gz", bytes: tarBytes },
        environment: environmentRequest(names),
        agent: { ...agentRequest({ ...names, system: agentText.system, metadata }), system: `[${agentText.system.length} characters from runner/agent-system.md]` },
        session: sessionRequest({ agentId: "<agent id>", agentVersion: 1, environmentId: "<environment id>", fileId: "<uploaded file id>", capCents: budget.capCents, title: `commons ${briefId} run ${plan.runNumber}`, metadata }),
        userMessage: message,
      };
      log(JSON.stringify(preview, null, 2));
      return { outcome: "dry_run", plan, preview };
    }

    // (1) Ledger branch with run_started, pushed, and the ledger PR.
    const ledgerWt = join(work, "ledger-worktree");
    await git.worktreeAdd({ cwd, path: ledgerWt, branch: ledgerBranch, base: commonsSha });
    try {
      const appendAndPush = async (partial) => {
        const [rec] = appendRecords(join(ledgerWt, "ledger"), [partial], { now: now() });
        await git.commit({ cwd: ledgerWt, paths: ["ledger"], message: ledgerCommitMessage(plan, partial.event) });
        await git.push({ cwd: ledgerWt, branch: ledgerBranch });
        status.records.push({ id: rec.record.id, event: rec.record.event });
        log(`appended ${rec.record.event} ${rec.record.id} to ${ledgerBranch}`);
        return rec;
      };
      const started = await appendAndPush(runStarted);
      const ledgerPr = await gh.createPr({ repo: commonsRepo, base, head: ledgerBranch, title: `ledger: ${briefId} run ${plan.runNumber} started`, body: ledgerPrBody(status), cwd });
      status.ledgerPr = ledgerPr;
      log(`ledger pull request: ${ledgerPr}`);

      // (2)-(4) The session.
      const ids = { fileId: null, environmentId: null, agentId: null, sessionId: null };
      status.sessionIds = ids;
      let agents = null;
      let failure = null;
      let runResult = null;
      let lastUsageCents = null;
      let outputs = { patch: null, summary: null };
      try {
        await git.archive({ cwd: targetCwd, ref: pinnedSha, out: tarball });
        const client = await deps.createClient(key);
        agents = (deps.createAgents ?? createManagedAgents)(client, { log, sleep: deps.sleep });
        ids.fileId = await agents.uploadTarball(readFileSync(tarball));
        ids.environmentId = (await agents.createEnvironment(environmentRequest(names))).id;
        const agent = await agents.createAgent(agentRequest({ ...names, system: agentText.system, metadata }));
        ids.agentId = agent.id;
        const session = await agents.createSession(
          sessionRequest({ agentId: agent.id, agentVersion: agent.version, environmentId: ids.environmentId, fileId: ids.fileId, capCents: budget.capCents, title: `commons ${briefId} run ${plan.runNumber}`, metadata }),
        );
        ids.sessionId = session.id;
        log(`session ${session.id} created`);
        // Name the session's objects in the ledger PR now, so `run --finish` can
        // record the cost and clean up if this process dies before run_finished.
        try {
          await gh.editPrBody({ url: ledgerPr, body: ledgerPrBody(status), cwd });
        } catch (error) {
          log(`could not name the session in the ledger pull request: ${redact(error)}`);
        }
        runResult = await agents.runToIdle(session.id, message, {
          timeoutMs,
          onEvent: (event) => {
            if (event.type === "session.usage") lastUsageCents = listCostCents(event.usage) ?? lastUsageCents;
            if (event.type === "agent.tool_use") log(`tool ${event.name ?? ""}${event.evaluated_permission && event.evaluated_permission !== "allow" ? ` (${event.evaluated_permission})` : ""}`);
            if (event.type === "session.error") log(`session error: ${event.error?.type ?? "unknown"}`);
          },
        });
        status.stopReason = runResult.timedOut ? "timeout" : runResult.terminated ? "terminated" : runResult.stopReason ?? "unsettled";
        log(`session stopped: ${status.stopReason}`);
        if (status.stopReason === "end_turn") {
          const files = await agents.listOutputs(session.id);
          const byName = (name) => files.find((f) => f.filename === name || f.filename?.endsWith(`/${name}`));
          const patchFile = byName(OUTPUT_PATCH);
          const summaryFile = byName(OUTPUT_SUMMARY);
          if (patchFile) outputs.patch = await agents.downloadText(patchFile.id);
          if (summaryFile) outputs.summary = await agents.downloadText(summaryFile.id);
        }
      } catch (error) {
        failure = redact(error);
        log(`run failed: ${failure}`);
      }

      // (5) run_finished with the cost so far, then clean up the session's objects.
      // A session that did not reach a final stop (an error, a timeout, a stream
      // that ended early) may still be working: interrupt it and wait until it is
      // idle before reading its cost, or the recorded cost would be too low.
      let settled = true;
      if (ids.sessionId && agents && (failure || !runResult || runResult.timedOut || (!runResult.stopReason && !runResult.terminated))) {
        try {
          settled = (await agents.settle(ids.sessionId)).settled;
        } catch (error) {
          settled = false;
          log(`could not stop the session: ${redact(error)}`);
        }
      }
      const cost = await readRunCost({
        agents,
        sessionId: ids.sessionId,
        settled,
        stopReason: runResult?.stopReason ?? null,
        lastUsageCents,
        boundCents: status.boundCents,
        sleep: deps.sleep,
        log: (l) => log(redact(l)),
      });
      const costCents = cost.cents;
      if (cost.note) status.costNote = cost.note;
      const overrun = overrunNote({ costCents, availableE4: budget.availableE4 });
      if (overrun) {
        status.overrun = overrun;
        log(`over budget: ${overrun}`);
      }
      status.costCents = costCents;
      status.phase = "finished";
      const finished = await appendAndPush(runFinishedRecord(plan, costCents));
      if (agents) {
        const cleanup = [
          ["session", ids.sessionId, (id) => agents.archiveSession(id)],
          ["agent", ids.agentId, (id) => agents.archiveAgent(id)],
          ["environment", ids.environmentId, (id) => agents.archiveEnvironment(id)],
          ["file", ids.fileId, (id) => agents.deleteFile(id)],
        ];
        for (const [what, id, fn] of cleanup) {
          if (!id) continue;
          try {
            await fn(id);
          } catch (error) {
            log(`could not ${what === "file" ? "delete" : "archive"} the ${what} ${id}: ${redact(error)}`);
          }
        }
      }

      if (failure) {
        status.failure = failure;
        await gh.editPrBody({ url: ledgerPr, body: ledgerPrBody(status), cwd });
        return { outcome: "failed", plan, ledgerPr, error: failure, costCents, records: status.records };
      }

      // (6) The patch.
      if (status.stopReason !== "end_turn") {
        status.noPrReason = `the session stopped with ${status.stopReason}, so its output is not taken as finished work`;
        await gh.editPrBody({ url: ledgerPr, body: ledgerPrBody(status), cwd });
        return { outcome: "stopped", plan, ledgerPr, stopReason: status.stopReason, costCents, records: status.records };
      }
      const check = validatePatch(outputs.patch, { maxBytes: maxPatchBytes });
      if (check.status === "none") {
        status.noPrReason = "the agent produced no patch";
        await gh.editPrBody({ url: ledgerPr, body: ledgerPrBody(status), cwd });
        return { outcome: "no_patch", plan, ledgerPr, costCents, records: status.records };
      }
      const reasons = [...check.reasons];
      const patchPath = join(work, "patch.diff");
      writeFileSync(patchPath, outputs.patch);
      const workWt = join(work, "work-worktree");
      let workWtAdded = false;
      try {
        if (!reasons.length) {
          await git.worktreeAdd({ cwd: targetCwd, path: workWt, branch: null, base: pinnedSha });
          workWtAdded = true;
          const applies = await git.applyCheck({ cwd: workWt, patchPath });
          if (!applies.ok) reasons.push(`git apply --check failed against ${pinnedSha}: ${applies.error}`);
          else {
            // git's own list of the paths it will touch: protected paths and
            // binary changes in any section, whatever the text reader saw.
            reasons.push(...numstatReasons(await git.applyNumstat({ cwd: workWt, patchPath })));
          }
        }
        if (reasons.length) {
          status.noPrReason = "the patch was rejected";
          status.patchReasons = reasons;
          await gh.editPrBody({ url: ledgerPr, body: ledgerPrBody(status), cwd });
          return { outcome: "patch_rejected", plan, ledgerPr, reasons, costCents, records: status.records };
        }
        await git.switchBranch({ cwd: workWt, branch: workBranch, create: true, base: pinnedSha });
        await git.apply({ cwd: workWt, patchPath });
        // Last check before the commit: every staged path, both sides of every
        // rename, whatever header syntax the patch used.
        const staged = stagedPathReasons(await git.stagedPaths({ cwd: workWt, base: pinnedSha }));
        if (staged.length) {
          status.noPrReason = "the patch was rejected";
          status.patchReasons = staged;
          await gh.editPrBody({ url: ledgerPr, body: ledgerPrBody(status), cwd });
          return { outcome: "patch_rejected", plan, ledgerPr, reasons: staged, costCents, records: status.records };
        }
        await git.commit({ cwd: workWt, paths: [], message: workCommitMessage(plan) });
        await git.push({ cwd: workWt, branch: workBranch });
        const workPr = await gh.createPr({
          repo: plan.repo,
          base: targetBase,
          head: workBranch,
          title: `brief ${briefId}: ${plan.title}`,
          body: workPrBody({ ...status, reviewer: plan.reviewer, recordIds: [started.record.id, finished.record.id], ledgerPr, costCents, summary: outputs.summary }),
          reviewers: [plan.reviewer],
          cwd: targetCwd,
        });
        status.workPr = workPr;
        log(`work pull request: ${workPr}`);
        // (7) pr_opened on the same ledger branch.
        await appendAndPush(prOpenedRecord(plan, workPr));
        await gh.editPrBody({ url: ledgerPr, body: ledgerPrBody(status), cwd });
        return { outcome: "pr_opened", plan, ledgerPr, workPr, costCents, records: status.records };
      } catch (error) {
        status.failure = `after run_finished: ${redact(error)}`;
        try {
          await gh.editPrBody({ url: ledgerPr, body: ledgerPrBody(status), cwd });
        } catch (inner) {
          log(`could not update the ledger pull request: ${redact(inner)}`);
        }
        return { outcome: "failed", plan, ledgerPr, error: status.failure, costCents, records: status.records };
      } finally {
        if (workWtAdded) await git.worktreeRemove({ cwd: targetCwd, path: workWt });
      }
    } finally {
      await git.worktreeRemove({ cwd, path: ledgerWt });
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Finishing a run whose runner process stopped

/**
 * `run <brief-id> --finish`: records run_finished for a run whose runner process
 * stopped (a crash, Ctrl-C, sleep, lost network) after run_started was pushed.
 * It reads the session's object ids from the run's ledger pull request,
 * interrupts the session and waits for it to stop, reads its cost (or records
 * the upper bound when the cost cannot be read), appends run_finished and
 * cleans up the session's objects. It opens no work pull request: the run's
 * output is not taken as finished work.
 *
 * Two cases: the run's ledger branch is still open on origin (run_finished goes
 * on that branch), or its ledger pull request was merged without run_finished
 * (run_finished goes on a new branch `ledger/<brief>-run-<n>-finish` and its own
 * pull request). `ledgerPr` names the pull request when gh cannot find it by
 * branch. Throws RefusalError when there is nothing to finish.
 */
export async function finishRun(options, deps) {
  const { briefId, cwd = process.cwd(), base = "main", keyFromEnv = false, fetch = true, ledgerPr: ledgerPrRef = null } = options;
  const { git, gh } = deps;
  const now = deps.now ?? (() => new Date());
  const redact = makeRedactor();
  const log = (line) => (deps.log ?? ((l) => process.stderr.write(`${l}\n`)))(redact(line));
  const tmpRoot = deps.tmpdir ? deps.tmpdir() : osTmpdir();

  if (fetch) await git.fetch({ cwd });
  const commonsRepo = await git.remoteRepo({ cwd });
  const mainSha = await git.revParse({ cwd, ref: `origin/${base}` });
  const mainLedger = await readLedgerAtRef(git, { cwd, ref: mainSha });
  const mainBrief = replay(mainLedger.entries).briefs[briefId];
  const refusals = [];
  if (mainLedger.errors.length) refusals.push(`the ledger on origin/${base} does not verify`);
  if (!mainBrief) throw new RefusalError([...refusals, `brief ${briefId} has no records in the ledger`]);

  // Where the unfinished run_started is.
  let runNumber;
  let ledgerBranch;
  let pushTo;
  let baseRef;
  let entries;
  if (mainBrief.runInProgress) {
    runNumber = mainBrief.runs;
    ledgerBranch = ledgerBranchName(briefId, runNumber);
    pushTo = `${ledgerBranch}-finish`;
    baseRef = mainSha;
    entries = mainLedger.entries;
    if (fetch && (await git.remoteBranchExists({ cwd, branch: pushTo }))) refusals.push(`${pushTo} already exists on origin: an earlier --finish is not merged yet`);
  } else {
    runNumber = mainBrief.runs + 1;
    ledgerBranch = ledgerBranchName(briefId, runNumber);
    pushTo = ledgerBranch;
    baseRef = `origin/${ledgerBranch}`;
    if (!(await git.remoteBranchExists({ cwd, branch: ledgerBranch }))) throw new RefusalError([...refusals, `brief ${briefId} has no unfinished run: no run_started without run_finished on origin/${base}, and no ${ledgerBranch} on origin`]);
    const branchLedger = await readLedgerAtRef(git, { cwd, ref: baseRef });
    if (branchLedger.errors.length) refusals.push(`the ledger on ${ledgerBranch} does not verify`);
    entries = branchLedger.entries;
  }
  const brief = replay(entries).briefs[briefId];
  if (!brief?.runInProgress) refusals.push(`run ${runNumber} of brief ${briefId} has no run_started without run_finished on ${pushTo === ledgerBranch ? ledgerBranch : `origin/${base}`}`);
  if (refusals.length) throw new RefusalError(refusals);

  const started = brief.runsStarted.at(-1);
  const plan = { briefId, runNumber, onBehalfOf: started.onBehalfOf };
  const pr = await gh.prView({ repo: commonsRepo, ref: ledgerPrRef ?? ledgerBranch, cwd });
  const { ids } = parseLedgerPrBody(pr.body);
  // The bound is the budget the run had when it started; run_started changes no cost.
  const boundCents = costBoundCents(budgetPlan(brief, { marginUsd: 0 }));
  log(`finishing run ${runNumber} of ${briefId} from ${pr.url}${ids.sessionId ? `; session ${ids.sessionId}` : "; no session id recorded"}`);

  let agents = null;
  let cost;
  if (ids.sessionId || ids.agentId || ids.environmentId || ids.fileId) {
    const key = await deps.readRunKey(briefId, { fromEnv: keyFromEnv });
    redact.add(key);
    agents = (deps.createAgents ?? createManagedAgents)(await deps.createClient(key), { log, sleep: deps.sleep });
  }
  if (ids.sessionId) {
    let settled = false;
    try {
      settled = (await agents.settle(ids.sessionId)).settled;
    } catch (error) {
      log(`could not stop the session: ${redact(error)}`);
    }
    cost = await readRunCost({ agents, sessionId: ids.sessionId, settled, boundCents, sleep: deps.sleep, log: (l) => log(redact(l)) });
  } else {
    cost = { cents: boundCents, note: "the ledger pull request names no session, so whether one ran is not known; recorded the upper bound (session budget plus margin); `reconcile --record` records the difference from the usage export" };
  }

  const work = mkdtempSync(join(tmpRoot, `commons-runner-${briefId}-finish-${runNumber}-`));
  const wt = join(work, "ledger-worktree");
  let finished;
  try {
    if (pushTo === ledgerBranch) await git.worktreeAdd({ cwd, path: wt, branch: null, base: baseRef });
    else await git.worktreeAdd({ cwd, path: wt, branch: pushTo, base: baseRef });
    try {
      [finished] = appendRecords(join(wt, "ledger"), [runFinishedRecord(plan, cost.cents)], { now: now() });
      await git.commit({ cwd: wt, paths: ["ledger"], message: ledgerCommitMessage(plan, "run_finished") });
      await git.push({ cwd: wt, branch: pushTo, from: pushTo === ledgerBranch ? "HEAD" : pushTo });
    } finally {
      await git.worktreeRemove({ cwd, path: wt });
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  log(`appended run_finished ${finished.record.id} to ${pushTo}`);

  if (agents) {
    const cleanup = [
      ["session", ids.sessionId, (id) => agents.archiveSession(id)],
      ["agent", ids.agentId, (id) => agents.archiveAgent(id)],
      ["environment", ids.environmentId, (id) => agents.archiveEnvironment(id)],
      ["file", ids.fileId, (id) => agents.deleteFile(id)],
    ];
    for (const [what, id, fn] of cleanup) {
      if (!id) continue;
      try {
        await fn(id);
      } catch (error) {
        log(`could not ${what === "file" ? "delete" : "archive"} the ${what} ${id}: ${redact(error)}`);
      }
    }
  }

  const note = [
    `Finished with \`run ${briefId} --finish\` after the runner stopped: \`${finished.record.id}\` run_finished, cost ${usd2(cost.cents)}${cost.note ? ` (${cost.note})` : ""}.`,
    "No work pull request: the run's output is not taken as finished work.",
  ].join("\n");
  let url = pr.url;
  if (pushTo === ledgerBranch) await gh.editPrBody({ url: pr.url, body: `${String(pr.body ?? "").trimEnd()}\n\n${note}\n`, cwd });
  else url = await gh.createPr({ repo: commonsRepo, base, head: pushTo, title: `ledger: ${briefId} run ${runNumber} finished`, body: `Run ${runNumber} of brief ${briefId} (ledger pull request ${pr.url}).\n\n${note}\n\nThe runner never merges.\n`, cwd });
  return { outcome: "finished", ledgerPr: url, costCents: cost.cents, record: finished.record };
}
