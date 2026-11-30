// Fakes for the runner tests: a ledger built in memory, a fake git, a fake gh
// and a fake Anthropic client. Nothing here touches the network.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promptSha256 } from "../../../lib/brief.mjs";
import { buildRecords } from "../../../lib/ledger.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const BRIEF_ID = "2026-12-001";
export const BRIEF_TEXT = readFileSync(join(HERE, "briefs", `${BRIEF_ID}.md`), "utf8");
export const MAINTAINERS_TEXT = readFileSync(join(HERE, "MAINTAINERS"), "utf8");
export const PROMPT_SHA = promptSha256(BRIEF_TEXT);
export const COMMONS_REPO = "northcastleventures/nativeagentic";
export const MAIN_SHA = "1".repeat(40);
/** A fake key; the tests assert it never leaves the client constructor. */
export const KEY = "fake-commons-test-key-must-never-appear-0123456789";

const steward = { kind: "person", handle: "@palizadeh", role: "steward" };
const reviewer = { kind: "person", handle: "@palizad", role: "reviewer" };
const runner = { kind: "agent", handle: "commons-runner", role: "runner", on_behalf_of: "@palizadeh" };

/** The records up to `selected`, plus `extra` partials. */
export function ledgerPartials({ maxUsd = 40, maxRuns = 3, sha = PROMPT_SHA, extra = [] } = {}) {
  return [
    { at: "2026-12-01T13:00:00Z", event: "cycle_opened", actor: steward, phase: 0, pool_gross_usd: 200, carried_in_usd: 0, amount_usd: 200, reason: "Test cycle." },
    { at: "2026-12-01T13:05:00Z", event: "capacity_declared", actor: reviewer, reviewer: "@palizad", capacity: 3 },
    { at: "2026-12-01T13:10:00Z", brief: BRIEF_ID, event: "proposed", actor: { kind: "person", handle: "@test-proposer", role: "proposer" } },
    { at: "2026-12-01T13:20:00Z", brief: BRIEF_ID, event: "reviewer_committed", actor: reviewer },
    { at: "2026-12-01T13:30:00Z", brief: BRIEF_ID, event: "prompt_approved", actor: reviewer, prompt_sha256: sha, max_usd: maxUsd, max_runs: maxRuns },
    { at: "2026-12-02T09:00:00Z", brief: BRIEF_ID, event: "selected", actor: steward, amount_usd: maxUsd, reason: "Test selection." },
    ...extra,
  ];
}

export const runRecords = (startAt, endAt, cost) => [
  { at: startAt, brief: BRIEF_ID, event: "run_started", actor: runner, prompt_sha256: PROMPT_SHA, model: "claude-opus-5-5", own_compute: false },
  { at: endAt, brief: BRIEF_ID, event: "run_finished", actor: runner, cost_usd: cost, own_compute: false },
];

/** { "ledger/2026-12.jsonl": text } for the partials. */
export function ledgerFiles(partials) {
  const built = buildRecords([], partials, {});
  const files = {};
  for (const b of built) files[`ledger/${b.file}`] = `${files[`ledger/${b.file}`] ?? ""}${b.line}\n`;
  return files;
}

export function walkFiles(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walkFiles(p));
    else out.push(p);
  }
  return out;
}

