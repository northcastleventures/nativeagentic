import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildRecords, readLedger } from "../lib/ledger.mjs";
import { dailyFindings, openIssues, issueTitle, main, monthsBetween, previousMonth, LABEL } from "../scripts/daily-check.mjs";

const steward = { kind: "person", handle: "@palizadeh", role: "steward" };
const reviewer = { kind: "person", handle: "@palizad", role: "reviewer" };
const replacement = { kind: "person", handle: "@palizadeh", role: "reviewer" };
const runner = { kind: "agent", handle: "commons-runner", role: "runner", on_behalf_of: "@palizadeh" };
const SHA = "b".repeat(64);
const B = "2026-12-001";
const fixtureLedger = fileURLToPath(new URL("./fixtures/daily/ledger/", import.meta.url));

/** In-memory ledger entries from partial records. */
function ledger(partials) {
  return buildRecords([], partials).map((r) => ({ text: r.line, record: r.record, hash: r.hash, file: r.file, lineNo: r.lineNo }));
}

const cycle = (month, pool = 200, at = `${month}-01T13:00:00Z`) => ({
  at,
  event: "cycle_opened",
  actor: steward,
  phase: 0,
  pool_gross_usd: pool,
  carried_in_usd: 0,
  amount_usd: pool,
  reason: "Test cycle.",
});
const closed = (at) => ({ at, event: "cycle_closed", actor: steward });

/** Brief B from proposed to pr_opened (PR opened 2026-12-02T09:45:00Z). */
const toPr = () => [
  { at: "2026-11-28T10:00:00Z", brief: B, event: "proposed", actor: { kind: "person", handle: "@test-proposer", role: "proposer" } },
  cycle("2026-12"),
  { at: "2026-12-01T13:05:00Z", event: "capacity_declared", actor: reviewer, reviewer: "@palizad", capacity: 3 },
  { at: "2026-12-01T13:10:00Z", brief: B, event: "reviewer_committed", actor: reviewer },
  { at: "2026-12-01T13:20:00Z", brief: B, event: "prompt_approved", actor: reviewer, prompt_sha256: SHA, max_usd: 40, max_runs: 3 },
  { at: "2026-12-02T09:00:00Z", brief: B, event: "selected", actor: steward, amount_usd: 40, reason: "Test selection." },
  { at: "2026-12-02T09:10:00Z", brief: B, event: "run_started", actor: runner, prompt_sha256: SHA, model: "claude-opus-5-5", own_compute: false },
  { at: "2026-12-02T09:40:00Z", brief: B, event: "run_finished", actor: runner, cost_usd: 3.1234, own_compute: false },
  { at: "2026-12-02T09:45:00Z", brief: B, event: "pr_opened", actor: runner, pr: "https://example.invalid/pull/1" },
];
const release = (at, prior = "pr_opened") => ({ at, brief: B, event: "reviewer_released", actor: steward, prior_state: prior, reason: "Lapsed." });
const replace = (at) => [
  { at, brief: B, event: "reviewer_committed", actor: replacement, replaces: "@palizad" },
  { at, brief: B, event: "prompt_approved", actor: replacement, prompt_sha256: SHA },
];
const kinds = (findings) => findings.map((f) => f.kind).sort();

