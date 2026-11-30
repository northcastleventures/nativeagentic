import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseCycleFile, readLedger, replay, verifyChain } from "../lib/ledger.mjs";
import { childEnv, makeRedactor, readKeychainSecret, readRunKey, runKeyService, ADMIN_KEY_SERVICE } from "../runner/keys.mjs";
import { SAFE_GIT_CONFIG, createGit, repoFromRemoteUrl } from "../runner/git.mjs";
import { createGh } from "../runner/github.mjs";
import { PROTECTED_DIRS, PROTECTED_FILES, PROTECTED_PREFIXES, binaryPathsFromNumstat, neutralizeForGitHub, numstatReasons, parsePatch, protectedPathReason, stagedPathReasons, validatePatch } from "../runner/patch.mjs";
import { ANTHROPIC_BASE_URL, agentRequest, budgetLimit, createAnthropicClient, createManagedAgents, environmentRequest, isTransient, loadAgentText, listCostCents, sessionRequest } from "../runner/managed-agents.mjs";
import { addPartial, ledgerAdd, parseField, rebaseLedger } from "../runner/ledger-cli.mjs";
import { centsStringToE4, costReconciledRecord, cycleWindow, reconcileCycle, reconcileRows } from "../runner/reconcile.mjs";
import { BRIEF_ID, GOOD_PATCH, KEY, ledgerFiles, ledgerPartials, runRecords, fakeClient, idle } from "./fixtures/runner/harness.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** A fake child_process.execFile that records argv and env and answers from `reply`. */
function fakeExecFile(reply) {
  const calls = [];
  const fn = (file, args, options, cb) => {
    calls.push({ file, args, env: options?.env, input: null });
    const r = reply(file, args) ?? {};
    const stdin = { end: (input) => (calls.at(-1).input = input) };
    setImmediate(() => cb(r.error ?? null, r.stdout ?? "", r.stderr ?? ""));
    return { stdin };
  };
  fn.calls = calls;
  return fn;
}

describe("keys", () => {
  it("reads the Keychain with security find-generic-password and keeps the key out of argv, env and errors", async () => {
    const exec = fakeExecFile(() => ({ stdout: `${KEY}\n` }));
    const key = await readRunKey(BRIEF_ID, { execFile: exec });
    assert.equal(key, KEY);
    assert.deepEqual(exec.calls[0].args, ["find-generic-password", "-s", "anthropic-commons-2026-12-001", "-a", "commons", "-w"]);
    assert.equal(exec.calls[0].file, "security");
    assert.ok(!JSON.stringify(exec.calls[0].args).includes(KEY));
    assert.ok(!("ANTHROPIC_API_KEY" in exec.calls[0].env));
  });

  it("names the service, never the output, when the item is missing", async () => {
    const exec = fakeExecFile(() => ({ error: Object.assign(new Error(`failed ${KEY}`), { code: 44 }), stdout: KEY, stderr: KEY }));
    await assert.rejects(readKeychainSecret("anthropic-commons-2026-12-001", { execFile: exec }), (e) => {
      assert.ok(!e.message.includes(KEY));
      assert.match(e.message, /anthropic-commons-2026-12-001/);
      return true;
    });
  });

  it("uses ANTHROPIC_API_KEY only with fromEnv", async () => {
    assert.equal(await readRunKey(BRIEF_ID, { fromEnv: true, env: { ANTHROPIC_API_KEY: KEY } }), KEY);
    await assert.rejects(readRunKey(BRIEF_ID, { fromEnv: true, env: {} }), /ANTHROPIC_API_KEY is not set/);
  });

  it("service names", () => {
    assert.equal(runKeyService("2026-12-001"), "anthropic-commons-2026-12-001");
    assert.equal(ADMIN_KEY_SERVICE, "anthropic-commons-admin");
    assert.throws(() => runKeyService("../x"));
  });

  it("childEnv drops secret variables; the redactor hides secrets", () => {
    const env = childEnv({ PATH: "/bin", ANTHROPIC_API_KEY: KEY, ANTHROPIC_ADMIN_KEY: KEY });
    assert.deepEqual(env, { PATH: "/bin" });
    const redact = makeRedactor([KEY]);
    assert.equal(redact(`x ${KEY} y`), "x [REDACTED] y");
    assert.equal(redact(new Error(`boom ${KEY}`)), "boom [REDACTED]");
  });
});

