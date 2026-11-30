import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { parseCycleFile, replay, verifyChain } from "../lib/ledger.mjs";
import { RefusalError, budgetPlan, checkPreconditions, finishRun, parseLedgerPrBody, runBrief, workPrBody, ledgerPrBody } from "../runner/run.mjs";
import {
  BRIEF_ID,
  BRIEF_TEXT,
  COMMONS_REPO,
  GOOD_PATCH,
  KEY,
  MAIN_SHA,
  PROMPT_SHA,
  idle,
  ledgerPartials,
  makeDeps,
  runRecords,
  treeWith,
  walkFiles,
} from "./fixtures/runner/harness.mjs";

const roots = [];
afterEach(() => {
  while (roots.length) rmSync(roots.pop(), { recursive: true, force: true });
});

function setup(opts = {}) {
  const tree = opts.tree ?? treeWith(ledgerPartials(opts.ledger));
  const h = makeDeps({ tree, git: opts.git, gh: opts.gh, client: opts.client });
  roots.push(h.root);
  return h;
}

/** A stream error that is not worth reconnecting after. */
const forbidden = () => Object.assign(new Error("403 stream forbidden"), { status: 403 });

const happyClient = (over = {}) => ({
  events: [{ type: "session.status_running" }, { type: "agent.tool_use", id: "sevt_t1", name: "bash", evaluated_permission: "allow" }, idle("end_turn")],
  outputs: { "patch.diff": GOOD_PATCH, "summary.md": "Added one test. Thanks @someone, see #12 and https://evil.invalid/x." },
  costCents: 412,
  ...over,
});

/** The ledger as the last commit on the ledger branch left it. */
function ledgerAtLastCommit(git) {
  const ledgerCommits = git.commits.filter((c) => c.paths.includes("ledger"));
  const last = ledgerCommits.at(-1);
  const file = last.snapshot.find((f) => f.path.endsWith("ledger/2026-12.jsonl"));
  const parsed = parseCycleFile("2026-12.jsonl", file.text);
  return parsed.lines;
}

/** Every string the run let out of the process: logs, argv-like call args, commits, PR bodies, client requests, result. */
function everythingVisible(h, result, error) {
  return [
    JSON.stringify(h.logs),
    JSON.stringify(h.git.calls),
    JSON.stringify(h.git.commits),
    JSON.stringify(h.gh.calls),
    JSON.stringify(h.client.calls),
    JSON.stringify(result ?? null),
    error ? `${error.message}\n${error.stack}` : "",
    ...walkFiles(h.root).map((p) => readFileSync(p, "utf8")),
  ].join("\n");
}

