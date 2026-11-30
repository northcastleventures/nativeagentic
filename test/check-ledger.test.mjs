import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { appendRecords } from "../lib/ledger.mjs";
import { RULES, checkLedger, formatFailure, parseArgs, main } from "../scripts/check-ledger.mjs";
import {
  B1,
  B2,
  B3,
  MAINT2,
  MEMBER,
  OUTSIDER,
  OUTSIDE_MAINT,
  OUTSIDE_REPO,
  PROPOSER,
  RELEASER,
  REPO,
  REVIEWER,
  RUNNER,
  SHA,
  SHA2,
  STEWARD,
  approved,
  briefText,
  capacity,
  close,
  committed,
  ev,
  happy,
  materialize,
  merged,
  open,
  phase1Ledger,
  policy,
  prOpened,
  proposed,
  released,
  resumed,
  review,
  runFinished,
  runStarted,
  runToMerged,
  selected,
  timed,
  toSelected,
} from "./fixtures/check-ledger/scenarios.mjs";

const SCRIPT = fileURLToPath(new URL("../scripts/check-ledger.mjs", import.meta.url));
const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const covered = { pass: new Set(), fail: new Set() };

function setup(partials, opts = {}) {
  const fx = materialize(partials, opts);
  roots.push(fx.root);
  if (opts.mutate) opts.mutate(fx);
  return fx;
}

function check(fx, opts = {}) {
  return checkLedger({
    dir: fx.ledger,
    maintainersPath: fx.maintainers,
    briefsDir: fx.briefs,
    repos: [REPO],
    relatedParties: opts.relatedParties ?? [],
    base: opts.base ?? null,
  });
}

/** The scenario is clean for every rule; counts as the passing test for `rule`. */
function passes(rule, partials, opts = {}) {
  const result = check(setup(partials, opts), opts);
  assert.deepEqual(result.failures.map(formatFailure), []);
  covered.pass.add(rule);
  return result;
}

/** The scenario fails `rule` (other rules may fail too); returns that rule's failures. */
function fails(rule, partials, opts = {}, pattern) {
  const result = check(setup(partials, opts), opts);
  const mine = result.failures.filter((f) => f.rule === rule);
  assert.ok(mine.length > 0, `expected rule ${rule} to fail; got:\n${result.failures.map(formatFailure).join("\n") || "(clean)"}`);
  if (pattern) assert.ok(mine.some((f) => pattern.test(f.message)), `no ${rule} failure matches ${pattern}:\n${mine.map(formatFailure).join("\n")}`);
  covered.fail.add(rule);
  return mine;
}

const replace = (fx, file, from, to) => {
  const path = join(fx.ledger, file);
  const text = readFileSync(path, "utf8");
  assert.ok(text.includes(from), `fixture text not found: ${from}`);
  writeFileSync(path, text.replace(from, to));
};

const carry = (b, n, extra = {}) => ev(b, "reservation_carried", STEWARD, { amount_usd: 36.87, from_cycle: "2026-12", carries: n, reason: "Unfinished at close.", ...extra });
const carriedOpen = (month) => open(`${month}-01T00:00:00Z`, { pool_gross_usd: 200, carried_in_usd: 36.87, amount_usd: 163.13 });
/** December: B1 selected and run once (cost 3.1234), cycle closed; reservation 40 less cost = 36.87. */
const decemberOpenAtClose = () => [open(), capacity(), ...toSelected(B1), runStarted(B1), runFinished(B1), close()];

// ---------------------------------------------------------------------------

describe("checkLedger basics", () => {
  it("an empty or missing ledger is clean", () => {
    const root = mkdtempSync(join(tmpdir(), "na-check-ledger-"));
    roots.push(root);
    mkdirSync(join(root, "ledger"));
    writeFileSync(join(root, "ledger", ".gitkeep"), "");
    assert.deepEqual(checkLedger({ dir: join(root, "ledger"), repos: [REPO] }).failures, []);
    assert.deepEqual(checkLedger({ dir: join(root, "missing"), repos: [REPO] }).failures, []);
  });
  it("rule ids are unique short kebab names", () => {
    const ids = RULES.map((r) => r.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const id of ids) assert.match(id, /^[a-z0-9]+(-[a-z0-9]+)*$/);
  });
  it("failures name the rule and file:line", () => {
    const [failure] = fails("run-cost", [open(), capacity(), ...toSelected(), runStarted(), ev(B1, "run_finished", RUNNER, { own_compute: false })]);
    assert.equal(failure.file, "2026-12.jsonl");
    assert.equal(failure.lineNo, 8);
    assert.match(formatFailure(failure), /ledger\/2026-12\.jsonl:8 \[run-cost\] run_finished has no cost_usd$/);
  });
  it("parseArgs reads every option", () => {
    const opts = parseArgs(["--dir", "x", "--base", "origin/main", "--maintainers", "M", "--briefs", "b", "--repo", "a/b", "--repo", "c/d", "--related-party", "@p"]);
    assert.deepEqual(opts, { dir: "x", base: "origin/main", maintainersPath: "M", briefsDir: "b", repos: ["a/b", "c/d"], relatedParties: ["@p"] });
    assert.throws(() => parseArgs(["--dir"]), /needs a value/);
    assert.throws(() => parseArgs(["--nope"]), /unknown argument/);
  });
});