describe("daily check: review lapse (seven days after the latest pr_opened)", () => {
  it("reports only after more than seven days with no review", () => {
    const entries = ledger(toPr());
    assert.deepEqual(dailyFindings(entries, { now: "2026-12-09T09:45:00Z" }), []);
    const findings = dailyFindings(entries, { now: "2026-12-09T09:45:01Z" });
    assert.deepEqual(kinds(findings), ["review-lapse"]);
    assert.equal(findings[0].key, "review-lapse.2026-12-001.2026-12-0008");
    assert.equal(findings[0].brief, B);
    assert.match(findings[0].body, /@palizad/);
    assert.match(findings[0].body, /reviewer_released/);
  });

  it("is answered by a later review or reviewer_released", () => {
    const reviewed = ledger([...toPr(), { at: "2026-12-05T10:00:00Z", brief: B, event: "review", actor: reviewer, verdict: "return", reason: "Needs a test." }]);
    assert.deepEqual(dailyFindings(reviewed, { now: "2026-12-20T00:00:00Z" }), []);
    const released = ledger([...toPr(), release("2026-12-08T10:00:00Z")]);
    assert.ok(!kinds(dailyFindings(released, { now: "2026-12-12T00:00:00Z" })).includes("review-lapse"));
  });

  it("counts from the latest pr_opened, not the first", () => {
    const entries = ledger([
      ...toPr(),
      { at: "2026-12-04T10:00:00Z", brief: B, event: "review", actor: reviewer, verdict: "return", reason: "Needs a test." },
      { at: "2026-12-04T10:05:00Z", brief: B, event: "returned", actor: reviewer, reason: "Needs a test." },
      { at: "2026-12-05T09:10:00Z", brief: B, event: "run_started", actor: runner, prompt_sha256: SHA, model: "claude-opus-5-5", own_compute: false },
      { at: "2026-12-05T09:40:00Z", brief: B, event: "run_finished", actor: runner, cost_usd: 2, own_compute: false },
      { at: "2026-12-05T09:45:00Z", brief: B, event: "pr_opened", actor: runner, pr: "https://example.invalid/pull/2" },
    ]);
    assert.deepEqual(dailyFindings(entries, { now: "2026-12-12T09:00:00Z" }), []);
    const findings = dailyFindings(entries, { now: "2026-12-12T10:00:00Z" });
    assert.deepEqual(kinds(findings), ["review-lapse"]);
    assert.equal(findings[0].key, "review-lapse.2026-12-001.2026-12-0013");
  });

  it("ignores briefs that have ended", () => {
    const entries = ledger([...toPr(), { at: "2026-12-03T10:00:00Z", brief: B, event: "abandoned", actor: steward, amount_usd: 36.87, reason: "Out of runs." }]);
    assert.deepEqual(dailyFindings(entries, { now: "2026-12-20T00:00:00Z" }), []);
  });
});

describe("daily check: replacement approved with no resumed (two days)", () => {
  const base = () => [...toPr(), release("2026-12-05T10:00:00Z"), ...replace("2026-12-06T10:00:00Z")];

  it("reports after more than two days", () => {
    const entries = ledger(base());
    assert.deepEqual(dailyFindings(entries, { now: "2026-12-08T10:00:00Z" }), []);
    const findings = dailyFindings(entries, { now: "2026-12-08T10:00:01Z" });
    assert.deepEqual(kinds(findings), ["resume-overdue"]);
    assert.equal(findings[0].key, "resume-overdue.2026-12-001.2026-12-0011");
    assert.match(findings[0].body, /`resumed` \(state `pr_opened`\)/);
  });

  it("is answered by resumed or abandoned", () => {
    const resumed = ledger([...base(), { at: "2026-12-07T10:00:00Z", brief: B, event: "resumed", actor: steward, state: "pr_opened", reason: "Replacement in place." }]);
    assert.deepEqual(dailyFindings(resumed, { now: "2026-12-20T00:00:00Z" }), []);
    const abandoned = ledger([...base(), { at: "2026-12-07T10:00:00Z", brief: B, event: "abandoned", actor: steward, amount_usd: 36.87, reason: "Stopped." }]);
    assert.deepEqual(dailyFindings(abandoned, { now: "2026-12-20T00:00:00Z" }), []);
  });

  it("hands over to the 14-day limit when the replacement is released too", () => {
    const entries = ledger([...base(), release("2026-12-07T10:00:00Z", "awaiting_reviewer")]);
    assert.deepEqual(dailyFindings(entries, { now: "2026-12-12T00:00:00Z" }), []);
    assert.deepEqual(kinds(dailyFindings(entries, { now: "2026-12-19T10:00:01Z" })), ["awaiting-limit"]);
  });
});