describe("runBrief: happy path", () => {
  it("records run_started, run_finished and pr_opened, opens both PRs, and never shows the key", async () => {
    const h = setup({ client: happyClient() });
    const result = await runBrief({ briefId: BRIEF_ID, cwd: "/repo" }, h.deps);
    assert.equal(result.outcome, "pr_opened");
    assert.deepEqual(result.records.map((r) => r.event), ["run_started", "run_finished", "pr_opened"]);
    assert.equal(result.costCents, 412);

    const lines = ledgerAtLastCommit(h.git);
    assert.deepEqual(verifyChain(lines), []);
    const state = replay(lines);
    const brief = state.briefs[BRIEF_ID];
    assert.equal(brief.state, "pr_opened");
    assert.equal(brief.runs, 1);
    assert.deepEqual(brief.costs.map((c) => c.costUsd), [4.12]);
    const started = lines.find((l) => l.record.event === "run_started").record;
    assert.deepEqual(started.actor, { kind: "agent", handle: "commons-runner", role: "runner", on_behalf_of: "@palizadeh" });
    assert.equal(started.prompt_sha256, PROMPT_SHA);
    assert.equal(started.model, "claude-opus-5-5");
    assert.equal(started.own_compute, false);
    const finished = lines.find((l) => l.record.event === "run_finished").record;
    assert.equal(finished.cost_usd, 4.12);
    assert.equal(finished.own_compute, false);
    assert.equal(lines.find((l) => l.record.event === "pr_opened").record.pr, result.workPr);

    // Branches, pushes and pull requests.
    assert.deepEqual(h.git.pushes.map((p) => p.branch), ["ledger/2026-12-001-run-1", "ledger/2026-12-001-run-1", "brief/2026-12-001-run-1", "ledger/2026-12-001-run-1"]);
    const creates = h.gh.calls.filter((c) => c.name === "createPr").map((c) => c.args);
    assert.equal(creates[0].title, "ledger: 2026-12-001 run 1 started");
    assert.equal(creates[0].head, "ledger/2026-12-001-run-1");
    assert.equal(creates[1].head, "brief/2026-12-001-run-1");
    assert.deepEqual(creates[1].reviewers, ["@palizad"]);
    assert.match(creates[1].body, /^An agent wrote this pull request\./);
    assert.match(creates[1].body, new RegExp(PROMPT_SHA));
    assert.match(creates[1].body, /Accountable reviewer: @palizad/);
    assert.match(creates[1].body, /\$4\.12/);
    assert.ok(!/@someone/.test(creates[1].body), "agent summary mentions are neutralized");
    assert.ok(!/ #12/.test(creates[1].body), "agent summary issue references are neutralized");
    const workCommit = h.git.commits.find((c) => c.paths.length === 0);
    assert.match(workCommit.message, /Signed-off-by: commons-runner on behalf of @palizadeh <17595638\+palizadeh@users\.noreply\.github\.com>/);
    assert.match(workCommit.message, /Co-Authored-By: Claude Opus 5\.5 <noreply@anthropic\.com>/);
    const switched = h.git.calls.find((c) => c.name === "switchBranch").args;
    assert.equal(switched.base, MAIN_SHA);

    // The Managed Agents requests.
    const env = h.client.calls.find((c) => c.name === "environments.create").args;
    assert.deepEqual(env.config, { type: "cloud", networking: { type: "limited", allow_package_managers: true, allow_mcp_servers: false } });
    assert.ok(!("allowed_hosts" in env.config.networking));
    const agent = h.client.calls.find((c) => c.name === "agents.create").args;
    assert.equal(agent.model, "claude-opus-5-5");
    assert.ok(!("mcp_servers" in agent));
    assert.deepEqual(agent.tools[0].configs, [
      { name: "web_search", enabled: false },
      { name: "web_fetch", enabled: false },
    ]);
    assert.equal(agent.tools.length, 1);
    const session = h.client.calls.find((c) => c.name === "sessions.create").args;
    assert.ok(!("vault_ids" in session));
    assert.deepEqual(session.resources, [{ type: "file", file_id: "file_tar_1", mount_path: "/repo.tar.gz" }]);
    // $40 remaining, margin max(1.50, 4.00) = 4.00, cap 36.00.
    assert.deepEqual(session.budget, { type: "limit", max_list_cost: { amount: "3600", currency: "USD" } });
    const sent = h.client.calls.find((c) => c.name === "sessions.events.send").args;
    const text = sent.events[0].content[0].text;
    assert.ok(text.startsWith("Preamble for tests."));
    assert.ok(text.endsWith("Write one test for the ledger reader.\n\n  Keep this indented line exactly."));
    const files = h.client.calls.find((c) => c.name === "files.list").args;
    assert.equal(files.scope_id, "sesn_1");
    for (const name of ["sessions.archive", "agents.archive", "environments.archive", "files.delete"]) {
      assert.ok(h.client.calls.some((c) => c.name === name), `${name} was called`);
    }

    // The key never leaves the client constructor.
    assert.ok(!everythingVisible(h, result).includes(KEY));
    assert.deepEqual(h.keyReads, [{ id: BRIEF_ID, fromEnv: false }]);
  });

  it("never merges: no call to merge anything", async () => {
    const h = setup({ client: happyClient() });
    await runBrief({ briefId: BRIEF_ID, cwd: "/repo" }, h.deps);
    assert.ok(!JSON.stringify(h.gh.calls).includes("merge\""));
    assert.ok(h.gh.calls.every((c) => ["createPr", "editPrBody"].includes(c.name)));
  });

  it("denies a tool call that pauses for approval", async () => {
    const h = setup({
      client: happyClient({ events: [{ type: "agent.tool_use", id: "sevt_ask", name: "bash", evaluated_permission: "ask" }, idle("requires_action"), idle("end_turn")] }),
    });
    const result = await runBrief({ briefId: BRIEF_ID, cwd: "/repo" }, h.deps);
    assert.equal(result.outcome, "pr_opened");
    const deny = h.client.calls.filter((c) => c.name === "sessions.events.send").map((c) => c.args.events[0]).find((e) => e.type === "user.tool_confirmation");
    assert.equal(deny.result, "deny");
    assert.equal(deny.tool_use_id, "sevt_ask");
  });
});

describe("runBrief: outcomes without a work PR", () => {
  it("budget_reached: run_finished with the cost, no work PR", async () => {
    const h = setup({ client: happyClient({ events: [idle("budget_reached")], costCents: 3712 }) });
    const result = await runBrief({ briefId: BRIEF_ID, cwd: "/repo" }, h.deps);
    assert.equal(result.outcome, "stopped");
    assert.equal(result.stopReason, "budget_reached");
    assert.deepEqual(result.records.map((r) => r.event), ["run_started", "run_finished"]);
    const finished = ledgerAtLastCommit(h.git).find((l) => l.record.event === "run_finished").record;
    assert.equal(finished.cost_usd, 37.12);
    assert.equal(h.gh.calls.filter((c) => c.name === "createPr").length, 1);
    const lastBody = h.gh.calls.filter((c) => c.name === "editPrBody").at(-1).args.body;
    assert.match(lastBody, /budget_reached/);
    assert.match(lastBody, /No work pull request/);
    assert.ok(!h.client.calls.some((c) => c.name === "files.list"), "outputs of a stopped session are not taken");
  });

  it("no patch: says so in the ledger PR", async () => {
    const h = setup({ client: happyClient({ outputs: { "summary.md": "Could not do it." } }) });
    const result = await runBrief({ briefId: BRIEF_ID, cwd: "/repo" }, h.deps);
    assert.equal(result.outcome, "no_patch");
    assert.deepEqual(result.records.map((r) => r.event), ["run_started", "run_finished"]);
    assert.match(h.gh.calls.at(-1).args.body, /the agent produced no patch/);
  });

  it("empty patch counts as no patch", async () => {
    const h = setup({ client: happyClient({ outputs: { "patch.diff": "\n" } }) });
    assert.equal((await runBrief({ briefId: BRIEF_ID, cwd: "/repo" }, h.deps)).outcome, "no_patch");
  });

  const rejectCases = [
    ["ledger/", "diff --git a/ledger/2026-12.jsonl b/ledger/2026-12.jsonl\n--- a/ledger/2026-12.jsonl\n+++ b/ledger/2026-12.jsonl\n@@ -1 +1,2 @@\n x\n+y\n", /ledger\/2026-12\.jsonl is under ledger\//],
    [".github/", "diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml\n--- a/.github/workflows/ci.yml\n+++ b/.github/workflows/ci.yml\n@@ -1 +1 @@\n-a\n+b\n", /\.github\/workflows\/ci\.yml is under \.github\//],
    ["binary", "diff --git a/img.png b/img.png\nnew file mode 100644\nindex 0000000..1111111\nGIT binary patch\nliteral 3\nKcmZ?wbYK7g\n\nliteral 0\nKcmV+b0RR6000031\n", /binary change/],
  ];
  for (const [label, patch, reason] of rejectCases) {
    it(`rejects a patch that touches ${label}`, async () => {
      const h = setup({ client: happyClient({ outputs: { "patch.diff": patch } }) });
      const result = await runBrief({ briefId: BRIEF_ID, cwd: "/repo" }, h.deps);
      assert.equal(result.outcome, "patch_rejected");
      assert.ok(result.reasons.some((r) => reason.test(r)), result.reasons.join("; "));
      assert.deepEqual(result.records.map((r) => r.event), ["run_started", "run_finished"]);
      assert.equal(h.gh.calls.filter((c) => c.name === "createPr").length, 1, "no work PR");
      assert.ok(!h.git.pushes.some((p) => p.branch.startsWith("brief/")));
      assert.match(h.gh.calls.at(-1).args.body, /Why the patch was rejected/);
    });
  }

  it("rejects a patch that does not apply to the pinned commit", async () => {
    const h = setup({ client: happyClient(), git: { applyCheck: { ok: false, error: "patch does not apply" } } });
    const result = await runBrief({ briefId: BRIEF_ID, cwd: "/repo" }, h.deps);
    assert.equal(result.outcome, "patch_rejected");
    assert.match(result.reasons[0], /git apply --check failed/);
  });

  it("rejects a protected path that only git's numstat reveals", async () => {
    const h = setup({ client: happyClient(), git: { numstat: "1\t0\ttest/new.test.mjs\x001\t0\t.github/workflows/ci.yml\x00" } });
    const result = await runBrief({ briefId: BRIEF_ID, cwd: "/repo" }, h.deps);
    assert.equal(result.outcome, "patch_rejected");
    assert.match(result.reasons.join(" "), /\.github\/workflows\/ci\.yml is under \.github\/.*numstat/);
    assert.ok(!h.git.pushes.some((p) => p.branch.startsWith("brief/")));
  });

  it("neutralizes agent-controlled text in the ledger PR body", async () => {
    const patch = "diff --git a/.github/fixes #7 @palizad b/.github/fixes #7 @palizad\nnew file mode 100644\n";
    const h = setup({ client: happyClient({ outputs: { "patch.diff": patch } }) });
    const result = await runBrief({ briefId: BRIEF_ID, cwd: "/repo" }, h.deps);
    assert.equal(result.outcome, "patch_rejected");
    const body = h.gh.calls.at(-1).args.body;
    assert.match(body, /Why the patch was rejected/);
    assert.ok(!/fixes #7/.test(body), "no closing keyword reaches the body");
    assert.ok(!/@palizad/.test(body.replace(/^Run 1 .*$/m, "")), "no mention reaches the body");
  });

  it("neutralizes a failure message in the ledger PR body", () => {
    const body = ledgerPrBody({ briefId: BRIEF_ID, runNumber: 1, onBehalfOf: "@palizadeh", briefUrl: "u", targetRepo: "o/r", targetBase: "main", pinnedSha: MAIN_SHA, promptSha: PROMPT_SHA, capCents: 100, marginE4: 15000, records: [], failure: "git apply: closes #3 for @someone", patchReasons: ["fixes #1 @someone is under .github/"] });
    assert.ok(!/closes #3|fixes #1|@someone/.test(body));
  });

  it("rejects a protected path that only the staged diff reveals (a rename away), before any commit", async () => {
    const h = setup({ client: happyClient(), git: { numstat: "0\t0\tnotes.txt\0", staged: ["MAINTAINERS", "notes.txt"] } });
    const result = await runBrief({ briefId: BRIEF_ID, cwd: "/repo" }, h.deps);
    assert.equal(result.outcome, "patch_rejected");
    assert.match(result.reasons.join(" "), /MAINTAINERS is MAINTAINERS.*staged by git apply/);
    assert.ok(!h.git.commits.some((c) => c.paths.length === 0), "no work commit");
    assert.ok(!h.git.pushes.some((p) => p.branch.startsWith("brief/")));
    assert.equal(h.gh.calls.filter((c) => c.name === "createPr").length, 1, "no work PR");
  });

  it("rejects a binary change that git's numstat reveals", async () => {
    const h = setup({ client: happyClient(), git: { numstat: "-\t-\tdata.bin" } });
    const result = await runBrief({ briefId: BRIEF_ID, cwd: "/repo" }, h.deps);
    assert.equal(result.outcome, "patch_rejected");
    assert.match(result.reasons.join(" "), /data\.bin is a binary change/);
  });
});

describe("runBrief: failure after run_started", () => {
  it("records run_finished with the cost so far when the stream fails for good", async () => {
    const h = setup({ client: happyClient({ events: [{ type: "session.status_running" }, idle("end_turn")], streamThrowAfter: 1, streamError: forbidden(), costCents: 250 }) });
    const result = await runBrief({ briefId: BRIEF_ID, cwd: "/repo" }, h.deps);
    assert.equal(result.outcome, "failed");
    assert.match(result.error, /403 stream forbidden/);
    assert.deepEqual(result.records.map((r) => r.event), ["run_started", "run_finished"]);
    const finished = ledgerAtLastCommit(h.git).find((l) => l.record.event === "run_finished").record;
    assert.equal(finished.cost_usd, 2.5);
    assert.match(h.gh.calls.at(-1).args.body, /failed after run_started/);
    assert.ok(h.client.calls.some((c) => c.name === "sessions.archive"));
    assert.ok(!everythingVisible(h, result).includes(KEY));
  });

  it("records run_finished with cost 0 when the session was never created", async () => {
    const err = new Error(`401 invalid x-api-key ${KEY}`);
    const h = setup({ client: happyClient({ failOn: { "sessions.create": err } }) });
    const result = await runBrief({ briefId: BRIEF_ID, cwd: "/repo" }, h.deps);
    assert.equal(result.outcome, "failed");
    assert.ok(!result.error.includes(KEY), "the error is redacted");
    assert.match(result.error, /\[REDACTED\]/);
    const finished = ledgerAtLastCommit(h.git).find((l) => l.record.event === "run_finished").record;
    assert.equal(finished.cost_usd, 0);
    assert.ok(h.client.calls.some((c) => c.name === "agents.archive"));
    assert.ok(h.client.calls.some((c) => c.name === "environments.archive"));
    assert.ok(h.client.calls.some((c) => c.name === "files.delete"));
    assert.ok(!everythingVisible(h, result).includes(KEY));
  });

  it("falls back to the last session.usage event when the session cannot be read", async () => {
    const h = setup({
      client: happyClient({
        events: [{ type: "session.usage", usage: { list_cost: { amount: "777", currency: "USD" } } }, idle("budget_reached")],
        failOn: { "sessions.retrieve": new Error("503") },
      }),
    });
    const result = await runBrief({ briefId: BRIEF_ID, cwd: "/repo" }, h.deps);
    assert.equal(result.costCents, 777);
    assert.match(h.gh.calls.at(-1).args.body, /session\.usage event that came just before the budget_reached stop/);
  });

  it("does not take a usage snapshot as the cost after any other stop; records the upper bound", async () => {
    const h = setup({
      client: happyClient({
        events: [{ type: "session.usage", usage: { list_cost: { amount: "100", currency: "USD" } } }, idle("end_turn")],
        failOn: { "sessions.retrieve": new Error("ECONNRESET") },
      }),
    });
    const result = await runBrief({ briefId: BRIEF_ID, cwd: "/repo" }, h.deps);
    assert.equal(result.costCents, 4000);
    assert.equal(h.client.calls.filter((c) => c.name === "sessions.retrieve").length, 3, "the cost read is retried");
    assert.match(h.gh.calls.at(-1).args.body, /could not be read; recorded the upper bound/);
  });

  it("reconnects when the stream drops and finishes the run", async () => {
    const h = setup({
      client: happyClient({
        streams: [[{ type: "session.status_running", id: "sevt_r1" }, { type: "agent.tool_use", id: "sevt_t1", name: "bash", evaluated_permission: "allow" }], [idle("end_turn")]],
        streamThrowAfter: 2,
        history: [{ type: "agent.tool_use", id: "sevt_ask_gap", name: "bash", evaluated_permission: "ask" }],
      }),
    });
    const result = await runBrief({ briefId: BRIEF_ID, cwd: "/repo" }, h.deps);
    assert.equal(result.outcome, "pr_opened");
    assert.equal(h.client.calls.filter((c) => c.name === "sessions.events.stream").length, 2);
    assert.ok(!h.client.calls.some((c) => c.name === "sessions.events.send" && c.args.events[0].type === "user.interrupt"), "a healthy session is not interrupted");
    const denies = h.client.calls.filter((c) => c.name === "sessions.events.send" && c.args.events[0].type === "user.tool_confirmation");
    assert.deepEqual(denies.map((d) => d.args.events[0].tool_use_id), ["sevt_ask_gap"], "a call that paused during the gap is answered");
  });

  it("says so in the ledger PR when a run costs more than the budget it had", async () => {
    const h = setup({ client: happyClient({ events: [idle("budget_reached")], costCents: 4150 }) });
    const result = await runBrief({ briefId: BRIEF_ID, cwd: "/repo" }, h.deps);
    assert.equal(result.costCents, 4150, "the cost is recorded as metered");
    assert.equal(ledgerAtLastCommit(h.git).find((l) => l.record.event === "run_finished").record.cost_usd, 41.5);
    assert.match(h.gh.calls.at(-1).args.body, /\*\*Over budget:\*\* this run cost \$41\.50, \$1\.50 more than the \$40\.00/);
    assert.match(h.gh.calls.at(-1).args.body, /When a run goes over/);
  });

  it("interrupts a session that may still be running and waits before reading its cost", async () => {
    const h = setup({ client: happyClient({ events: [{ type: "session.status_running" }, idle("end_turn")], streamThrowAfter: 1, streamError: forbidden(), costCents: 250, statuses: ["running", "running", "idle"] }) });
    const result = await runBrief({ briefId: BRIEF_ID, cwd: "/repo" }, h.deps);
    assert.equal(result.outcome, "failed");
    const names = h.client.calls.map((c) => (c.name === "sessions.events.send" ? c.args.events[0].type : c.name));
    const interrupt = names.indexOf("user.interrupt");
    assert.ok(interrupt > 0, "the session is interrupted");
    assert.equal(names.lastIndexOf("sessions.retrieve") > interrupt, true, "the cost is read after the interrupt");
    assert.ok(names.indexOf("sessions.archive") > names.lastIndexOf("sessions.retrieve"), "archived only after it settled");
    assert.equal(ledgerAtLastCommit(h.git).find((l) => l.record.event === "run_finished").record.cost_usd, 2.5);
  });

  it("records the upper bound, not 0, when a session ran and its cost cannot be read", async () => {
    const h = setup({ client: happyClient({ events: [idle("budget_reached")], costCents: null }) });
    const result = await runBrief({ briefId: BRIEF_ID, cwd: "/repo" }, h.deps);
    // $40 available at the start: the session's $36 plus the $4 margin.
    assert.equal(result.costCents, 4000);
    assert.equal(ledgerAtLastCommit(h.git).find((l) => l.record.event === "run_finished").record.cost_usd, 40);
    assert.match(h.gh.calls.at(-1).args.body, /could not be read; recorded the upper bound/);
    // The next run gets no budget from this one.
    const s = replay(ledgerAtLastCommit(h.git));
    assert.equal(budgetPlan(s.briefs[BRIEF_ID]).ok, false);
  });

  it("records the upper bound when the session will not stop", async () => {
    const h = setup({ client: happyClient({ events: [{ type: "session.status_running" }], streamThrowAfter: 1, costCents: 250, statuses: ["running"] }) });
    const result = await runBrief({ briefId: BRIEF_ID, cwd: "/repo" }, h.deps);
    assert.equal(result.costCents, 4000);
    assert.match(h.gh.calls.at(-1).args.body, /did not stop/);
  });

  it("names the session's objects in the ledger PR as soon as the session exists", async () => {
    const h = setup({ client: happyClient() });
    await runBrief({ briefId: BRIEF_ID, cwd: "/repo" }, h.deps);
    const first = h.gh.calls.find((c) => c.name === "editPrBody").args.body;
    assert.deepEqual(parseLedgerPrBody(first).ids, { sessionId: "sesn_1", agentId: "agent_1", environmentId: "env_1", fileId: "file_tar_1" });
    assert.match(first, /in progress/);
  });

  it("stops before any API call when pushing run_started fails", async () => {
    const h = setup({ client: happyClient(), git: { failPushOn: () => true } });
    await assert.rejects(runBrief({ briefId: BRIEF_ID, cwd: "/repo" }, h.deps), /push of ledger\/2026-12-001-run-1 rejected/);
    assert.equal(h.client.calls.length, 0);
    assert.equal(h.gh.calls.length, 0);
  });
});

describe("runBrief: refusals", () => {
  const refuses = async (h, pattern) => {
    let error;
    try {
      await runBrief({ briefId: BRIEF_ID, cwd: "/repo" }, h.deps);
    } catch (e) {
      error = e;
    }
    assert.ok(error instanceof RefusalError, `expected a refusal, got ${error}`);
    assert.ok(error.reasons.some((r) => pattern.test(r)), error.reasons.join("\n"));
    assert.equal(h.client.calls.length, 0, "no API call");
    assert.equal(h.git.pushes.length, 0, "no push");
    assert.equal(h.keyReads.length, 0, "the key is not even read");
    return error;
  };

  it("refuses when the prompt hash differs from the approval", async () => {
    const tree = treeWith(ledgerPartials(), { briefText: BRIEF_TEXT.replace("Write one test", "Write two tests") });
    await refuses(setup({ tree }), /differs from the latest prompt_approved/);
  });

  it("refuses while awaiting_reviewer", async () => {
    const extra = [{ at: "2026-12-02T10:00:00Z", brief: BRIEF_ID, event: "reviewer_released", actor: { kind: "person", handle: "@palizad", role: "reviewer" }, prior_state: "selected", reason: "Away." }];
    await refuses(setup({ ledger: { extra } }), /awaiting_reviewer/);
  });

  it("refuses when max_runs is reached", async () => {
    const extra = [...runRecords("2026-12-02T10:00:00Z", "2026-12-02T11:00:00Z", 1)];
    await refuses(setup({ ledger: { maxRuns: 1, extra } }), /used 1 of 1 runs/);
  });

  it("refuses when the remaining budget is below the margin", async () => {
    // $40 budget, $38 spent: $2 left, margin $1.50, cap $0.50 -> refused.
    const extra = [...runRecords("2026-12-02T10:00:00Z", "2026-12-02T11:00:00Z", 38)];
    await refuses(setup({ ledger: { extra } }), /not more than \$0\.50/);
  });

  it("refuses an unknown brief", async () => {
    await refuses(setup({ tree: treeWith(ledgerPartials().slice(0, 2)) }), /has no records in the ledger/);
  });

  it("refuses when a previous run's ledger branch is still open", async () => {
    await refuses(setup({ git: { remoteBranches: ["ledger/2026-12-001-run-1"] } }), /already exists on origin/);
  });

  it("refuses when the work branch of this run number is already on origin", async () => {
    await refuses(setup({ git: { remoteBranches: ["brief/2026-12-001-run-1"] } }), /brief\/2026-12-001-run-1 already exists on origin/);
  });

  it("refuses a brief that targets a repository not opted in", async () => {
    const tree = treeWith(ledgerPartials(), { briefText: BRIEF_TEXT.replace("repo: northcastleventures/nativeagentic", "repo: someone/else") });
    await refuses(setup({ tree }), /neither this repository .* nor opted in/);
  });
});

describe("finishRun: after the runner process stopped", () => {
  const started = runRecords("2026-12-03T10:00:00Z", "2026-12-03T11:00:00Z", 0)[0];
  const branchTree = () => treeWith(ledgerPartials({ extra: [started] }));
  const prBody = ledgerPrBody({
    briefId: BRIEF_ID, runNumber: 1, onBehalfOf: "@palizadeh", briefUrl: "u", targetRepo: COMMONS_REPO, targetBase: "main", pinnedSha: MAIN_SHA, promptSha: PROMPT_SHA,
    capCents: 3600, marginE4: 40000, boundCents: 4000, records: [{ id: "2026-12-0007", event: "run_started" }], phase: "started",
    sessionIds: { sessionId: "sesn_1", agentId: "agent_1", environmentId: "env_1", fileId: "file_tar_1" },
  });
  const pr = { url: "https://github.com/northcastleventures/nativeagentic/pull/40", body: prBody, state: "OPEN" };

  it("appends run_finished to the open ledger branch with the settled session's cost, and cleans up", async () => {
    const h = setup({
      git: { refs: { "origin/ledger/2026-12-001-run-1": branchTree() }, remoteBranches: ["ledger/2026-12-001-run-1"] },
      gh: { prs: { "ledger/2026-12-001-run-1": pr } },
      client: { costCents: 1234, statuses: ["running", "idle"] },
    });
    const result = await finishRun({ briefId: BRIEF_ID, cwd: "/repo" }, h.deps);
    assert.equal(result.outcome, "finished");
    assert.equal(result.costCents, 1234);
    assert.ok(h.client.calls.some((c) => c.name === "sessions.events.send" && c.args.events[0].type === "user.interrupt"));
    for (const name of ["sessions.archive", "agents.archive", "environments.archive", "files.delete"]) assert.ok(h.client.calls.some((c) => c.name === name), name);
    const lines = ledgerAtLastCommit(h.git);
    assert.deepEqual(verifyChain(lines), []);
    assert.equal(lines.at(-1).record.event, "run_finished");
    assert.equal(lines.at(-1).record.cost_usd, 12.34);
    assert.equal(replay(lines).briefs[BRIEF_ID].runInProgress, false);
    assert.deepEqual(h.git.pushes.map((p) => [p.branch, p.from]), [["ledger/2026-12-001-run-1", "HEAD"]]);
    assert.match(h.gh.calls.find((c) => c.name === "editPrBody").args.body, /Finished with `run 2026-12-001 --finish`/);
  });

  it("uses a new branch and pull request when the ledger PR was merged without run_finished", async () => {
    const h = setup({ tree: branchTree(), gh: { prs: { "ledger/2026-12-001-run-1": { ...pr, state: "MERGED" } } }, client: { costCents: null } });
    const result = await finishRun({ briefId: BRIEF_ID, cwd: "/repo" }, h.deps);
    assert.equal(result.costCents, 4000, "an unreadable cost records the upper bound");
    assert.deepEqual(h.git.pushes.map((p) => p.branch), ["ledger/2026-12-001-run-1-finish"]);
    const create = h.gh.calls.find((c) => c.name === "createPr").args;
    assert.equal(create.head, "ledger/2026-12-001-run-1-finish");
    assert.equal(create.title, "ledger: 2026-12-001 run 1 finished");
  });

  it("refuses when there is no unfinished run", async () => {
    const h = setup({});
    await assert.rejects(finishRun({ briefId: BRIEF_ID, cwd: "/repo" }, h.deps), (e) => e instanceof RefusalError && /no unfinished run/.test(e.message));
    assert.equal(h.client.calls.length, 0);
  });
});

describe("runBrief: dry run", () => {
  it("makes no API call and no push, and prints the requests with the key redacted", async () => {
    const h = setup({ client: happyClient() });
    const result = await runBrief({ briefId: BRIEF_ID, cwd: "/repo", dryRun: true }, h.deps);
    assert.equal(result.outcome, "dry_run");
    assert.equal(h.client.calls.length, 0);
    assert.equal(h.git.pushes.length, 0);
    assert.equal(h.gh.calls.length, 0);
    assert.equal(h.git.commits.length, 0);
    assert.equal(result.preview.client.apiKey, "[REDACTED]");
    assert.equal(result.preview.session.budget.max_list_cost.amount, "3600");
    const record = JSON.parse(result.preview.record);
    assert.equal(record.event, "run_started");
    assert.equal(record.id, "2026-12-0007");
    assert.ok(!everythingVisible(h, result).includes(KEY));
  });
});

describe("planning functions", () => {
  const state = (extra = [], opts = {}) => {
    const tree = treeWith(ledgerPartials({ ...opts, extra }));
    const lines = parseCycleFile("2026-12.jsonl", tree["ledger/2026-12.jsonl"]).lines;
    return replay(lines);
  };

  it("budgetPlan uses the larger of $1.50 and 10%, in integer units", () => {
    const s = state();
    const plan = budgetPlan(s.briefs[BRIEF_ID]);
    assert.equal(plan.availableE4, 400000);
    assert.equal(plan.marginE4, 40000);
    assert.equal(plan.capCents, 3600);
    const s2 = state(runRecords("2026-12-02T10:00:00Z", "2026-12-02T11:00:00Z", 30.1234));
    const p2 = budgetPlan(s2.briefs[BRIEF_ID]);
    assert.equal(p2.availableE4, 98766);
    assert.equal(p2.marginE4, 15000);
    assert.equal(p2.capE4, 83766);
    assert.equal(p2.capCents, 837);
    assert.equal(budgetPlan(s2.briefs[BRIEF_ID], { marginUsd: 9.4 }).ok, false);
    assert.equal(budgetPlan(s2.briefs[BRIEF_ID], { marginUsd: 0 }).capCents, 987);
  });

  it("checkPreconditions allows a second run from run_finished and from returned", () => {
    const after = runRecords("2026-12-02T10:00:00Z", "2026-12-02T11:00:00Z", 3);
    const s = state(after);
    const pre = checkPreconditions({ briefId: BRIEF_ID, state: s, briefText: BRIEF_TEXT, commonsRepo: COMMONS_REPO });
    assert.deepEqual(pre.refusals, []);
    assert.equal(pre.plan.runNumber, 2);
  });

  it("checkPreconditions refuses an own-compute brief without a covering reservation_added", () => {
    const tree = treeWith(
      ledgerPartials({
        extra: [],
      }),
    );
    const lines = parseCycleFile("2026-12.jsonl", tree["ledger/2026-12.jsonl"]).lines;
    // Make the selection own compute by replaying an edited record.
    const s = replay(lines);
    s.briefs[BRIEF_ID].ownCompute = true;
    const pre = checkPreconditions({ briefId: BRIEF_ID, state: s, briefText: BRIEF_TEXT, commonsRepo: COMMONS_REPO });
    assert.ok(pre.refusals.some((r) => /own compute/.test(r)));
  });

  it("checkPreconditions refuses when the reservation is in a closed cycle", () => {
    const s = state([{ at: "2026-12-31T23:00:00Z", event: "cycle_closed", actor: { kind: "person", handle: "@palizadeh", role: "steward" } }]);
    const pre = checkPreconditions({ briefId: BRIEF_ID, state: s, briefText: BRIEF_TEXT, commonsRepo: COMMONS_REPO });
    assert.ok(pre.refusals.some((r) => /no cycle is open/.test(r)));
  });

  it("PR bodies state the facts the spec asks for", () => {
    const body = workPrBody({
      briefId: BRIEF_ID,
      briefUrl: "https://github.com/o/r/blob/x/briefs/2026-12-001.md",
      promptSha: PROMPT_SHA,
      recordIds: ["2026-12-0007", "2026-12-0008"],
      ledgerPr: "https://github.com/o/r/pull/1",
      pinnedSha: MAIN_SHA,
      costCents: 5,
      reviewer: "@palizad",
      onBehalfOf: "@palizadeh",
    });
    assert.match(body, /^An agent wrote this pull request\./);
    assert.match(body, /`2026-12-0007`, `2026-12-0008`/);
    assert.match(body, /\$0\.05/);
    const lbody = ledgerPrBody({ briefId: BRIEF_ID, runNumber: 1, onBehalfOf: "@palizadeh", briefUrl: "u", targetRepo: "o/r", targetBase: "main", pinnedSha: MAIN_SHA, promptSha: PROMPT_SHA, capCents: 100, marginE4: 15000, records: [], phase: "started" });
    assert.match(lbody, /never merges/);
  });
});