/** A fake git adapter over an in-memory origin/main tree. */
export function fakeGit({ tree, refs = {}, remoteBranches = [], applyCheck = { ok: true, error: null }, numstat = "1\t0\ttest/new.test.mjs", staged = ["test/new.test.mjs"], failPushOn = null } = {}) {
  /** The tree at a ref: `refs[ref]` when given, origin/main's tree otherwise. */
  const treeAt = (ref) => refs[ref] ?? tree;
  const calls = [];
  const commits = [];
  const pushes = [];
  const call = (name, args) => calls.push({ name, args });
  const git = {
    calls,
    commits,
    pushes,
    async fetch(a) {
      call("fetch", a);
    },
    async remoteRepo(a) {
      call("remoteRepo", a);
      return COMMONS_REPO;
    },
    async revParse(a) {
      call("revParse", a);
      return MAIN_SHA;
    },
    async listTree({ dir, ...a }) {
      call("listTree", { dir, ...a });
      return Object.keys(treeAt(a.ref))
        .filter((p) => p.startsWith(`${dir}/`))
        .map((p) => p.slice(dir.length + 1));
    },
    async showFile({ path, ...a }) {
      call("showFile", { path, ...a });
      return treeAt(a.ref)[path] ?? null;
    },
    async remoteBranchExists(a) {
      call("remoteBranchExists", a);
      return remoteBranches.includes(a.branch);
    },
    async localBranchExists(a) {
      call("localBranchExists", a);
      return false;
    },
    async worktreeAdd(a) {
      call("worktreeAdd", a);
      mkdirSync(a.path, { recursive: true });
      for (const [p, text] of Object.entries(treeAt(a.base))) {
        mkdirSync(dirname(join(a.path, p)), { recursive: true });
        writeFileSync(join(a.path, p), text);
      }
    },
    async worktreeRemove(a) {
      call("worktreeRemove", a);
    },
    async archive(a) {
      call("archive", a);
      writeFileSync(a.out, Buffer.from("fake tarball bytes"));
    },
    async applyCheck(a) {
      call("applyCheck", a);
      return applyCheck;
    },
    async applyNumstat(a) {
      call("applyNumstat", a);
      return numstat;
    },
    async apply(a) {
      call("apply", a);
    },
    async stagedPaths(a) {
      call("stagedPaths", a);
      return staged;
    },
    async switchBranch(a) {
      call("switchBranch", a);
    },
    async commit(a) {
      call("commit", a);
      const snapshot = walkFiles(a.cwd).map((p) => ({ path: p, text: readFileSync(p, "utf8") }));
      commits.push({ ...a, snapshot });
      return "2".repeat(40);
    },
    async push(a) {
      call("push", a);
      if (failPushOn && failPushOn(a, pushes.length)) throw new Error(`push of ${a.branch} rejected`);
      pushes.push(a);
    },
  };
  return git;
}

export function fakeGh({ prs = {} } = {}) {
  const calls = [];
  let n = 10;
  return {
    calls,
    async prView(a) {
      calls.push({ name: "prView", args: a });
      const pr = prs[a.ref];
      if (!pr) throw new Error(`no pull request ${a.ref}`);
      return pr;
    },
    async createPr(a) {
      calls.push({ name: "createPr", args: a });
      n += 1;
      return `https://github.com/${a.repo}/pull/${n}`;
    },
    async editPrBody(a) {
      calls.push({ name: "editPrBody", args: a });
    },
  };
}

async function* streamOf(events, { throwAfter = null, error = null } = {}) {
  let i = 0;
  for (const e of events) {
    if (throwAfter !== null && i === throwAfter) throw error ?? new Error("stream connection reset");
    i += 1;
    yield e;
  }
}

/**
 * A fake Anthropic client with the client.beta.* methods the runner uses.
 * `scenario`: { events, outputs:{name:text}, costCents, failOn:{method:Error}, streamThrowAfter,
 *   streamError (what the stream throws; default a network error), streams (events per
 *   stream opened, in turn; the last repeats), history (what events.list returns without
 *   a type filter), statuses, idleReasons }
 */