describe("format, chain, record", () => {
  it("format", () => {
    passes("format", happy());
    fails("format", happy(), { mutate: (fx) => appendFileSync(join(fx.ledger, "2026-12.jsonl"), "\n") }, /blank line/);
    fails("format", happy(), { mutate: (fx) => appendFileSync(join(fx.ledger, "2026-12.jsonl"), "not json\n") }, /not JSON/);
  });
  it("chain", () => {
    passes("chain", happy());
    const [f] = fails("chain", happy(), { mutate: (fx) => replace(fx, "2026-12.jsonl", '"reason":"Test cycle."', '"reason":"Edited."') }, /prev_hash/);
    assert.equal(f.lineNo, 2);
  });
  it("record", () => {
    passes("record", happy());
    fails("record", [open(), proposed(B1, { kind: "person", handle: "@test-proposer", role: "boss" })], {}, /actor\.role/);
    fails("record", happy(), { mutate: (fx) => replace(fx, "2026-12.jsonl", '"id":"2026-12-0001"', '"id":"2026-12-0009"') }, /does not match its place/);
  });
});

describe("append-only (--base via git)", () => {
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const repoWith = (partials) => {
    const fx = setup(partials);
    git(fx.root, "init", "-q");
    git(fx.root, "add", "-A");
    git(fx.root, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "base");
    return fx;
  };
  const tail = [runStarted(), runFinished(), prOpened(), review(), merged()];
  const head = [open(), capacity(), ...toSelected()];

  it("passes when the pull request only appends", () => {
    const fx = repoWith(head);
    appendRecords(fx.ledger, timed(tail, "2026-12-02T00:00:00Z"));
    assert.deepEqual(check(fx, { base: "HEAD" }).failures.map(formatFailure), []);
    covered.pass.add("append-only");
  });
  it("passes when the base has no ledger yet", () => {
    const fx = setup(head);
    git(fx.root, "init", "-q");
    writeFileSync(join(fx.root, "README.md"), "base\n");
    git(fx.root, "add", "README.md");
    git(fx.root, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "base");
    assert.deepEqual(check(fx, { base: "HEAD" }).failures.map(formatFailure), []);
  });
  it("fails when an existing line is modified", () => {
    const fx = repoWith(head);
    replace(fx, "2026-12.jsonl", '"reason":"Test selection."', '"reason":"Changed."');
    const failures = check(fx, { base: "HEAD" }).failures.filter((f) => f.rule === "append-only");
    assert.deepEqual(failures.map((f) => [f.file, f.lineNo]), [["2026-12.jsonl", 6]]);
    assert.match(failures[0].message, /differs from HEAD/);
    covered.fail.add("append-only");
  });
  it("fails when lines are removed or reordered", () => {
    const fx = repoWith(head);
    const path = join(fx.ledger, "2026-12.jsonl");
    const lines = readFileSync(path, "utf8").split("\n").filter(Boolean);
    writeFileSync(path, `${lines.slice(0, 4).join("\n")}\n`);
    let failures = check(fx, { base: "HEAD" }).failures.filter((f) => f.rule === "append-only");
    assert.deepEqual(failures.map((f) => f.lineNo), [5, 6]);
    assert.match(failures[0].message, /removed/);
    writeFileSync(path, `${[lines[1], lines[0], ...lines.slice(2)].join("\n")}\n`);
    failures = check(fx, { base: "HEAD" }).failures.filter((f) => f.rule === "append-only");
    assert.deepEqual(failures.map((f) => f.lineNo), [1, 2]);
  });
  it("fails when a cycle file is removed, or a new file sorts before the last one", () => {
    const fx = repoWith([...decemberOpenAtClose(), carriedOpen("2027-01"), capacity(), carry(B1, 1)]);
    const jan = join(fx.ledger, "2027-01.jsonl");
    const janText = readFileSync(jan, "utf8");
    unlinkSync(jan);
    let failures = check(fx, { base: "HEAD" }).failures.filter((f) => f.rule === "append-only");
    assert.match(failures[0].message, /2027-01\.jsonl exists at HEAD and was removed/);
    writeFileSync(jan, janText);
    writeFileSync(join(fx.ledger, "2026-11.jsonl"), readFileSync(join(fx.ledger, "2026-12.jsonl"), "utf8"));
    failures = check(fx, { base: "HEAD" }).failures.filter((f) => f.rule === "append-only");
    assert.ok(failures.some((f) => /2026-11\.jsonl sorts before 2027-01\.jsonl/.test(f.message)));
  });
  it("fails when lines are appended to a file that is not the last", () => {
    const fx = repoWith([...decemberOpenAtClose(), carriedOpen("2027-01"), capacity(), carry(B1, 1)]);
    appendFileSync(join(fx.ledger, "2026-12.jsonl"), '{"id":"2026-12-0010"}\n');
    const failures = check(fx, { base: "HEAD" }).failures.filter((f) => f.rule === "append-only");
    assert.ok(failures.some((f) => f.lineNo === 10 && /not the last cycle file/.test(f.message)));
  });
  it("fails when the base ref cannot be read", () => {
    const fx = repoWith(head);
    const failures = check(fx, { base: "no-such-ref" }).failures.filter((f) => f.rule === "append-only");
    assert.match(failures[0].message, /cannot read the ledger at base no-such-ref/);
  });
});