describe("daily check: 14 days in awaiting_reviewer", () => {
  it("reports after more than 14 days in total with no replacement's prompt_approved", () => {
    const entries = ledger([...toPr(), release("2026-12-05T10:00:00Z")]);
    assert.deepEqual(dailyFindings(entries, { now: "2026-12-19T10:00:00Z" }), []);
    const findings = dailyFindings(entries, { now: "2026-12-19T10:00:01Z" });
    assert.deepEqual(kinds(findings), ["awaiting-limit"]);
    assert.equal(findings[0].key, "awaiting-limit.2026-12-001.2026-12-0009");
    assert.match(findings[0].body, /abandoned/);
  });

  it("counts every release, not only the current wait", () => {
    const entries = ledger([
      ...toPr(),
      release("2026-12-03T00:00:00Z"),
      ...replace("2026-12-05T00:00:00Z"),
      { at: "2026-12-13T00:00:00Z", brief: B, event: "resumed", actor: steward, state: "pr_opened", reason: "Replacement in place." },
      { at: "2026-12-14T00:00:00Z", brief: B, event: "reviewer_released", actor: steward, reviewer: "@palizadeh", prior_state: "pr_opened", reason: "Lapsed." },
    ]);
    // Ten days in the first wait; the second began 2026-12-14, so 14 days run out on 2026-12-18.
    assert.deepEqual(dailyFindings(entries, { now: "2026-12-18T00:00:00Z" }), []);
    assert.deepEqual(kinds(dailyFindings(entries, { now: "2026-12-18T00:00:01Z" })), ["awaiting-limit"]);
  });

  it("an approval with no replacement reviewer_committed does not stop the 14-day limit", () => {
    // The steward (or the released reviewer) records prompt_approved with no replacement committed.
    const entries = ledger([
      ...toPr(),
      release("2026-12-03T00:00:00Z"),
      { at: "2026-12-04T00:00:00Z", brief: B, event: "prompt_approved", actor: steward, prompt_sha256: SHA, max_usd: 40, max_runs: 3 },
    ]);
    assert.deepEqual(kinds(dailyFindings(entries, { now: "2026-12-25T00:00:00Z" })), ["awaiting-limit"]);
  });

  it("does not report while a replacement's approval stands (that is the two-day rule)", () => {
    const entries = ledger([...toPr(), release("2026-12-03T00:00:00Z"), ...replace("2026-12-16T00:00:00Z")]);
    assert.deepEqual(kinds(dailyFindings(entries, { now: "2026-12-20T00:00:00Z" })), ["resume-overdue"]);
  });
});

describe("daily check: a month with no cycle_opened or a zero pool", () => {
  it("checks nothing before the first cycle_opened", () => {
    assert.deepEqual(dailyFindings([], { now: "2026-12-10T00:00:00Z" }), []);
    assert.deepEqual(dailyFindings(ledger([cycle("2026-12")]), { now: "2026-12-10T00:00:00Z" }), []);
  });

  it("reports the month before --now when it had no cycle_opened", () => {
    const entries = ledger([cycle("2026-12"), closed("2026-12-31T23:00:00Z")]);
    assert.deepEqual(dailyFindings(entries, { now: "2027-01-31T00:00:00Z" }), []);
    const findings = dailyFindings(entries, { now: "2027-02-01T00:00:00Z" });
    assert.deepEqual(kinds(findings), ["cycle-missing"]);
    assert.equal(findings[0].key, "cycle-missing.2027-01");
    assert.equal(findings[0].brief, null);
  });

  it("reports a cycle whose pool was zero", () => {
    const entries = ledger([cycle("2026-12"), closed("2026-12-31T23:00:00Z"), cycle("2027-01", 0), closed("2027-01-31T23:00:00Z")]);
    const findings = dailyFindings(entries, { now: "2027-02-03T00:00:00Z" });
    assert.deepEqual(kinds(findings), ["cycle-zero-pool"]);
    assert.equal(findings[0].key, "cycle-zero-pool.2027-01");
  });

  it("is excused by a funding_notice at least three cycles earlier naming an earlier last funded cycle", () => {
    const notice = (at, last) => ({ at, event: "funding_notice", actor: steward, last_funded_cycle: last, reason: "Funding ends." });
    const run = (n) => ledger([cycle("2026-12"), n, closed("2026-12-31T23:00:00Z")]);
    const now = { now: "2027-04-02T00:00:00Z" }; // checks 2027-03
    assert.deepEqual(dailyFindings(run(notice("2026-12-05T00:00:00Z", "2027-02")), now), []);
    // Notice only two cycles before March: not enough.
    const late = ledger([cycle("2026-12"), closed("2026-12-31T23:00:00Z"), cycle("2027-01"), notice("2027-01-05T00:00:00Z", "2027-02"), closed("2027-01-31T23:00:00Z")]);
    assert.deepEqual(kinds(dailyFindings(late, now)), ["cycle-missing"]);
    // Last funded cycle not earlier than the month checked.
    assert.deepEqual(kinds(dailyFindings(run(notice("2026-12-05T00:00:00Z", "2027-03")), now)), ["cycle-missing"]);
  });

  it("is excused by any succession_invoked", () => {
    const entries = ledger([cycle("2026-12"), { at: "2026-12-20T00:00:00Z", event: "succession_invoked", actor: steward, reason: "Steward cannot act." }]);
    assert.deepEqual(dailyFindings(entries, { now: "2027-02-01T00:00:00Z" }), []);
  });
});