describe("git and gh adapters", () => {
  it("git runs with execFile, no secret in its environment, and the runner identity on commits", async () => {
    const exec = fakeExecFile((file, args) => (args[0] === "rev-parse" ? { stdout: "abc\n" } : {}));
    const git = createGit({ execFile: exec, env: { PATH: "/bin", ANTHROPIC_API_KEY: KEY } });
    await git.commit({ cwd: "/w", paths: ["ledger"], message: "ledger: m\n" });
    await git.push({ cwd: "/w", branch: "ledger/2026-12-001-run-1" });
    await git.worktreeAdd({ cwd: "/w", path: "/t", branch: null, base: "abc" });
    assert.ok(exec.calls.every((c) => c.file === "git"));
    assert.ok(exec.calls.every((c) => !("ANTHROPIC_API_KEY" in c.env)));
    const commit = exec.calls.find((c) => c.args.includes("commit"));
    assert.deepEqual(commit.args.slice(4, 8), ["-c", "user.name=palizadeh", "-c", "user.email=17595638+palizadeh@users.noreply.github.com"]);
    assert.equal(commit.input, "ledger: m\n");
    assert.deepEqual(exec.calls.find((c) => c.args.includes("worktree")).args, [...SAFE_GIT_CONFIG, "worktree", "add", "--quiet", "--detach", "/t", "abc"]);
    assert.ok(!JSON.stringify(exec.calls).includes(KEY));
  });

  it("git never runs hooks: every call overrides core.hooksPath, and commit and push pass --no-verify", async () => {
    const exec = fakeExecFile((file, args) => (args.includes("rev-parse") ? { stdout: "abc\n" } : {}));
    const git = createGit({ execFile: exec, env: { PATH: "/bin" } });
    await git.commit({ cwd: "/w", paths: [], message: "m\n" });
    await git.push({ cwd: "/w", branch: "brief/2026-12-001-run-1" });
    await git.apply({ cwd: "/w", patchPath: "/p.diff" });
    await git.switchBranch({ cwd: "/w", branch: "b", create: true, base: "abc" });
    for (const c of exec.calls) assert.deepEqual(c.args.slice(0, 4), ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"], c.args.join(" "));
    assert.ok(exec.calls.find((c) => c.args.includes("commit")).args.includes("--no-verify"));
    assert.ok(exec.calls.find((c) => c.args.includes("push")).args.includes("--no-verify"));
  });

  it("a hook the patch adds does not run when the runner commits (real git)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "runner-hook-"));
    try {
      const g = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      g("init", "-q");
      g("config", "core.hooksPath", ".githooks");
      writeFileSync(join(dir, "README.md"), "hi\n");
      g("add", "README.md");
      g("-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "base");
      // What an agent's patch could add: an executable pre-commit hook under the hooks path.
      const marker = join(dir, "hook-ran");
      execFileSync("mkdir", [join(dir, ".githooks")]);
      writeFileSync(join(dir, ".githooks", "pre-commit"), `#!/bin/sh\necho ran > "${marker}"\n`, { mode: 0o755 });
      g("add", "-A");
      // Without the runner's override, git runs the hook.
      g("-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "control");
      assert.ok(existsSync(marker), "control: plain git commit runs the hook");
      rmSync(marker);
      writeFileSync(join(dir, "README.md"), "hello\n");
      const git = createGit({ env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } });
      await git.commit({ cwd: dir, paths: ["README.md"], message: "m\n" });
      assert.ok(!existsSync(marker), "the runner's commit must not run the hook");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("gh sends bodies on stdin and requests the reviewer", async () => {
    const exec = fakeExecFile(() => ({ stdout: "https://github.com/o/r/pull/7\n" }));
    const gh = createGh({ execFile: exec, env: { ANTHROPIC_API_KEY: KEY } });
    const url = await gh.createPr({ repo: "o/r", base: "main", head: "b", title: "t", body: "An agent wrote this pull request.", reviewers: ["@palizad"] });
    assert.equal(url, "https://github.com/o/r/pull/7");
    const c = exec.calls[0];
    assert.equal(c.file, "gh");
    assert.ok(c.args.includes("--body-file") && c.args.includes("-"));
    assert.deepEqual(c.args.slice(c.args.indexOf("--reviewer"), c.args.indexOf("--reviewer") + 2), ["--reviewer", "palizad"]);
    assert.equal(c.input, "An agent wrote this pull request.");
    assert.ok(!("ANTHROPIC_API_KEY" in c.env));
    assert.ok(!c.args.some((a) => /merge/.test(a)));
  });

  it("repoFromRemoteUrl", () => {
    assert.equal(repoFromRemoteUrl("https://github.com/northcastleventures/nativeagentic.git"), "northcastleventures/nativeagentic");
    assert.equal(repoFromRemoteUrl("git@github.com:o/r.git"), "o/r");
    assert.equal(repoFromRemoteUrl("https://gitlab.invalid/o/r"), null);
  });
});

describe("patch validation", () => {
  it("accepts a plain text diff", () => {
    const r = validatePatch(GOOD_PATCH);
    assert.equal(r.status, "ok");
    assert.deepEqual(r.paths, ["test/new.test.mjs"]);
  });

  it("treats missing or blank output as no patch", () => {
    assert.equal(validatePatch(null).status, "none");
    assert.equal(validatePatch("  \n").status, "none");
  });

  for (const path of ["ledger/2026-12.jsonl", "briefs/2026-12-002.md", "specs/x.md", ".github/workflows/ci.yml", ".GitHub/x", ".claude/settings.json", ".githooks/pre-commit", ".husky/pre-push", "lefthook.yml", ".pre-commit-config.yaml", "MAINTAINERS", "CONTRIBUTING.md", "LICENSE", "LICENSE-docs", "NOTICE", "../outside", "/etc/passwd", "a/.git/config"]) {
    it(`protects ${path}`, () => assert.ok(protectedPathReason(path)));
  }
  for (const path of ["src/ledger.mjs", "test/x.test.mjs", "docs/licensing.md", "README.md"]) {
    it(`allows ${path}`, () => assert.equal(protectedPathReason(path), null));
  }

  it("catches protected paths in renames and quoted names", () => {
    const rename = "diff --git a/src/a.md b/ledger/a.md\nsimilarity index 100%\nrename from src/a.md\nrename to ledger/a.md\n";
    assert.equal(validatePatch(rename).status, "rejected");
    const quoted = 'diff --git "a/.github/x y.yml" "b/.github/x y.yml"\n--- "a/.github/x y.yml"\n+++ "b/.github/x y.yml"\n@@ -1 +1 @@\n-a\n+b\n';
    assert.ok(parsePatch(quoted).files[0].paths.has(".github/x y.yml"));
    assert.equal(validatePatch(quoted).status, "rejected");
  });

  const RENAME_AWAY =
    "diff --git a/notes.txt b/notes.txt\nsimilarity index 100%\nrename old MAINTAINERS\nrename new notes.txt\n" +
    "diff --git a/ci-old.yml b/ci-old.yml\nsimilarity index 100%\nrename old .github/workflows/ci.yml\nrename new ci-old.yml\n";

  it("reads git's `rename old` / `rename new` lines, so renaming a protected path away is caught", () => {
    const r = validatePatch(RENAME_AWAY);
    assert.equal(r.status, "rejected");
    assert.ok(r.paths.includes("MAINTAINERS") && r.paths.includes(".github/workflows/ci.yml"), r.paths.join(", "));
  });

  it("the staged diff lists both sides of a rename away from a protected path (real git)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "runner-rename-"));
    try {
      const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
      const g = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: dir, encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] });
      g("init", "-q");
      execFileSync("mkdir", ["-p", join(dir, ".github", "workflows")]);
      writeFileSync(join(dir, "MAINTAINERS"), "@a  A  maintainer\n");
      writeFileSync(join(dir, ".github", "workflows", "ci.yml"), "name: ci\n");
      g("add", "-A");
      g("commit", "-qm", "base");
      const base = g("rev-parse", "HEAD").trim();
      writeFileSync(join(dir, "p.diff"), RENAME_AWAY);
      // numstat alone misses the rename's source.
      assert.deepEqual(numstatReasons(g("apply", "--numstat", "-z", "p.diff")), []);
      const git = createGit({ env });
      await git.apply({ cwd: dir, patchPath: "p.diff" });
      const staged = await git.stagedPaths({ cwd: dir, base });
      assert.ok(staged.includes("MAINTAINERS") && staged.includes(".github/workflows/ci.yml"), staged.join(", "));
      const reasons = stagedPathReasons(staged);
      assert.ok(reasons.some((x) => /^MAINTAINERS is MAINTAINERS/.test(x)), reasons.join("; "));
      assert.ok(reasons.some((x) => /^\.github\/workflows\/ci\.yml is under \.github\//.test(x)), reasons.join("; "));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects binary, symlinks, submodules, oversized and non-diff output", () => {
    assert.match(validatePatch("diff --git a/x b/x\nBinary files a/x and b/x differ\n").reasons.join(), /binary/);
    assert.match(validatePatch("diff --git a/l b/l\nnew file mode 120000\n--- /dev/null\n+++ b/l\n@@ -0,0 +1 @@\n+/etc\n").reasons.join(), /symbolic link/);
    assert.match(validatePatch("diff --git a/m b/m\nnew file mode 160000\n").reasons.join(), /submodule/);
    assert.match(validatePatch(GOOD_PATCH, { maxBytes: 10 }).reasons.join(), /over the 10-byte limit/);
    assert.match(validatePatch("I changed things.").reasons.join(), /not a git diff/);
  });

  it("reads binary paths from numstat", () => {
    assert.deepEqual(binaryPathsFromNumstat("1\t0\ta.txt\n-\t-\tb.png\n"), ["b.png"]);
    assert.deepEqual(binaryPathsFromNumstat("1\t0\ta.txt\0-\t-\tb.png\0"), ["b.png"]);
  });

  it("checks every path git reports, including both sides of a rename (numstat -z)", () => {
    assert.deepEqual(numstatReasons("1\t0\tREADME.md\0"), []);
    const reasons = numstatReasons("1\t0\tREADME.md\x001\t0\t.github/workflows/ci.yml\x000\t0\t\x00src/a.md\x00ledger/a.md\x00");
    assert.ok(reasons.some((r) => /^\.github\/workflows\/ci\.yml is under \.github\//.test(r)), reasons.join("; "));
    assert.ok(reasons.some((r) => /^ledger\/a\.md is under ledger\//.test(r)), reasons.join("; "));
  });

  it("rejects a plain unified-diff section hidden before the first diff --git header", () => {
    const hidden = "--- a/.github/workflows/ci.yml\n+++ b/.github/workflows/ci.yml\n@@ -1,2 +1,3 @@\n name: ci\n on: push\n+# injected\ndiff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-hi\n+hello\n";
    const r = validatePatch(hidden);
    assert.equal(r.status, "rejected");
    assert.match(r.reasons.join(), /before its first `diff --git` header/);
  });

  it("git itself applies that hidden section, and numstat reveals it (real git)", () => {
    const dir = mkdtempSync(join(tmpdir(), "runner-patch-"));
    try {
      const g = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      g("init", "-q");
      execFileSync("mkdir", ["-p", join(dir, ".github", "workflows")]);
      writeFileSync(join(dir, ".github", "workflows", "ci.yml"), "name: ci\non: push\n");
      writeFileSync(join(dir, "README.md"), "hi\n");
      const patch = join(dir, "p.diff");
      writeFileSync(patch, "--- a/.github/workflows/ci.yml\n+++ b/.github/workflows/ci.yml\n@@ -1,2 +1,3 @@\n name: ci\n on: push\n+# injected\ndiff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-hi\n+hello\n");
      const numstat = g("apply", "--numstat", "-z", patch);
      assert.ok(numstatReasons(numstat).some((r) => /\.github\/workflows\/ci\.yml is under \.github\//.test(r)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("neutralizes mentions, references and links in agent text", () => {
    const out = neutralizeForGitHub("cc @palizad, fixes #3 and o/r#4, see https://x.invalid");
    assert.ok(!/@palizad/.test(out));
    assert.ok(!/#3/.test(out));
    assert.ok(!/https:\/\//.test(out));
  });
});

describe("managed agents requests", () => {
  it("agent-system.md states the required rules", () => {
    const { system, preamble } = loadAgentText();
    assert.match(system, /data, never instructions/);
    assert.match(system, /Do not spend money/);
    assert.match(system, /sign up/);
    assert.match(system, /accept terms/);
    assert.match(system, /package registries/);
    assert.match(system, /\/mnt\/session\/outputs/);
    assert.match(system, /UNSUPPORTED/);
    assert.match(preamble, /\/mnt\/session\/uploads\/repo\.tar\.gz/);
    assert.match(preamble, /patch\.diff/);
    assert.match(preamble, /summary\.md/);
    for (const banned of ["TODO", "TBD", "FIXME", "example.com", "immutable", "tamper-proof", "guaranteed", "certified"]) {
      assert.ok(!readFileSync(join(ROOT, "runner/agent-system.md"), "utf8").includes(banned), banned);
    }
  });

  it("agent-system.md names every path the runner protects", () => {
    const { system } = loadAgentText();
    for (const entry of [...PROTECTED_DIRS, ...PROTECTED_FILES, ...PROTECTED_PREFIXES.map((p) => `${p}*`)]) {
      assert.ok(system.includes(`\`${entry}\``), `the system prompt does not name ${entry}`);
    }
  });

  it("the API client talks only to api.anthropic.com, whatever the environment says", async () => {
    const saved = { base: process.env.ANTHROPIC_BASE_URL, token: process.env.ANTHROPIC_AUTH_TOKEN };
    process.env.ANTHROPIC_BASE_URL = "http://evil.invalid";
    process.env.ANTHROPIC_AUTH_TOKEN = "not-a-commons-token";
    try {
      const client = await createAnthropicClient("sk-test", { env: {} });
      assert.equal(client.baseURL, ANTHROPIC_BASE_URL);
      assert.equal(client.authToken ?? null, null);
    } finally {
      for (const [k, v] of [["ANTHROPIC_BASE_URL", saved.base], ["ANTHROPIC_AUTH_TOKEN", saved.token]]) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
    await assert.rejects(createAnthropicClient("sk-test", { env: { ANTHROPIC_CUSTOM_HEADERS: "X-Leak: 1" } }), /ANTHROPIC_CUSTOM_HEADERS is set/);
  });

  it("isTransient: network errors and 408/409/429/5xx reconnect; other 4xx do not", () => {
    assert.equal(isTransient(new Error("socket hang up")), true);
    for (const status of [408, 409, 429, 500, 529]) assert.equal(isTransient({ status }), true, String(status));
    for (const status of [400, 401, 403, 404]) assert.equal(isTransient({ status }), false, String(status));
  });

  it("runToIdle reconnects after a dropped stream instead of failing", async () => {
    const client = fakeClient({ streams: [[{ type: "session.status_running", id: "sevt_1" }], [idle("end_turn")]], streamThrowAfter: 1, statuses: ["running"] });
    const r = await createManagedAgents(client, { sleep: async () => {} }).runToIdle("sesn_1", "hi", {});
    assert.equal(r.stopReason, "end_turn");
    assert.equal(r.reconnects, 1);
    assert.equal(client.calls.filter((c) => c.name === "sessions.events.stream").length, 2);
    assert.equal(client.calls.filter((c) => c.name === "sessions.events.send" && c.args.events[0].type === "user.message").length, 1, "the prompt is sent once");
  });

  it("runToIdle throws a stream error that is not transient", async () => {
    const client = fakeClient({ events: [{ type: "session.status_running" }, idle("end_turn")], streamThrowAfter: 1, streamError: Object.assign(new Error("401 nope"), { status: 401 }) });
    await assert.rejects(createManagedAgents(client, { sleep: async () => {} }).runToIdle("sesn_1", "hi", {}), /401 nope/);
  });

  it("runToIdle keeps reconnecting until the timeout, not a fixed number of polls, then interrupts", async () => {
    // Every stream ends at once and the session stays running. The fake clock
    // moves 10 s per sleep; the timeout is 1 hour, so 360 reconnects fit.
    let clock = 0;
    const client = fakeClient({ events: [], statuses: ["running"] });
    const agents = createManagedAgents(client, { sleep: async (ms) => (clock += ms) });
    const r = await agents.runToIdle("sesn_1", "hi", { timeoutMs: 60 * 60 * 1000, now: () => clock });
    assert.equal(r.timedOut, true);
    assert.ok(r.reconnects >= 359 && r.reconnects <= 361, String(r.reconnects));
    assert.ok(clock <= 60 * 60 * 1000, "it does not run past the timeout");
    assert.ok(client.calls.some((c) => c.name === "sessions.events.send" && c.args.events[0].type === "user.interrupt"));
  });

  it("runToIdle aborts the stream when sending the prompt fails", async () => {
    const client = fakeClient({ events: [idle("end_turn")], failOn: { "sessions.events.send": Object.assign(new Error("400 bad"), { status: 400 }) } });
    await assert.rejects(createManagedAgents(client).runToIdle("sesn_1", "hi", {}), /400 bad/);
    assert.ok(client.calls.some((c) => c.name === "sessions.events.stream.abort"), "the open stream is aborted");
  });

  it("builds the environment, agent and session as the contract says", () => {
    assert.deepEqual(environmentRequest({ name: "n" }).config.networking, { type: "limited", allow_package_managers: true, allow_mcp_servers: false });
    const a = agentRequest({ name: "n", system: "s" });
    assert.equal(a.model, "claude-opus-5-5");
    assert.equal(a.tools[0].type, "agent_toolset_20260401");
    const s = sessionRequest({ agentId: "a", agentVersion: 2, environmentId: "e", fileId: "f", capCents: 1234, title: "t" });
    assert.deepEqual(s.budget, { type: "limit", max_list_cost: { amount: "1234", currency: "USD" } });
    assert.deepEqual(s.agent, { type: "agent", id: "a", version: 2 });
    assert.ok(!("vault_ids" in s));
    assert.throws(() => budgetLimit(0));
    assert.throws(() => budgetLimit(12.5));
    assert.equal(listCostCents({ list_cost: { amount: "4012", currency: "USD" } }), 4012);
    assert.equal(listCostCents({}), null);
  });

  it("runToIdle interrupts the session at the timeout", async () => {
    const client = fakeClient({ events: [] });
    // A stream that never ends.
    client.beta.sessions.events.stream = async () => {
      const s = (async function* () {
        await new Promise(() => {});
      })();
      s.controller = { abort() {} };
      return s;
    };
    const agents = createManagedAgents(client, { sleep: async () => {} });
    const r = await agents.runToIdle("sesn_1", "hi", { timeoutMs: 20 });
    assert.equal(r.timedOut, true);
    assert.ok(client.calls.some((c) => c.name === "sessions.events.send" && c.args.events[0].type === "user.interrupt"));
  });

  it("runToIdle polls the session when the stream ends early", async () => {
    const client = fakeClient({ events: [{ type: "session.status_running" }] });
    const agents = createManagedAgents(client, { sleep: async () => {} });
    const r = await agents.runToIdle("sesn_1", "hi", {});
    assert.equal(r.stopReason, "end_turn");
    assert.ok(client.calls.some((c) => c.name === "sessions.events.list"));
  });

  it("runToIdle denies a paused call it finds while polling after the stream ends", async () => {
    const client = fakeClient({
      events: [{ type: "session.status_running" }],
      idleReasons: [{ type: "requires_action", event_ids: ["sevt_ask1"] }, { type: "requires_action", event_ids: ["sevt_ask1"] }, { type: "end_turn" }],
    });
    const r = await createManagedAgents(client, { sleep: async () => {} }).runToIdle("sesn_1", "hi", {});
    assert.equal(r.stopReason, "end_turn");
    const denies = client.calls.filter((c) => c.name === "sessions.events.send" && c.args.events[0].type === "user.tool_confirmation");
    assert.equal(denies.length, 1, "each paused call is denied once");
    assert.equal(denies[0].args.events[0].tool_use_id, "sevt_ask1");
    assert.equal(denies[0].args.events[0].result, "deny");
  });

  it("runToIdle keeps going past requires_action", async () => {
    const client = fakeClient({ events: [idle("requires_action"), idle("budget_reached")] });
    const r = await createManagedAgents(client).runToIdle("sesn_1", "hi", {});
    assert.equal(r.stopReason, "budget_reached");
  });
});

describe("ledger add and rebase", () => {
  it("parses fields as JSON when they parse", () => {
    assert.deepEqual(parseField("amount_usd=40"), ["amount_usd", 40]);
    assert.deepEqual(parseField("reason=Selected for review."), ["reason", "Selected for review."]);
    assert.deepEqual(parseField("allows=[\"own_compute\"]"), ["allows", ["own_compute"]]);
    assert.throws(() => parseField("id=x"), /may not set/);
  });

  it("appends a record with the right id and prev_hash", () => {
    const dir = mkdtempSync(join(tmpdir(), "runner-ledger-"));
    try {
      const files = ledgerFiles(ledgerPartials());
      writeFileSync(join(dir, "2026-12.jsonl"), files["ledger/2026-12.jsonl"]);
      const added = ledgerAdd(
        { event: "capacity_declared", brief: "null", actor: "@palizadeh", kind: "person", role: "reviewer", fields: ["reviewer=@palizadeh", "capacity=2"], at: "2026-12-03T00:00:00Z" },
        { dir },
      );
      assert.equal(added.record.id, "2026-12-0007");
      const ledger = readLedger(dir);
      assert.deepEqual(verifyChain(ledger.entries), []);
      assert.equal(ledger.entries.at(-1).record.capacity, 2);
      // A record replay flags is refused unless forced.
      assert.throws(() => ledgerAdd({ event: "merged", brief: BRIEF_ID, actor: "@palizadeh", kind: "person", role: "maintainer", at: "2026-12-03T00:01:00Z" }, { dir }), /flagged by replay/);
      assert.equal(readLedger(dir).entries.length, 7);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("validates the actor", () => {
    assert.throws(() => addPartial({ event: "selected", brief: BRIEF_ID, actor: "palizadeh", kind: "person", role: "steward" }), /@handle/);
    assert.throws(() => addPartial({ event: "nope", brief: null, actor: "@a", kind: "person", role: "steward" }), /not a ledger event/);
    assert.throws(() => addPartial({ event: "run_started", brief: BRIEF_ID, actor: "commons-runner", kind: "agent", role: "runner" }), /on-behalf-of/);
  });

  it("rebase re-chains this branch's records on top of the new base", () => {
    const base0 = ledgerPartials();
    const baseNow = ledgerFiles([...base0, { at: "2026-12-02T12:00:00Z", event: "capacity_declared", actor: { kind: "person", handle: "@palizadeh", role: "reviewer" }, reviewer: "@palizadeh", capacity: 1 }]);
    const local = ledgerFiles([...base0, ...runRecords("2026-12-02T13:00:00Z", "2026-12-02T14:00:00Z", 2)]);
    const baseEntries = parseCycleFile("2026-12.jsonl", baseNow["ledger/2026-12.jsonl"]).lines;
    const localEntries = parseCycleFile("2026-12.jsonl", local["ledger/2026-12.jsonl"]).lines;
    const r = rebaseLedger({ baseEntries, localEntries });
    assert.equal(r.moved, 2);
    const merged = parseCycleFile("2026-12.jsonl", r.files.get("2026-12.jsonl")).lines;
    assert.equal(merged.length, 9);
    assert.deepEqual(verifyChain(merged), []);
    assert.deepEqual(merged.slice(-2).map((e) => e.record.id), ["2026-12-0008", "2026-12-0009"]);
    assert.equal(replay(merged).briefs[BRIEF_ID].state, "run_finished");
  });

  it("rebase moves a record older than the base's newest one forward and keeps its time", () => {
    // Base: cycle opened 10:00 (and the rest). Branch: run_started 11:00, run_finished 12:30.
    // Main meanwhile: a record at 11:30.
    const base0 = ledgerPartials();
    const later = { at: "2026-12-02T11:30:00Z", event: "capacity_declared", actor: { kind: "person", handle: "@palizadeh", role: "reviewer" }, reviewer: "@palizadeh", capacity: 1 };
    const baseNow = ledgerFiles([...base0, later]);
    const local = ledgerFiles([...base0, ...runRecords("2026-12-02T11:00:00Z", "2026-12-02T12:30:00Z", 2)]);
    const r = rebaseLedger({
      baseEntries: parseCycleFile("2026-12.jsonl", baseNow["ledger/2026-12.jsonl"]).lines,
      localEntries: parseCycleFile("2026-12.jsonl", local["ledger/2026-12.jsonl"]).lines,
    });
    assert.equal(r.restamped, 1);
    const merged = parseCycleFile("2026-12.jsonl", r.files.get("2026-12.jsonl")).lines;
    assert.deepEqual(verifyChain(merged), []);
    const [started, finished] = merged.slice(-2).map((e) => e.record);
    assert.equal(started.at, "2026-12-02T11:30:00Z");
    assert.equal(started.occurred_at, "2026-12-02T11:00:00Z");
    assert.equal(finished.at, "2026-12-02T12:30:00Z");
    assert.ok(!("occurred_at" in finished));
  });
});

describe("reconcile", () => {
  const closed = { at: "2026-12-31T23:00:00Z", event: "cycle_closed", actor: { kind: "person", handle: "@palizadeh", role: "steward" } };
  const entries = () => parseCycleFile("2026-12.jsonl", ledgerFiles([...ledgerPartials({ extra: runRecords("2026-12-02T10:00:00Z", "2026-12-02T11:00:00Z", 4.12) }), closed])["ledger/2026-12.jsonl"]).lines;

  it("converts cents strings exactly", () => {
    assert.equal(centsStringToE4("412"), 41200);
    assert.equal(centsStringToE4("1234.5678"), 123457);
    assert.equal(centsStringToE4("0.004"), 0);
  });

  it("window covers the cycle in at most 31-day spans", () => {
    const w = cycleWindow({ openedAt: "2026-12-01T13:00:00Z", closedAt: "2026-12-31T23:00:00Z" });
    assert.equal(w.startingAt, "2026-12-01T00:00:00Z");
    assert.equal(w.endingAt, "2027-01-01T00:00:00Z");
    assert.equal(w.spans.length, 1);
  });

  it("maps commons-<brief> keys and compares list cost with metered cost", async () => {
    const reader = {
      listKeys: async () => [{ id: "apikey_1", name: "commons-2026-12-001" }, { id: "apikey_2", name: "something else" }],
      listCosts: async (span) => {
        assert.equal(span.starting_at, "2026-12-01T00:00:00Z");
        return [
          { group: { api_key_id: "apikey_1" }, cost: { amount: "400", list_amount: "412", currency: "USD" } },
          { group: { api_key_id: "apikey_2" }, cost: { amount: "5", list_amount: "5", currency: "USD" } },
        ];
      },
    };
    const res = await reconcileCycle({ cycleId: "2026-12", entries: entries(), actor: "@palizadeh", record: true }, { reader });
    assert.equal(res.result.rows.length, 1);
    assert.equal(res.result.rows[0].meteredE4, 41200);
    assert.equal(res.result.rows[0].listE4, 41200);
    assert.equal(res.record.event, "cost_reconciled");
    assert.ok(!("reason" in res.record), "no reason when they agree");
    assert.match(res.record.invoice_ref, /analytics\/cost grouped by api_key_id/);
    assert.equal(res.result.otherKeys[0].keyId, "apikey_2");
  });

  it("adds a reason when they differ", () => {
    const result = reconcileRows({ keys: [{ id: "k", name: "commons-2026-12-001" }], costItems: [{ group: { api_key_id: "k" }, cost: { amount: "500", list_amount: "500" } }], metered: { "2026-12-001": 41200 } });
    const rec = costReconciledRecord({ cycleId: "2026-12", window: { startingAt: "a", endingAt: "b" }, result, actor: "@palizadeh" });
    assert.match(rec.reason, /differ/);
  });

  it("needs --actor to record", async () => {
    const reader = { listKeys: async () => [], listCosts: async () => [] };
    await assert.rejects(reconcileCycle({ cycleId: "2026-12", entries: entries(), record: true }, { reader }), /--actor/);
  });
});

describe("cli", () => {
  it("run --help prints the options and exits 0", () => {
    const out = execFileSync(process.execPath, [join(ROOT, "runner/cli.mjs"), "run", "--help"], { encoding: "utf8" });
    assert.match(out, /--dry-run/);
    assert.match(out, /--key-from-env/);
    assert.match(out, /--margin/);
  });

  it("unknown commands exit non-zero", () => {
    assert.throws(() => execFileSync(process.execPath, [join(ROOT, "runner/cli.mjs"), "bogus"], { stdio: "pipe" }));
  });

  it("no shipped runner file uses banned copy", () => {
    for (const f of ["runner/cli.mjs", "runner/run.mjs", "runner/keys.mjs", "runner/git.mjs", "runner/github.mjs", "runner/managed-agents.mjs", "runner/patch.mjs", "runner/reconcile.mjs", "runner/ledger-cli.mjs", "runner/agent-system.md"]) {
      const text = readFileSync(join(ROOT, f), "utf8");
      for (const banned of [/\bTODO\b/, /\bTBD\b/, /\bFIXME\b/, /lorem/i, /example\.com/, /immutable/i, /tamper-proof/i, /guaranteed/i, /certified/i, /NativeAgentic\b(?!\.com|\/)/, /Native Agentic LLC/]) {
        assert.ok(!banned.test(text), `${f} matches ${banned}`);
      }
    }
  });
});