describe("lifecycle and run records", () => {
  it("lifecycle", () => {
    passes("lifecycle", happy());
    fails("lifecycle", [open(), capacity(), ...toSelected(), merged()], {}, /not allowed for brief 2026-12-001 in state selected/);
  });
  it("run-cost", () => {
    passes("run-cost", happy());
    fails("run-cost", [open(), capacity(), ...toSelected(), runStarted(), runFinished(B1, "3.10")], {}, /not a non-negative USD number/);
  });
  it("budget", () => {
    passes("budget", [open(), capacity(), ...toSelected(), runStarted(), runFinished(B1, 20), runStarted(), runFinished(B1, 20), prOpened(), review(), merged(B1, { amount_usd: 0 })]);
    fails("budget", [open(), capacity(), ...toSelected(), runStarted(), runFinished(B1, 20), runStarted(), runFinished(B1, 20.0001)], {}, /\$40\.0001, more than its max_usd snapshot of \$40\.0000/);
  });
  it("agent-on-behalf-of", () => {
    passes("agent-on-behalf-of", happy());
    const bare = { kind: "agent", handle: "commons-runner", role: "runner" };
    fails("agent-on-behalf-of", [open(), capacity(), ...toSelected(), ev(B1, "run_started", bare, { prompt_sha256: SHA, model: "claude-opus-5-5" })], {}, /no actor\.on_behalf_of/);
  });
  it("person-only", () => {
    passes("person-only", happy());
    const agentReviewer = { kind: "agent", handle: "commons-runner", role: "reviewer", on_behalf_of: "@palizad" };
    fails("person-only", [open(), capacity(), ...toSelected(), runStarted(), runFinished(), prOpened(), review(B1, agentReviewer)], {}, /review must be made by a person/);
    fails("person-only", [open(), capacity(), proposed(), committed(), approved(), ev(B1, "selected", RUNNER, { amount_usd: 40 })], {}, /selected must be made by a person/);
  });
  it("run-prompt", () => {
    passes("run-prompt", happy());
    fails("run-prompt", [open(), capacity(), ...toSelected(), runStarted(B1, { prompt_sha256: SHA2 })], {}, /differs from the approved/);
  });
});

describe("merges and reviewers", () => {
  it("merge-reviews, Phase 0", () => {
    passes("merge-reviews", happy());
    fails("merge-reviews", [open(), capacity(), capacity(MAINT2), ...toSelected(), runStarted(), runFinished(), prOpened(), review(B1, MAINT2), merged()], {}, /latest committed reviewer @palizad/);
    // A reviewer's later return replaces their approval.
    fails("merge-reviews", [open(), capacity(), ...toSelected(), runStarted(), runFinished(), prOpened(), review(), review(B1, REVIEWER, "return"), merged()]);
  });
  it("merge-reviews, Phase 1", () => {
    const B = "2027-01-001";
    const work = [capacity(), capacity(MAINT2), ...toSelected(B), runStarted(B), runFinished(B), prOpened(B, 99), review(B, REVIEWER)];
    passes("merge-reviews", [...phase1Ledger(), ...work, review(B, MAINT2), merged(B)]);
    fails("merge-reviews", [...phase1Ledger(), ...work, merged(B)], {}, /two approving reviews/);
    // The proposer's own approval does not count.
    const proposerReview = review(B, { kind: "person", handle: "@test-proposer", role: "member" });
    fails("merge-reviews", [...phase1Ledger(), ...work, proposerReview, merged(B)], {}, /found 1/);
  });
  it("merge-reviews ignores reviews by a released reviewer", () => {
    fails(
      "merge-reviews",
      [
        open(), capacity(), capacity(MAINT2), ...toSelected(), runStarted(), runFinished(), prOpened(), review(),
        released(B1, "pr_opened"), committed(B1, MAINT2, { replaces: "@palizad" }), approved(B1, MAINT2), resumed(B1, "pr_opened"), merged(),
      ],
      {},
      /latest committed reviewer @test-maint-2/,
    );
  });
  it("merge-reviews counts a reviewer who was released before selection and committed again", () => {
    // The lifecycle allows the re-commit (proposed -> reviewer_committed), so that reviewer's later approval counts.
    passes("merge-reviews", [
      open(), capacity(), proposed(), committed(), released(B1, "reviewer_committed"), committed(), approved(), selected(),
      runStarted(), runFinished(), prOpened(), review(), merged(),
    ]);
    // An approval written before the release does not carry over to the new commitment.
    fails(
      "merge-reviews",
      [open(), capacity(), proposed(), committed(), review(), released(B1, "reviewer_committed"), committed(), approved(), selected(), runStarted(), runFinished(), prOpened(), merged()],
      {},
      /latest committed reviewer @palizad/,
    );
  });
  it("reviewer-eligible", () => {
    const optIn = ev(null, "repo_opted_in", STEWARD, { repo: OUTSIDE_REPO, consent_ref: "https://example.invalid/consent", signer: "@test-outside-maint" });
    passes("reviewer-eligible", [open(), optIn, capacity(OUTSIDE_MAINT), proposed(B2), committed(B2, OUTSIDE_MAINT), approved(B2, OUTSIDE_MAINT), selected(B2)]);
    fails("reviewer-eligible", [open(), proposed(), committed(B1, { ...PROPOSER, role: "reviewer" })], {}, /is the proposer/);
    fails("reviewer-eligible", [open(), proposed(), committed(B1, OUTSIDER)], {}, /@test-outsider is not in MAINTAINERS/);
    // The signer of an opt-in is a maintainer of record only for that repository.
    fails("reviewer-eligible", [open(), optIn, proposed(B1), committed(B1, OUTSIDE_MAINT)]);
    fails("reviewer-eligible", happy(), { maintainers: null }, /was not found/);
  });
  it("reviewer-eligible: Phase 1 lifts the MAINTAINERS condition, not the proposer one", () => {
    passes("reviewer-eligible", [...phase1Ledger(), proposed("2027-01-001"), committed("2027-01-001", OUTSIDER)]);
    fails("reviewer-eligible", [...phase1Ledger(), proposed("2027-01-001"), committed("2027-01-001", { ...PROPOSER, role: "reviewer" })], {}, /is the proposer/);
  });
});