describe("daily check: issues through gh", () => {
  function fakeGh({ labels = [{ name: LABEL }], issues = [] } = {}) {
    const calls = [];
    const gh = (args) => {
      calls.push(args);
      if (args[0] === "label" && args[1] === "list") return JSON.stringify(labels);
      if (args[0] === "label" && args[1] === "create") return "";
      if (args[0] === "issue" && args[1] === "list") return JSON.stringify(issues);
      if (args[0] === "issue" && args[1] === "create") return "https://github.com/owner/repo/issues/42\n";
      if (args[0] === "issue" && args[1] === "comment") return "https://github.com/owner/repo/issues/7#issuecomment-1\n";
      throw new Error(`unexpected gh ${args.join(" ")}`);
    };
    return { gh, calls };
  }
  const findings = () => dailyFindings(ledger(toPr()), { now: "2026-12-10T13:00:00Z" });

  it("does nothing when there are no findings", () => {
    const { gh, calls } = fakeGh();
    assert.deepEqual(openIssues([], { gh }), []);
    assert.equal(calls.length, 0);
  });

  it("opens a labelled issue with the key in its title, creating the label when missing", () => {
    const { gh, calls } = fakeGh({ labels: [{ name: "bug" }] });
    const [finding] = findings();
    const results = openIssues([finding], { gh, repo: "owner/repo" });
    assert.deepEqual(results, [{ key: finding.key, action: "created", number: 42 }]);
    const create = calls.find((c) => c[0] === "label" && c[1] === "create");
    assert.ok(create && create.includes(LABEL));
    const list = calls.find((c) => c[0] === "issue" && c[1] === "list");
    assert.deepEqual(list.slice(0, 7), ["issue", "list", "--label", "steward", "--state", "open", "--search"]);
    assert.ok(list[7].includes(finding.key));
    const issue = calls.find((c) => c[0] === "issue" && c[1] === "create");
    assert.equal(issue[issue.indexOf("--title") + 1], issueTitle(finding));
    assert.ok(issueTitle(finding).endsWith(`[${finding.key}]`));
    assert.equal(issue[issue.indexOf("--label") + 1], "steward");
    for (const call of calls) assert.deepEqual(call.slice(-2), ["--repo", "owner/repo"]);
  });

  it("comments on the open issue that carries the key instead of opening another", () => {
    const [finding] = findings();
    const { gh, calls } = fakeGh({ issues: [{ number: 6, title: "Something else [review-lapse.2026-12-001.2026-12-0001]" }, { number: 7, title: issueTitle(finding) }] });
    assert.deepEqual(openIssues([finding], { gh }), [{ key: finding.key, action: "commented", number: 7 }]);
    assert.ok(!calls.some((c) => c[0] === "label" && c[1] === "create"));
    assert.ok(!calls.some((c) => c[0] === "issue" && c[1] === "create"));
    const comment = calls.find((c) => c[0] === "issue" && c[1] === "comment");
    assert.equal(comment[2], "7");
  });

  it("opens a new issue when only a similar key is open", () => {
    const [finding] = findings();
    const { gh } = fakeGh({ issues: [{ number: 6, title: `Older [${finding.key}0]` }] });
    assert.equal(openIssues([finding], { gh })[0].action, "created");
  });
});