export function fakeClient(scenario = {}) {
  const calls = [];
  const rec = (name, args) => {
    calls.push({ name, args });
    if (scenario.failOn?.[name]) throw scenario.failOn[name];
  };
  const outputs = scenario.outputs ?? {};
  const files = Object.entries(outputs).map(([filename, text], i) => ({ id: `file_out_${i}`, filename, size_bytes: text.length, text }));
  const listCost = scenario.costCents === undefined ? { amount: "123", currency: "USD" } : scenario.costCents === null ? null : { amount: String(scenario.costCents), currency: "USD" };
  const client = {
    calls,
    beta: {
      files: {
        async upload(p) {
          rec("files.upload", { name: p.file?.name });
          return { id: "file_tar_1" };
        },
        list(p) {
          rec("files.list", p);
          return (async function* () {
            yield* files.map(({ text, ...f }) => f);
          })();
        },
        async download(id, p) {
          rec("files.download", { id, ...p });
          const f = files.find((x) => x.id === id);
          return { text: async () => f.text };
        },
        async delete(id) {
          rec("files.delete", { id });
          return { id };
        },
      },
      environments: {
        async create(p) {
          rec("environments.create", p);
          return { id: "env_1" };
        },
        async archive(id) {
          rec("environments.archive", { id });
        },
      },
      agents: {
        async create(p) {
          rec("agents.create", p);
          return { id: "agent_1", version: 1 };
        },
        async archive(id) {
          rec("agents.archive", { id });
        },
      },
      sessions: {
        async create(p) {
          rec("sessions.create", p);
          return { id: "sesn_1", status: "idle" };
        },
        async retrieve(id) {
          rec("sessions.retrieve", { id });
          // `statuses`: the status each retrieve returns in turn; the last one repeats.
          const statuses = scenario.statuses ?? ["idle"];
          const n = calls.filter((c) => c.name === "sessions.retrieve").length - 1;
          return { id, status: statuses[Math.min(n, statuses.length - 1)], usage: { list_cost: listCost } };
        },
        async archive(id) {
          rec("sessions.archive", { id });
        },
        events: {
          async stream(id) {
            rec("sessions.events.stream", { id });
            const opened = calls.filter((c) => c.name === "sessions.events.stream").length - 1;
            const events = scenario.streams ? scenario.streams[Math.min(opened, scenario.streams.length - 1)] : scenario.events ?? [];
            const s = streamOf(events, { throwAfter: scenario.streamThrowAfter ?? null, error: scenario.streamError ?? null });
            s.controller = {
              abort() {
                rec("sessions.events.stream.abort", { id });
              },
            };
            return s;
          },
          async send(id, p) {
            rec("sessions.events.send", { id, ...p });
            return {};
          },
          async list(id, p) {
            rec("sessions.events.list", { id, ...p });
            // Without a type filter: the session's event history.
            if (!p?.types) return { data: scenario.history ?? [] };
            // `idleReasons`: the stop_reason each idle query returns in turn; the last one repeats.
            const reasons = scenario.idleReasons ?? [{ type: "end_turn" }];
            const n = calls.filter((c) => c.name === "sessions.events.list" && c.args.types).length - 1;
            return { data: [{ type: "session.status_idle", stop_reason: reasons[Math.min(n, reasons.length - 1)] }] };
          },
        },
      },
    },
  };
  return client;
}

export const idle = (type) => ({ type: "session.status_idle", id: `sevt_${type}`, stop_reason: { type } });
export const GOOD_PATCH = [
  "diff --git a/test/new.test.mjs b/test/new.test.mjs",
  "new file mode 100644",
  "index 0000000..1111111",
  "--- /dev/null",
  "+++ b/test/new.test.mjs",
  "@@ -0,0 +1 @@",
  "+// a test",
  "",
].join("\n");

export function tempRoot() {
  return mkdtempSync(join(tmpdir(), "runner-test-"));
}

export const AGENT_TEXT = { system: "System prompt for tests.", preamble: "Preamble for tests." };

/** Standard deps for runBrief with all fakes. */
export function makeDeps({ tree, git: gitOpts = {}, gh: ghOpts = {}, client: clientScenario = {}, now = "2026-12-03T10:00:00Z" } = {}) {
  const git = fakeGit({ tree, ...gitOpts });
  const gh = fakeGh(ghOpts);
  const client = fakeClient(clientScenario);
  const logs = [];
  const root = tempRoot();
  const keyReads = [];
  let clock = Date.parse(now);
  return {
    git,
    gh,
    client,
    logs,
    root,
    keyReads,
    deps: {
      git,
      gh,
      readRunKey: async (id, o) => {
        keyReads.push({ id, ...o });
        return KEY;
      },
      createClient: async (key) => {
        if (key !== KEY) throw new Error("wrong key passed to createClient");
        return client;
      },
      now: () => {
        clock += 60_000;
        return new Date(clock);
      },
      log: (line) => logs.push(line),
      tmpdir: () => root,
      sleep: async () => {},
      agentText: AGENT_TEXT,
    },
  };
}

export function treeWith(partials, { briefText = BRIEF_TEXT } = {}) {
  return { ...ledgerFiles(partials), [`briefs/${BRIEF_ID}.md`]: briefText, MAINTAINERS: MAINTAINERS_TEXT };
}