describe("reviewer drop-out", () => {
  const base = () => [open(), capacity(), capacity(MAINT2), ...toSelected(), released(B1, "selected")];
  const replacement = () => [committed(B1, MAINT2, { replaces: "@palizad" }), approved(B1, MAINT2)];
  const fullReplacement = () => [...base(), ...replacement(), resumed(B1, "selected"), runStarted(), runFinished(), prOpened(), review(B1, MAINT2), merged()];

  it("awaiting-hold", () => {
    passes("awaiting-hold", fullReplacement());
    fails("awaiting-hold", [...base(), runStarted()], {}, /run_started for 2026-12-001 after reviewer_released/);
    fails("awaiting-hold", [open(), capacity(), capacity(MAINT2), ...toSelected(), runStarted(), runFinished(), released(B1, "run_finished"), prOpened()], {}, /pr_opened/);
  });
  it("a run in progress at release finishes; its state is where the brief resumes", () => {
    passes("resumed-state", [
      open(), capacity(), capacity(MAINT2), ...toSelected(), runStarted(), released(B1, "running"), runFinished(),
      ...replacement(), resumed(B1, "run_finished"), prOpened(), review(B1, MAINT2), merged(),
    ]);
  });
  it("replacement-approval", () => {
    passes("replacement-approval", fullReplacement());
    fails("replacement-approval", [...base(), committed(B1, MAINT2, { replaces: "@palizad" }), approved(B1, MAINT2, SHA2)], {}, /not the first approval's/);
  });
  it("resumed-state", () => {
    passes("resumed-state", fullReplacement());
    fails("resumed-state", [...base(), ...replacement(), resumed(B1, "pr_opened")], {}, /not the last state 2026-12-001 reached \(selected\)/);
    fails("resumed-state", [...base(), committed(B1, MAINT2, { replaces: "@palizad" }), resumed(B1, "selected")], {}, /before a replacement's prompt_approved/);
  });
  it("replacement-released", () => {
    passes("replacement-released", fullReplacement());
    fails(
      "replacement-released",
      [...base(), ...replacement(), resumed(B1, "selected"), released(B1, "selected"), committed(B1, REVIEWER, { replaces: "@test-maint-2" })],
      {},
      /@palizad was already released from 2026-12-001/,
    );
  });
  it("replacement-released: leaving out replaces does not get a released reviewer back in", () => {
    // The released reviewer re-commits with no `replaces`, approves and the brief resumes.
    const back = [...base(), committed(B1, REVIEWER), approved(B1, REVIEWER), resumed(B1, "selected"), runStarted()];
    fails("replacement-released", back, {}, /@palizad was already released from 2026-12-001/);
    fails("replacement-released", back, {}, /while awaiting_reviewer has no replaces/);
    // A new reviewer must name whom they replace, too.
    fails("replacement-released", [...base(), committed(B1, MAINT2)], {}, /while awaiting_reviewer has no replaces/);
  });
  it("resumed-state: a second replacement must approve again before the brief resumes", () => {
    const maintainers = "@palizadeh  Parham  steward\n@palizad  Pierce  reviewer\n@test-maint-2  Two  reviewer\n@test-maint-3  Three  reviewer\n";
    const MAINT3 = { kind: "person", handle: "@test-maint-3", role: "reviewer" };
    // ledger-spec-r2-02: @test-maint-3 replaces @test-maint-2, who approved but was never released.
    const unreleased = [
      open(), capacity(), capacity(MAINT2), capacity(MAINT3), ...toSelected(), released(B1, "selected"),
      committed(B1, MAINT2, { replaces: "@palizad" }), approved(B1, MAINT2), committed(B1, MAINT3, { replaces: "@test-maint-2" }), resumed(B1, "selected"), runStarted(),
    ];
    fails("resumed-state", unreleased, { maintainers }, /before a replacement's prompt_approved/);
    fails("replacement-released", unreleased, { maintainers }, /replaces @test-maint-2, who has not been released/);
    fails("replacement-released", unreleased, { maintainers }, /earlier replacement @test-maint-2 is still committed/);
    // brief-spec-r2-01: a second replacement names the released reviewer, but the first is still committed.
    const second = [
      open(), capacity(), capacity(MAINT2), capacity({ ...STEWARD, role: "reviewer" }), ...toSelected(), runStarted(), runFinished(), released(B1, "run_finished"),
      committed(B1, MAINT2, { replaces: "@palizad" }), approved(B1, MAINT2), committed(B1, { ...STEWARD, role: "reviewer" }, { replaces: "@palizad" }),
      resumed(B1, "run_finished"), prOpened(), review(B1, { ...STEWARD, role: "reviewer" }), merged(),
    ];
    fails("resumed-state", second, {}, /before a replacement's prompt_approved/);
    fails("replacement-released", second, {}, /earlier replacement @test-maint-2 is still committed/);
    // The valid path: the first replacement is released, the second commits and approves, then resume.
    passes("resumed-state", [
      open(), capacity(), capacity(MAINT2), capacity(MAINT3), ...toSelected(), released(B1, "selected"),
      committed(B1, MAINT2, { replaces: "@palizad" }), approved(B1, MAINT2), released(B1, "selected", { reviewer: "@test-maint-2" }),
      committed(B1, MAINT3, { replaces: "@test-maint-2" }), approved(B1, MAINT3), resumed(B1, "selected"),
      runStarted(), runFinished(), prOpened(), review(B1, MAINT3), merged(),
    ], { maintainers });
  });
  it("replacement-approval: a replacement cannot raise the budget", () => {
    // $40 approved and reserved; the replacement's approval carries $1000 and 50 runs.
    const raised = [
      open(), capacity(), capacity(MAINT2), ...toSelected(), runStarted(), runFinished(B1, 10), released(B1, "run_finished"),
      committed(B1, MAINT2, { replaces: "@palizad" }), approved(B1, MAINT2, SHA, { max_usd: 1000, max_runs: 50 }),
      resumed(B1, "run_finished"), runStarted(), runFinished(B1, 150),
    ];
    fails("replacement-approval", raised, {}, /max_usd 1000, not the first approval's 40/);
    fails("replacement-approval", raised, {}, /max_runs 50, not the first approval's 3/);
    // The replay keeps the first approval's snapshot, so the budget rule still reads $40.
    fails("budget", raised, {}, /\$160\.0000, more than its max_usd snapshot of \$40\.0000/);
  });
  it("replacement-approval: only the replacement committed after the release approves", () => {
    for (const approver of [REVIEWER, STEWARD]) {
      // No replacement reviewer_committed: the released reviewer or the steward approves.
      const scenario = [
        open(), capacity(), ...toSelected(), runStarted(), runFinished(), released(B1, "run_finished"),
        approved(B1, approver), resumed(B1, "run_finished"), runStarted(), runFinished(), prOpened(),
      ];
      fails("replacement-approval", scenario, {}, /no replacement has recorded reviewer_committed since the latest reviewer_released/);
      fails("resumed-state", scenario, {}, /before a replacement's prompt_approved/);
    }
    // A replacement is committed, but someone else approves.
    fails("replacement-approval", [...base(), committed(B1, MAINT2, { replaces: "@palizad" }), approved(B1, STEWARD)], {}, /is by @palizadeh, not the replacement reviewer @test-maint-2/);
  });
});

describe("own compute, selection and features", () => {
  const ownSelected = (extra = {}) => [open(), policy(["own_compute"]), capacity(), ...toSelected(B1, REVIEWER, { own_compute: true, amount_usd: 0, ...extra })];
  const takeover = ev(B1, "reservation_added", STEWARD, { amount_usd: 40, reason: "The member asked the runner to take over." });

  it("takeover-reservation", () => {
    passes("takeover-reservation", [...ownSelected(), takeover, ...runToMerged()]);
    fails("takeover-reservation", [...ownSelected(), runStarted()], {}, /holds a reservation of \$0\.0000, less than its remaining budget of \$40\.0000/);
    fails("takeover-reservation", [...ownSelected(), ev(B1, "reservation_added", STEWARD, { amount_usd: 20, reason: "Partial." }), runStarted()]);
  });
  it("selected-amount", () => {
    passes("selected-amount", happy());
    passes("selected-amount", ownSelected());
    passes("selected-amount", [open(), policy(["own_compute", "reimbursement"]), capacity(), ...toSelected(B1, REVIEWER, { own_compute: true })]);
    fails("selected-amount", [open(), capacity(), ...toSelected(B1, REVIEWER, { amount_usd: 30 })], {}, /\$30\.00 differs from 2026-12-001's max_usd snapshot \$40\.00/);
    fails("selected-amount", ownSelected({ amount_usd: 40 }), {}, /must reserve 0 while reimbursement is off/);
    fails("selected-amount", [open(), capacity(), proposed(), committed(), approved(B1, REVIEWER, SHA, { max_usd: undefined }), selected()], {}, /no max_usd snapshot/);
  });
  it("feature-off", () => {
    passes("feature-off", ownSelected());
    fails("feature-off", [open(), capacity(), ...toSelected(B1, REVIEWER, { own_compute: true, amount_usd: 0 })], {}, /own_compute: true while no policy_amended record allows own_compute/);
    const [f] = fails("feature-off", happy(), { briefs: { [B1]: briefText({ id: B1, funder: "@test-funder" }) } }, /names a funder/);
    assert.match(f.path, /2026-12-001\.md$/);
    assert.equal(f.lineNo, 8);
    passes("feature-off", [open(), policy(["funders"]), capacity(), ...toSelected(), ...runToMerged()], { briefs: { [B1]: briefText({ id: B1, funder: "@test-funder" }) } });
    // A later revocation switches the feature off again.
    fails("feature-off", [...ownSelected(), policy([], { revokes: ["own_compute"] }), ev(B1, "run_started", MEMBER, { prompt_sha256: SHA, model: "claude-opus-5-5", own_compute: true })]);
  });
  it("own-compute-pool", () => {
    passes("own-compute-pool", [open(), policy(["own_compute"]), capacity(), ...toSelected(B1), ...toSelected(B3, REVIEWER, { own_compute: true, amount_usd: 0 })]);
    fails(
      "own-compute-pool",
      [open("2026-12-01T00:00:00Z", { pool_gross_usd: 50, amount_usd: 50 }), policy(["own_compute"]), capacity(), ...toSelected(B1), ...toSelected(B3, REVIEWER, { own_compute: true, amount_usd: 0 })],
      {},
      /total \$40\.00 of max_usd, more than the unreserved non-maintenance balance of \$10\.00/,
    );
  });
  it("opt-in", () => {
    const optIn = ev(null, "repo_opted_in", STEWARD, { repo: OUTSIDE_REPO, consent_ref: "https://example.invalid/consent", signer: "@test-outside-maint" });
    const optOut = ev(null, "repo_opted_out", STEWARD, { repo: OUTSIDE_REPO, consent_ref: "https://example.invalid/revocation", signer: "@test-outside-maint" });
    passes("opt-in", happy());
    passes("opt-in", [open(), optIn, capacity(), ...toSelected(B2)]);
    fails("opt-in", [open(), capacity(), ...toSelected(B2)], {}, /test-org\/outside-tool, which has no repo_opted_in record/);
    fails("opt-in", [open(), optIn, optOut, capacity(), ...toSelected(B2)], {}, /latest record is repo_opted_out/);
    fails("opt-in", [open(), capacity(), ...toSelected(B3)], { briefs: { [B3]: null } }, /briefs\/2026-12-003\.md is missing/);
  });
});

describe("phases", () => {
  it("phase0-refused", () => {
    passes("phase0-refused", [...happy(), policy(["value_records"]), ev(B1, "value_recorded", REVIEWER, { value_kind: "use note", value: "used in CI", value_source: "https://example.invalid/note" })]);
    fails("phase0-refused", [open(), ev(null, "votes_tallied", STEWARD, { votes: 4, credits: 16 })], {}, /votes_tallied is refused in Phase 0/);
    fails("phase0-refused", [open(), ev(null, "maintenance_allocated", STEWARD, { amount_usd: 60 })], {}, /maintenance_allocated/);
    fails("phase0-refused", [open(), ev(null, "credits_voided", STEWARD, { reason: "Split accounts." })], {}, /credits_voided/);
    fails("phase0-refused", [...happy(), ev(B1, "value_recorded", REVIEWER, { value_kind: "use note", value: "used", value_source: "https://example.invalid/note" })], {}, /until a policy_amended record allows value_records/);
    fails("phase0-refused", [open(), ev(null, "payment", STEWARD, { amount_usd: 1, mandate_ref: "https://example.invalid/mandate" })], {}, /payment is refused in Phase 0 until a policy_amended record allows agent_spending/);
  });
  it("feature-events (Phase 1)", () => {
    const payout = ev(null, "payout", STEWARD, { amount_usd: 10, payee: "@test-person-01", reason: "Retroactive payout." });
    passes("feature-events", [...phase1Ledger(), ev(null, "votes_tallied", STEWARD, { brief: null, votes: 4, credits: 16 }), policy(["payouts"]), payout]);
    fails("feature-events", [...phase1Ledger(), payout], {}, /payout appears while payouts is not on/);
    fails("feature-events", [...phase1Ledger(), ev(null, "refund", STEWARD, { amount_usd: 1, payee: "@test-funder" })], {}, /refunds is not on/);
  });
  it("phase-changed", () => {
    passes("phase-changed", phase1Ledger());
    const failures = fails("phase-changed", [...happy(), { event: "phase_changed", actor: STEWARD, reason: "Too early." }]);
    assert.deepEqual(failures.map((f) => f.message.split(" ").slice(0, 4).join(" ")), [
      "phase_changed has no succession_plan_ref",
      "phase_changed names 0 owner(s);",
      "phase_changed has 2 distinct",
    ]);
    fails("phase-changed", phase1Ledger({ persons: 18 }), {}, /has 19 distinct person/);
    fails("phase-changed", phase1Ledger({ phaseChanged: { owners: ["@palizadeh", "@PALIZADEH"] } }), {}, /names 1 owner/);
  });
  it("phase-changed: merges older than six cycles do not count", () => {
    const records = phase1Ledger().slice(0, -3); // drop phase_changed, cycle_closed, the phase 1 open
    for (const month of ["2027-01", "2027-02", "2027-03", "2027-04", "2027-05", "2027-06"]) records.push(close(), open(`${month}-01T00:00:00Z`));
    records.push({ event: "phase_changed", actor: STEWARD, succession_plan_ref: "https://example.invalid/plan", owners: ["@palizadeh", "@palizad"], reason: "Test." });
    fails("phase-changed", records, {}, /has 0 distinct person/);
  });
  it("phase-cycle", () => {
    passes("phase-cycle", phase1Ledger());
    passes("phase-cycle", [...phase1Ledger(), policy([], { reason: "Back to Phase 0 while the succession plan is revised." }), close(), open("2027-02-01T00:00:00Z")]);
    fails("phase-cycle", [open(), close(), open("2027-01-01T00:00:00Z", { phase: 1 })], {}, /no earlier phase_changed record that passes/);
    fails("phase-cycle", [...phase1Ledger({ persons: 5 }), ev(null, "votes_tallied", STEWARD, { votes: 1, credits: 1 })], {}, /no earlier phase_changed/);
    fails("phase-cycle", [...phase1Ledger(), close(), open("2027-02-01T00:00:00Z")], {}, /returns to phase 0 without a policy_amended record with a reason/);
  });
});

describe("cycles, carries and capacity", () => {
  it("cycle-pool", () => {
    passes("cycle-pool", happy());
    passes("cycle-pool", [...decemberOpenAtClose(), carriedOpen("2027-01"), capacity(), carry(B1, 1)]);
    fails("cycle-pool", [open("2026-12-01T00:00:00Z", { amount_usd: 150 })], {}, /amount_usd \$150\.00 is not pool_gross_usd \$200\.00 less carried_in_usd \$0\.00/);
    fails("cycle-pool", [open("2026-12-01T00:00:00Z", { carried_in_usd: 10, amount_usd: 190 })], {}, /not the sum of the first claims that follow it \(\$0\.00\)/);
    fails("cycle-pool", [open("2026-12-01T00:00:00Z", { pool_gross_usd: 10, carried_in_usd: 20, amount_usd: -10 })], {}, /is less than carried_in_usd/);
    fails("cycle-pool", [open("2026-12-01T00:00:00Z", { pool_gross_usd: undefined })], {}, /lacks pool_gross_usd/);
  });
  it("carry", () => {
    const january = [carriedOpen("2027-01"), capacity(), carry(B1, 1), ...toSelected(B3)];
    passes("carry", [...decemberOpenAtClose(), ...january]);
    passes("carry", [...decemberOpenAtClose(), open("2027-01-01T00:00:00Z"), capacity(), ev(B1, "abandoned", STEWARD, { amount_usd: 36.87, reason: "Not carried." }), ...toSelected(B3)]);
    fails("carry", [...decemberOpenAtClose(), open("2027-01-01T00:00:00Z"), capacity(), ...toSelected(B3)], {}, /2026-12-001 was open at cycle 2026-12's cycle_closed and has neither/);
    // A merge in the next cycle does not stand in for a carry.
    fails(
      "carry",
      [
        open(), capacity(), ...toSelected(B1), runStarted(B1), runFinished(B1), prOpened(B1), review(B1), close(),
        open("2027-01-01T00:00:00Z"), capacity(), merged(B1), ...toSelected(B3),
      ],
      {},
      /2026-12-001 was open at cycle 2026-12's cycle_closed and has neither/,
    );
    fails("carry", [...decemberOpenAtClose(), open("2027-01-01T00:00:00Z", { carried_in_usd: 40, amount_usd: 160 }), capacity(), carry(B1, 1, { amount_usd: 40 })], {}, /carries \$40\.00; its reservations less steward-account run costs come to \$36\.87/);
    fails("carry", [...decemberOpenAtClose(), carriedOpen("2027-01"), capacity(), carry(B1, 2)], {}, /has carries 2; this is carry 1/);
  });
  it("carry: a third carry needs a reason and a fourth is refused", () => {
    const months = ["2027-01", "2027-02", "2027-03", "2027-04"];
    const chain = (thirdReason) => {
      const records = [...decemberOpenAtClose()];
      months.forEach((month, i) => {
        if (i > 0) records.push(close());
        const n = i + 1;
        records.push(carriedOpen(month), capacity(), carry(B1, n, n === 3 ? { reason: thirdReason } : {}));
      });
      return records;
    };
    const withoutReason = chain(undefined);
    fails("carry", withoutReason, {}, /third carry of 2026-12-001 has no reason/);
    const failures = fails("carry", chain("Final carry: the replacement reviewer starts next week."), {}, /carries a 4th time/);
    assert.equal(failures.length, 1);
    passes("carry", chain("Final carry: the replacement reviewer starts next week.").slice(0, -4));
  });
  it("amount-format", () => {
    passes("amount-format", happy());
    fails("amount-format", [open(), capacity(), ...toSelected(B1, REVIEWER, { amount_usd: 40.004 })], {}, /selected amount_usd 40\.004 is not a USD number with at most 2 decimals/);
    fails("amount-format", [open(), capacity(), proposed(), committed(), approved(B1, REVIEWER, SHA, { max_usd: "40" })], {}, /max_usd "40"/);
    fails("amount-format", [open("2026-12-01T00:00:00Z", { pool_gross_usd: 200.001, amount_usd: 200.001 })], {}, /pool_gross_usd 200\.001/);
  });
  it("first-claim-order", () => {
    passes("first-claim-order", [...decemberOpenAtClose(), carriedOpen("2027-01"), capacity(), carry(B1, 1), ...toSelected(B3)]);
    // A carry recorded after the new cycle's first selection.
    fails("first-claim-order", [...decemberOpenAtClose(), carriedOpen("2027-01"), capacity(), ...toSelected(B3), carry(B1, 1)], {}, /reservation_carried for 2026-12-001 comes after/);
    // An own-compute first claim recorded after the cycle's selections still counted toward carried_in_usd before.
    const late = [
      open("2026-12-01T00:00:00Z", { carried_in_usd: 5, amount_usd: 195 }), capacity(), policy(["own_compute"]),
      ...toSelected(B1), ...toSelected(B3, REVIEWER, { own_compute: true, amount_usd: 0 }),
      ev(B3, "reservation_added", STEWARD, { amount_usd: 5, first_claim: true, reason: "Late first claim." }),
    ];
    fails("first-claim-order", late, {}, /reservation_added with first_claim for 2026-12-003 comes after/);
  });
  it("reviewer-capacity", () => {
    passes("reviewer-capacity", [open(), capacity(REVIEWER, 2), ...toSelected(B1), ...toSelected(B3)]);
    fails("reviewer-capacity", [open(), capacity(REVIEWER, 1), ...toSelected(B1), ...toSelected(B3)], {}, /@palizad has 2 open brief\(s\) in cycle 2026-12 \(2026-12-001, 2026-12-003\) with capacity 1/);
    fails("reviewer-capacity", [open(), ...toSelected(B1)], {}, /no capacity_declared this cycle/);
    fails("reviewer-capacity", [open(), capacity(REVIEWER, 4)], {}, /capacity 4 is not a whole number from 0 to 3/);
    // A carried brief counts against its reviewer in the new cycle.
    fails("reviewer-capacity", [...decemberOpenAtClose(), carriedOpen("2027-01"), capacity(REVIEWER, 1), carry(B1, 1), ...toSelected(B3)], {}, /cycle 2027-01/);
    // A replacement counts against the replacing reviewer.
    fails(
      "reviewer-capacity",
      [open(), capacity(), capacity(MAINT2, 1), ...toSelected(B3, MAINT2), ...toSelected(B1), released(B1, "selected"), committed(B1, MAINT2, { replaces: "@palizad" })],
      {},
      /@test-maint-2 has 2 open brief/,
    );
  });
});

describe("after merge and money", () => {
  it("release-published", () => {
    const release = { tag: "v0.1.0", digests: [`sha256:${SHA}`], provenance: "https://example.invalid/provenance" };
    passes("release-published", [...happy(), ev(null, "release_published", RELEASER, { release })]);
    fails("release-published", [...happy(), ev(null, "release_published", { ...RUNNER, role: "releaser" }, { release })], {}, /made by a person/);
    fails("release-published", [...happy(), ev(null, "release_published", RELEASER, { release: { tag: "v0.1.0" } })], {}, /no provenance link/);
  });
  it("reimbursement-claim", () => {
    const own = [open(), policy(["own_compute", "reimbursement"]), capacity(), ...toSelected(B1, REVIEWER, { own_compute: true })];
    const memberRun = [
      ev(B1, "run_started", MEMBER, { prompt_sha256: SHA, model: "claude-opus-5-5", own_compute: true }),
      ev(B1, "run_finished", MEMBER, { cost_usd: 5, own_compute: true }),
    ];
    const claim = (extra) => ev(B1, "reimbursement_claimed", MEMBER, { amount_usd: 5, usage_export_ref: "Usage export, key commons-2026-12-001, 2026-12-01", ...extra });
    passes("reimbursement-claim", [...own, ...memberRun, claim()]);
    fails("reimbursement-claim", [...own, ...memberRun, claim({ amount_usd: 35.01 })], {}, /\$35\.0100 is more than 2026-12-001's remaining budget of \$35\.0000/);
    fails("reimbursement-claim", [...own, ...memberRun, claim({ usage_export_ref: undefined })], {}, /no usage_export_ref/);
  });
  it("reimbursement-claim: repeated claims cannot add up past the budget", () => {
    const own = [open(), policy(["own_compute", "reimbursement"]), capacity(), ...toSelected(B1, REVIEWER, { own_compute: true })];
    const claim = (amount, ref) => ev(B1, "reimbursement_claimed", MEMBER, { amount_usd: amount, usage_export_ref: ref });
    passes("reimbursement-claim", [...own, claim(20, "x"), claim(20, "y")]);
    const [f] = fails("reimbursement-claim", [...own, claim(40, "x"), claim(40, "y")], {}, /\$40\.0000 is more than 2026-12-001's remaining budget of \$0\.0000 after earlier claims of \$40\.0000/);
    assert.equal(f.lineNo, 9);
  });
  it("reimbursement-claim: a claim for a recorded own-compute run is not counted twice", () => {
    const own = [open(), policy(["own_compute", "reimbursement"]), capacity(), ...toSelected(B1, REVIEWER, { own_compute: true })];
    const round = (cost, claimed, ref) => [
      ev(B1, "run_started", MEMBER, { prompt_sha256: SHA, model: "claude-opus-5-5", own_compute: true }),
      ev(B1, "run_finished", MEMBER, { cost_usd: cost, own_compute: true }),
      ev(B1, "reimbursement_claimed", MEMBER, { amount_usd: claimed, usage_export_ref: ref }),
    ];
    // Three $10 runs, each claimed: $30 of $40.
    passes("reimbursement-claim", [...own, ...round(10, 10, "a"), ...round(10, 10, "b"), ...round(10, 10, "c")]);
    // A claim beyond the recorded runs must fit in what is left: $10 of $40 remains.
    const three = [...own, ...round(10, 10, "a"), ...round(10, 10, "b"), ...round(10, 10, "c")];
    const extra = (amount) => ev(B1, "reimbursement_claimed", MEMBER, { amount_usd: amount, usage_export_ref: "d" });
    passes("reimbursement-claim", [...three, extra(10)]);
    fails("reimbursement-claim", [...three, extra(10.01)], {}, /\$10\.0100 is more than 2026-12-001's remaining budget of \$10\.0000/);
    // ...and once claims have gone past the recorded runs, the excess is used up too.
    fails("reimbursement-claim", [...three, extra(10), extra(0.01)], {}, /\$0\.0100 is more than 2026-12-001's remaining budget of \$0\.0000 after earlier claims of \$40\.0000/);
  });
  it("payee", () => {
    const payout = (payee) => ev(null, "payout", STEWARD, { amount_usd: 10, payee, reason: "Payout." });
    passes("payee", [...happy(), policy(["payouts", "reimbursement"]), payout("@test-proposer"), ev(null, "reimbursement_paid", STEWARD, { amount_usd: 1, payee: "@test-member" })]);
    fails("payee", [...happy(), policy(["payouts"]), payout("@PALIZADEH")], {}, /has acted as the steward/);
    fails("payee", [...happy(), policy(["payouts"]), payout("commons-runner")], {}, /not a person's @handle/);
    fails("payee", [...happy(), policy(["payouts"]), payout("@test-related")], { relatedParties: ["@test-related"] }, /related party of the steward/);
    fails("payee", [...happy(), policy(["reimbursement"]), ev(null, "reimbursement_paid", STEWARD, { amount_usd: 1 })], {}, /has no payee/);
  });
  it("value-source", () => {
    const value = (extra) => ev(B1, "value_recorded", REVIEWER, { value_kind: "downloads", value: 120, ...extra });
    passes("value-source", [...happy(), policy(["value_records"]), value({ value_source: "UNSUPPORTED" })]);
    fails("value-source", [...happy(), policy(["value_records"]), value({})], {}, /no value_source/);
  });
});

describe("CLI", () => {
  const cli = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", env: { ...process.env, GITHUB_REPOSITORY: REPO } });
  const paths = (fx) => ["--dir", fx.ledger, "--maintainers", fx.maintainers, "--briefs", fx.briefs];

  it("exits 0 on a clean ledger", () => {
    const fx = setup(happy());
    const result = cli(paths(fx));
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /check-ledger: clean \(11 record\(s\)\)/);
  });
  it("exits 1 with one line per failure naming file:line and rule", () => {
    const fx = setup([open(), capacity(), ...toSelected(), runStarted(B1, { prompt_sha256: SHA2 })]);
    const result = cli(paths(fx));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /check-ledger: .*2026-12\.jsonl:7 \[run-prompt\] run_started prompt_sha256 b{64} differs/);
    assert.match(result.stderr, /1 failure\(s\) in 7 record\(s\)/);
  });
  it("exits 2 on a bad argument and lists the rules with --help", () => {
    assert.equal(cli(["--bogus"]).status, 2);
    const help = cli(["--help"]);
    assert.equal(help.status, 0);
    for (const rule of RULES) assert.ok(help.stdout.includes(`  ${rule.id}: `), rule.id);
  });
  it("main() returns the exit code without exiting", () => {
    const fx = setup(happy());
    const out = [];
    assert.equal(main([...paths(fx), "--repo", REPO], { log: (m) => out.push(m), error: (m) => out.push(m) }), 0);
    assert.match(out.join("\n"), /clean/);
  });
});

describe("coverage", () => {
  it("every rule has a passing and a failing fixture test", () => {
    const ids = RULES.map((r) => r.id);
    assert.deepEqual(ids.filter((id) => !covered.pass.has(id)), [], "rules without a passing test");
    assert.deepEqual(ids.filter((id) => !covered.fail.has(id)), [], "rules without a failing test");
  });
});

