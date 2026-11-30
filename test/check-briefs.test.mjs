import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { appendRecords } from "../lib/ledger.mjs";
import { promptSha256 } from "../lib/brief.mjs";
import { checkBriefs, main } from "../scripts/check-briefs.mjs";

const fixtures = fileURLToPath(new URL("./fixtures/check-briefs/", import.meta.url));
const GOOD = readFileSync(join(fixtures, "good", "2026-12-001.md"), "utf8");
const SHA = promptSha256(GOOD);
const steward = { kind: "person", handle: "@palizadeh", role: "steward" };
const reviewer = { kind: "person", handle: "@palizad", role: "reviewer" };
const runner = { kind: "agent", handle: "commons-runner", role: "runner", on_behalf_of: "@palizadeh" };

const temps = [];
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "check-briefs-"));
  temps.push(dir);
  return dir;
}
after(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function git(cwd, ...args) {
  return execFileSync(
    "git",
    ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
}

/** Records taking brief 2026-12-001 to `upTo` (a state name). */
function lifecycle(upTo, briefId = "2026-12-001") {
  const steps = [
    ["proposed", { at: "2026-11-28T10:00:00Z", brief: briefId, event: "proposed", actor: { kind: "person", handle: "@test-proposer", role: "proposer" } }],
    ["cycle", { at: "2026-12-01T13:00:00Z", event: "cycle_opened", actor: steward, phase: 0, pool_gross_usd: 200, carried_in_usd: 0, amount_usd: 200, reason: "Test cycle." }],
    ["capacity", { at: "2026-12-01T13:05:00Z", event: "capacity_declared", actor: reviewer, reviewer: "@palizad", capacity: 3 }],
    ["reviewer_committed", { at: "2026-12-01T13:10:00Z", brief: briefId, event: "reviewer_committed", actor: reviewer }],
    ["eligible", { at: "2026-12-01T13:20:00Z", brief: briefId, event: "prompt_approved", actor: reviewer, prompt_sha256: SHA, max_usd: 40, max_runs: 3 }],
    ["selected", { at: "2026-12-02T09:00:00Z", brief: briefId, event: "selected", actor: steward, amount_usd: 40, reason: "Test selection." }],
    ["running", { at: "2026-12-02T09:10:00Z", brief: briefId, event: "run_started", actor: runner, prompt_sha256: SHA, model: "claude-opus-5-5", own_compute: false }],
    ["run_finished", { at: "2026-12-02T09:40:00Z", brief: briefId, event: "run_finished", actor: runner, cost_usd: 3.1234, own_compute: false }],
    ["pr_opened", { at: "2026-12-02T09:45:00Z", brief: briefId, event: "pr_opened", actor: runner, pr: "https://example.invalid/pull/1" }],
    ["reviewed", { at: "2026-12-03T14:00:00Z", brief: briefId, event: "review", actor: reviewer, verdict: "approve", reason: "Tests pass." }],
    ["merged", { at: "2026-12-03T15:00:00Z", brief: briefId, event: "merged", actor: steward, amount_usd: 36.87 }],
  ];
  const end = steps.findIndex(([name]) => name === upTo);
  assert.ok(end >= 0, `unknown step ${upTo}`);
  return steps.slice(0, end + 1).map(([, record]) => record);
}

/** A git repo with briefs/<GOOD> and a ledger up to `upTo`, committed on main. */
function repoAt(upTo, { brief = GOOD } = {}) {
  const cwd = tempDir();
  git(cwd, "init", "-q", "-b", "main");
  mkdirSync(join(cwd, "briefs"));
  writeFileSync(join(cwd, "briefs", "2026-12-001.md"), brief);
  writeFileSync(join(cwd, "briefs", "README.md"), "Briefs live here.\n");
  if (upTo) appendRecords(join(cwd, "ledger"), lifecycle(upTo));
  git(cwd, "add", "-A");
  git(cwd, "commit", "-q", "-m", "base");
  return cwd;
}

const editBrief = (cwd) => writeFileSync(join(cwd, "briefs", "2026-12-001.md"), GOOD.replace("Write one test", "Write two tests"));
const rules = (list) => list.map((e) => e.rule).sort();

describe("checkBriefs: shape", () => {
  it("passes a valid brief with an empty ledger", () => {
    const cwd = tempDir();
    cpSync(join(fixtures, "good"), join(cwd, "briefs"), { recursive: true });
    const result = checkBriefs({ cwd });
    assert.deepEqual(result, { errors: [], warnings: [] });
  });

  it("passes with no briefs directory and no ledger", () => {
    assert.deepEqual(checkBriefs({ cwd: tempDir() }), { errors: [], warnings: [] });
  });

  it("reports every section 3 shape rule, the file name and duplicate ids, and skips README.md", () => {
    const cwd = tempDir();
    cpSync(join(fixtures, "bad"), join(cwd, "briefs"), { recursive: true });
    const { errors, warnings } = checkBriefs({ cwd });
    assert.deepEqual(warnings, []);
    const by = (file) => rules(errors.filter((e) => e.file === `briefs/${file}`));
    assert.deepEqual(by("2026-12-001.md"), ["state-key"]);
    assert.deepEqual(by("2026-12-002.md"), ["file-name", "funder", "heading", "proposer-reviewer"]);
    assert.deepEqual(by("2026-12-003.md"), ["budget", "duplicate-id", "file-name", "heading", "kind"]);
    assert.equal(errors.filter((e) => e.file.endsWith("README.md")).length, 0);
    for (const e of errors) assert.ok(e.message.length > 0);
  });

  it("allows a funder only while a policy_amended record allows funders", () => {
    const cwd = tempDir();
    mkdirSync(join(cwd, "briefs"));
    writeFileSync(join(cwd, "briefs", "2026-12-001.md"), GOOD.replace("funder: null", 'funder: "@a-funder"'));
    assert.deepEqual(rules(checkBriefs({ cwd }).errors), ["funder"]);
    const amend = (allows, revokes, at) => ({ at, event: "policy_amended", actor: steward, ...(allows ? { allows } : {}), ...(revokes ? { revokes } : {}), reason: "Test." });
    appendRecords(join(cwd, "ledger"), [amend(["funders"], null, "2026-12-01T10:00:00Z")]);
    assert.deepEqual(checkBriefs({ cwd }).errors, []);
    appendRecords(join(cwd, "ledger"), [amend(null, ["funders"], "2026-12-01T11:00:00Z")]);
    assert.deepEqual(rules(checkBriefs({ cwd }).errors), ["funder"]);
  });

  it("warns when a proposed brief has no file, and fails once it is past proposed", () => {
    const cwd = tempDir();
    appendRecords(join(cwd, "ledger"), lifecycle("proposed"));
    let result = checkBriefs({ cwd });
    assert.deepEqual(result.errors, []);
    assert.deepEqual(rules(result.warnings), ["missing-file"]);
    appendRecords(join(cwd, "ledger"), lifecycle("eligible").slice(1));
    result = checkBriefs({ cwd });
    assert.deepEqual(rules(result.errors), ["missing-file"]);
    assert.match(result.errors[0].message, /2026-12-001.*eligible/);
  });

  it("accepts the core fixture ledger and brief", () => {
    const core = fileURLToPath(new URL("./fixtures/core/", import.meta.url));
    assert.deepEqual(checkBriefs({ cwd: core }), { errors: [], warnings: [] });
  });
});

describe("checkBriefs: change rules against --base", () => {
  it("allows changes before eligibility", () => {
    for (const state of ["proposed", "reviewer_committed"]) {
      const cwd = repoAt(state);
      editBrief(cwd);
      assert.deepEqual(checkBriefs({ cwd, base: "main" }).errors, [], state);
    }
  });

  it("allows an unchanged brief in any state", () => {
    const cwd = repoAt("merged");
    writeFileSync(join(cwd, "briefs", "README.md"), "Briefs live here, still.\n");
    assert.deepEqual(checkBriefs({ cwd, base: "main" }).errors, []);
  });

  it("fails a change while eligible unless the same diff adds prompt_reopened", () => {
    const cwd = repoAt("eligible");
    editBrief(cwd);
    let { errors } = checkBriefs({ cwd, base: "main" });
    assert.deepEqual(rules(errors), ["change-eligible"]);
    assert.equal(errors[0].file, "briefs/2026-12-001.md");
    appendRecords(join(cwd, "ledger"), [{ at: "2026-12-01T14:00:00Z", brief: "2026-12-001", event: "prompt_reopened", actor: reviewer, reason: "Prompt needs a second test." }]);
    ({ errors } = checkBriefs({ cwd, base: "main" }));
    assert.deepEqual(errors, []);
  });

  it("does not take a prompt_reopened already on the base as this diff's", () => {
    const cwd = repoAt("eligible");
    appendRecords(join(cwd, "ledger"), [
      { at: "2026-12-01T14:00:00Z", brief: "2026-12-001", event: "prompt_reopened", actor: reviewer, reason: "Reopened." },
      { at: "2026-12-01T14:10:00Z", brief: "2026-12-001", event: "prompt_approved", actor: reviewer, prompt_sha256: SHA, max_usd: 40, max_runs: 3 },
    ]);
    git(cwd, "add", "-A");
    git(cwd, "commit", "-q", "-m", "reopen and approve again");
    editBrief(cwd);
    assert.deepEqual(rules(checkBriefs({ cwd, base: "main" }).errors), ["change-eligible"]);
  });

  it("fails any change from selected to returned and in awaiting_reviewer, even with prompt_reopened", () => {
    for (const state of ["selected", "running", "run_finished", "pr_opened"]) {
      const cwd = repoAt(state);
      editBrief(cwd);
      appendRecords(join(cwd, "ledger"), [{ at: "2026-12-04T10:00:00Z", brief: "2026-12-001", event: "prompt_reopened", actor: reviewer, reason: "Too late." }]);
      const { errors } = checkBriefs({ cwd, base: "main" });
      assert.deepEqual(rules(errors), ["change-selected"], state);
      assert.match(errors[0].message, new RegExp(`while it is ${state}`));
    }
    const cwd = repoAt("pr_opened");
    appendRecords(join(cwd, "ledger"), [{ at: "2026-12-10T10:00:00Z", brief: "2026-12-001", event: "reviewer_released", actor: steward, prior_state: "pr_opened", reason: "Lapsed." }]);
    git(cwd, "add", "-A");
    git(cwd, "commit", "-q", "-m", "release");
    editBrief(cwd);
    assert.match(checkBriefs({ cwd, base: "main" }).errors[0].message, /while it is awaiting_reviewer/);
  });

  it("fails any change, including deletion, after merged, rejected or abandoned", () => {
    let cwd = repoAt("merged");
    editBrief(cwd);
    assert.deepEqual(rules(checkBriefs({ cwd, base: "main" }).errors), ["change-ended"]);

    cwd = repoAt("merged");
    unlinkSync(join(cwd, "briefs", "2026-12-001.md"));
    const { errors } = checkBriefs({ cwd, base: "main" });
    assert.ok(rules(errors).includes("change-ended"));
    assert.match(errors.find((e) => e.rule === "change-ended").message, /deletes brief 2026-12-001 after it was merged/);

    cwd = repoAt("reviewer_committed");
    appendRecords(join(cwd, "ledger"), [{ at: "2026-12-01T14:00:00Z", brief: "2026-12-001", event: "rejected", actor: steward, reason: "Out of scope." }]);
    git(cwd, "add", "-A");
    git(cwd, "commit", "-q", "-m", "reject");
    editBrief(cwd);
    assert.deepEqual(rules(checkBriefs({ cwd, base: "main" }).errors), ["change-ended"]);
  });

  it("checks committed changes on a branch as well as the working tree", () => {
    const cwd = repoAt("selected");
    git(cwd, "switch", "-q", "-c", "edit");
    editBrief(cwd);
    git(cwd, "commit", "-q", "-am", "edit the brief");
    assert.deepEqual(rules(checkBriefs({ cwd, base: "main" }).errors), ["change-selected"]);
  });

  it("follows a brief renamed to another file through its base front matter id", () => {
    const cwd = repoAt("selected");
    const text = readFileSync(join(cwd, "briefs", "2026-12-001.md"), "utf8");
    unlinkSync(join(cwd, "briefs", "2026-12-001.md"));
    writeFileSync(join(cwd, "briefs", "2026-12-002.md"), text.replace("id: 2026-12-001", "id: 2026-12-002"));
    const { errors } = checkBriefs({ cwd, base: "main" });
    assert.ok(rules(errors).includes("change-selected"));
  });

  it("allows a new brief file", () => {
    const cwd = repoAt("merged");
    writeFileSync(join(cwd, "briefs", "2026-12-002.md"), GOOD.replace("id: 2026-12-001", "id: 2026-12-002"));
    assert.deepEqual(checkBriefs({ cwd, base: "main" }).errors, []);
  });

  it("reports a base it cannot read", () => {
    const cwd = repoAt("proposed");
    const { errors } = checkBriefs({ cwd, base: "no-such-ref" });
    assert.deepEqual(rules(errors), ["base"]);
    assert.match(errors[0].message, /no-such-ref/);
  });
});

describe("check-briefs CLI", () => {
  it("exits 0 when clean, 1 with errors, 2 on bad arguments", () => {
    const out = [];
    const log = (line) => out.push(line);
    const good = tempDir();
    cpSync(join(fixtures, "good"), join(good, "briefs"), { recursive: true });
    assert.equal(main([], { cwd: good, log, error: log }), 0);
    assert.match(out.at(-1), /check-briefs: ok/);

    const bad = tempDir();
    cpSync(join(fixtures, "bad"), join(bad, "briefs"), { recursive: true });
    out.length = 0;
    assert.equal(main(["--dir", "briefs", "--ledger", "ledger"], { cwd: bad, log, error: log }), 1);
    assert.ok(out.some((line) => line.startsWith("briefs/2026-12-001.md: state-key: ")));

    out.length = 0;
    assert.equal(main(["--base"], { cwd: good, log, error: log }), 2);
    assert.equal(main(["--nope"], { cwd: good, log, error: log }), 2);
  });

  it("runs as a script with --base", () => {
    const cwd = repoAt("selected");
    editBrief(cwd);
    const script = fileURLToPath(new URL("../scripts/check-briefs.mjs", import.meta.url));
    let status = 0;
    let stderr = "";
    try {
      execFileSync(process.execPath, [script, "--base", "main"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      status = error.status;
      stderr = error.stderr;
    }
    assert.equal(status, 1);
    assert.match(stderr, /briefs\/2026-12-001\.md: change-selected: /);
  });
});