describe("daily-check CLI", () => {
  it("prints findings for the fixture ledger and opens issues through the injected gh", () => {
    const out = [];
    const log = (line) => out.push(line);
    assert.equal(main(["--ledger", fixtureLedger, "--now", "2026-12-08T00:00:00Z"], { log, error: log }), 0);
    assert.deepEqual(out, ["daily-check: nothing for the steward"]);

    out.length = 0;
    const calls = [];
    const gh = (args) => {
      calls.push(args);
      if (args[1] === "list") return "[]";
      return "https://github.com/owner/repo/issues/3\n";
    };
    assert.equal(main(["--ledger", fixtureLedger, "--now", "2026-12-10T13:00:00Z", "--open-issues"], { gh, log, error: log }), 0);
    assert.ok(out.includes("review-lapse.2026-12-001.2026-12-0008: Brief 2026-12-001: no review 7 days after its pull request opened"));
    assert.ok(out.includes("opened issue #3 for review-lapse.2026-12-001.2026-12-0008"));
    assert.ok(calls.some((c) => c[0] === "issue" && c[1] === "create"));
  });

  it("does not call gh without --open-issues, fails when gh fails, and refuses bad arguments", () => {
    const out = [];
    const log = (line) => out.push(line);
    const boom = () => {
      throw Object.assign(new Error("gh failed"), { stderr: "HTTP 401" });
    };
    assert.equal(main(["--ledger", fixtureLedger, "--now", "2026-12-10T13:00:00Z"], { gh: boom, log, error: log }), 0);
    assert.equal(main(["--ledger", fixtureLedger, "--now", "2026-12-10T13:00:00Z", "--open-issues"], { gh: boom, log, error: log }), 1);
    assert.match(out.at(-1), /HTTP 401/);
    assert.equal(main(["--now", "yesterday"], { log, error: log }), 2);
    assert.equal(main(["--bogus"], { log, error: log }), 2);
  });

  it("runs as a script and the fixture ledger verifies", () => {
    const { errors } = readLedger(fixtureLedger);
    assert.deepEqual(errors, []);
    const script = fileURLToPath(new URL("../scripts/daily-check.mjs", import.meta.url));
    const stdout = execFileSync(process.execPath, [script, "--ledger", fixtureLedger, "--now", "2026-12-10T13:00:00Z"], { encoding: "utf8" });
    assert.match(stdout, /review-lapse\.2026-12-001\.2026-12-0008/);
  });
});

describe("daily check: month helpers", () => {
  it("counts and steps months across a year", () => {
    assert.equal(monthsBetween("2026-12", "2027-03"), 3);
    assert.equal(monthsBetween("2027-03", "2026-12"), -3);
    assert.equal(previousMonth("2027-01"), "2026-12");
    assert.equal(previousMonth("2026-12"), "2026-11");
  });

  it("refuses a --now that is not a date", () => {
    assert.throws(() => dailyFindings([], { now: "not a date" }), /not a date/);
  });
});

describe("daily workflow", () => {
  it("runs daily at 13:00 UTC and on dispatch, with issues: write and contents: read", () => {
    const yml = readFileSync(fileURLToPath(new URL("../.github/workflows/daily.yml", import.meta.url)), "utf8");
    assert.match(yml, /cron: "0 13 \* \* \*"/);
    assert.match(yml, /workflow_dispatch:/);
    assert.match(yml, /contents: read/);
    assert.match(yml, /issues: write/);
    assert.match(yml, /node scripts\/daily-check\.mjs --open-issues/);
    assert.match(yml, /GH_TOKEN: \$\{\{ github\.token \}\}/);
    assert.match(yml, /pnpm install --frozen-lockfile/);
  });
});
