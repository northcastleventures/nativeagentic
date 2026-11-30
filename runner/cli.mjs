#!/usr/bin/env node
// Commons runner command line: `node runner/cli.mjs <command> [options]`.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { readLedger, appendRecords } from "../lib/ledger.mjs";
import { createGit } from "./git.mjs";
import { createGh } from "./github.mjs";
import { makeRedactor, readAdminKey, readRunKey } from "./keys.mjs";
import { createAnthropicClient } from "./managed-agents.mjs";
import { DEFAULT_TIMEOUT_MINUTES, RefusalError, finishRun, runBrief } from "./run.mjs";
import { ledgerAdd, ledgerRebase } from "./ledger-cli.mjs";
import { createCostReader, formatTable, reconcileCycle } from "./reconcile.mjs";

export const HELP = {
  main: `Commons runner

Usage: node runner/cli.mjs <command> [options]

Commands:
  run <brief-id>        Run one selected brief on Claude Managed Agents
  ledger add            Append one record to the ledger
  ledger rebase         Re-chain this branch's ledger records after origin/main moved
  reconcile <cycle>     Compare metered run costs with Anthropic's cost report

Run a command with --help for its options. The runner never merges anything.
`,
  run: `Usage: node runner/cli.mjs run <brief-id> [options]

Runs one selected brief: appends run_started on a ledger branch and opens the
ledger pull request, runs the brief's approved prompt in a Managed Agents
session against a tarball of the pinned commit, appends run_finished with the
metered cost, and, when the agent's patch passes validation, opens the work
pull request and appends pr_opened. It never merges.

It refuses unless the ledger at origin/main verifies and the brief is selected,
run_finished or returned (not awaiting_reviewer), has runs left, has its
reservation in the open cycle, targets this repository or an opted-in one, and
its Prompt hashes to the latest and the first prompt_approved; and unless the
budget left, less the safety margin, is more than $0.50.

Options:
  --dry-run             Do everything locally except API calls and pushes; print
                        the record and the requests it would send (key redacted)
  --key-from-env        Read the key from ANTHROPIC_API_KEY instead of the
                        Keychain item anthropic-commons-<brief-id> (account commons)
  --margin <usd>        Safety margin kept below the remaining budget
                        (default: the larger of 1.50 and 10% of the remaining budget)
  --base <branch>       The commons repository's main branch (default: main)
  --target-dir <path>   Local clone of an opted-in outside target repository
  --target-base <branch> The target's branch to pin (default: main)
  --timeout-minutes <n> Interrupt the session after n minutes (default: ${DEFAULT_TIMEOUT_MINUTES})
  --max-patch-bytes <n> Largest patch accepted (default: 1048576)
  --no-fetch            Use the local origin/<base> as it is (no git fetch)
  --finish              Record run_finished for a run whose runner process stopped
                        after run_started (crash, Ctrl-C, sleep): reads the session
                        ids from the run's ledger pull request, stops the session,
                        records its cost (or the upper bound when it cannot be
                        read), and archives the session's objects. No work PR.
  --ledger-pr <url>     With --finish: the run's ledger pull request, when gh
                        cannot find it by its branch
  -h, --help            Show this help
`,
  ledger: `Usage:
  node runner/cli.mjs ledger add --event <event> --brief <id|null> --actor <@handle|commons-runner>
                                 --kind person|agent --role <role> [--on-behalf-of @handle]
                                 [--field key=value ...] [--at <iso>] [--dir ledger]
                                 [--branch <name>] [--force]
  node runner/cli.mjs ledger rebase [--dir ledger] [--base origin/main]

add      Appends one record with the right id and prev_hash and prints its line.
         --field values are read as JSON when they parse (40, true, null, ["a"])
         and as text otherwise. Replay must accept the record; --force writes it
         anyway. --branch switches to that branch first (creating it from
         origin/main when it does not exist). Nothing is committed or pushed.
rebase   Rebuilds the ids and prev_hash of the records this branch added, on
         top of the ledger at --base. Their fields are kept, except that a
         record older than the base's latest record gets that record's "at"
         (the ledger's times never go backwards) and keeps its own time in
         "occurred_at".
`,
  reconcile: `Usage: node runner/cli.mjs reconcile <cycle> [--record --actor @handle] [--dir ledger] [--key-from-env]

Reads Anthropic's Usage and Cost Analytics (cost, grouped by api_key_id) for the
cycle's dates with the admin key (Keychain item anthropic-commons-admin, account
commons; or ANTHROPIC_ADMIN_KEY with --key-from-env), maps keys named
commons-<brief-id> to briefs, and compares them with the cycle's run_finished
costs. Read-only towards Anthropic. --record appends cost_reconciled (with a
reason when they differ) to the ledger in --dir.
`,
};

function out(text) {
  process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
}

export async function main(argv, { env = process.env, cwd = process.cwd(), deps = {} } = {}) {
  const redact = makeRedactor();
  const [command, ...rest] = argv;
  try {
    if (!command || command === "-h" || command === "--help" || command === "help") {
      out(HELP.main);
      return 0;
    }
    if (command === "run") return await cmdRun(rest, { env, cwd, deps, redact });
    if (command === "ledger") return await cmdLedger(rest, { cwd, deps });
    if (command === "reconcile") return await cmdReconcile(rest, { env, cwd, deps, redact });
    process.stderr.write(`Unknown command ${JSON.stringify(command)}.\n\n${HELP.main}`);
    return 64;
  } catch (error) {
    if (error instanceof RefusalError) {
      process.stderr.write(`${redact(error.message)}\n`);
      return 2;
    }
    process.stderr.write(`Error: ${redact(error)}\n`);
    return 1;
  }
}

async function cmdRun(args, { env, cwd, deps, redact }) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      "dry-run": { type: "boolean" },
      "key-from-env": { type: "boolean" },
      margin: { type: "string" },
      base: { type: "string" },
      "target-dir": { type: "string" },
      "target-base": { type: "string" },
      "timeout-minutes": { type: "string" },
      "max-patch-bytes": { type: "string" },
      "no-fetch": { type: "boolean" },
      finish: { type: "boolean" },
      "ledger-pr": { type: "string" },
    },
  });
  if (values.help) {
    out(HELP.run);
    return 0;
  }
  const [briefId] = positionals;
  if (!briefId || !/^\d{4}-\d{2}-\d{3}$/.test(briefId)) throw new Error(`run needs a brief id such as 2026-12-001\n\n${HELP.run}`);
  const num = (v, name) => {
    if (v === undefined) return undefined;
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive number`);
    return n;
  };
  const runDeps = () => ({
    git: deps.git ?? createGit({ env }),
    gh: deps.gh ?? createGh({ env }),
    readRunKey: deps.readRunKey ?? ((id, o) => readRunKey(id, { ...o, env })),
    createClient: deps.createClient ?? ((key) => createAnthropicClient(key)),
    log: (line) => process.stderr.write(`${redact(line)}\n`),
    ...deps,
  });
  if (values.finish) {
    const result = await finishRun(
      { briefId, cwd, base: values.base ?? "main", keyFromEnv: Boolean(values["key-from-env"]), fetch: !values["no-fetch"], ledgerPr: values["ledger-pr"] ?? null },
      runDeps(),
    );
    out(`outcome: ${result.outcome}\nledger pull request: ${result.ledgerPr}`);
    return 0;
  }
  const margin = values.margin === undefined ? null : Number(values.margin);
  if (margin !== null && (!Number.isFinite(margin) || margin < 0)) throw new Error("--margin must be a non-negative number of dollars");
  const timeoutMinutes = num(values["timeout-minutes"], "--timeout-minutes") ?? DEFAULT_TIMEOUT_MINUTES;
  const result = await runBrief(
    {
      briefId,
      cwd,
      dryRun: Boolean(values["dry-run"]),
      keyFromEnv: Boolean(values["key-from-env"]),
      marginUsd: margin,
      base: values.base ?? "main",
      targetDir: values["target-dir"] ? resolve(cwd, values["target-dir"]) : null,
      targetBase: values["target-base"] ?? "main",
      timeoutMs: timeoutMinutes * 60 * 1000,
      maxPatchBytes: num(values["max-patch-bytes"], "--max-patch-bytes"),
      fetch: !values["no-fetch"],
    },
    runDeps(),
  );
  out(`outcome: ${result.outcome}${result.ledgerPr ? `\nledger pull request: ${result.ledgerPr}` : ""}${result.workPr ? `\nwork pull request: ${result.workPr}` : ""}`);
  return result.outcome === "failed" ? 1 : 0;
}

async function cmdLedger(args, { cwd, deps }) {
  const [sub, ...rest] = args;
  if (!sub || sub === "-h" || sub === "--help") {
    out(HELP.ledger);
    return 0;
  }
  const { values } = parseArgs({
    args: rest,
    allowPositionals: false,
    options: {
      help: { type: "boolean", short: "h" },
      event: { type: "string" },
      brief: { type: "string" },
      actor: { type: "string" },
      kind: { type: "string" },
      role: { type: "string" },
      "on-behalf-of": { type: "string" },
      field: { type: "string", multiple: true },
      at: { type: "string" },
      dir: { type: "string" },
      branch: { type: "string" },
      base: { type: "string" },
      force: { type: "boolean" },
    },
  });
  if (values.help) {
    out(HELP.ledger);
    return 0;
  }
  const dir = resolve(cwd, values.dir ?? "ledger");
  const git = deps.git ?? createGit();
  if (sub === "add") {
    if (values.brief === undefined) throw new Error("ledger add needs --brief <id> or --brief null");
    if (values.branch) {
      const current = await git.currentBranch({ cwd });
      if (current !== values.branch) {
        const exists = await git.localBranchExists({ cwd, branch: values.branch });
        await git.switchBranch({ cwd, branch: values.branch, create: !exists, base: "origin/main" });
      }
    }
    let maintainersText = null;
    try {
      maintainersText = readFileSync(join(cwd, "MAINTAINERS"), "utf8");
    } catch {
      maintainersText = null;
    }
    const added = ledgerAdd(
      {
        event: values.event,
        brief: values.brief,
        actor: values.actor,
        kind: values.kind,
        role: values.role,
        onBehalfOf: values["on-behalf-of"],
        fields: values.field ?? [],
        at: values.at,
        force: Boolean(values.force),
      },
      { dir, now: deps.now ? deps.now() : new Date(), maintainersText },
    );
    for (const f of added.flags) process.stderr.write(`warning (forced): ${f.rule}: ${f.message}\n`);
    out(`ledger/${added.file}: ${added.line}`);
    return 0;
  }
  if (sub === "rebase") {
    const result = await ledgerRebase({ dir, cwd, git, base: values.base ?? "origin/main" });
    out(`rebased ${result.moved} record(s): ${result.records.map((r) => r.record.id).join(", ") || "none"}`);
    if (result.restamped) out(`${result.restamped} record(s) were older than the base's latest record: their "at" moved forward and the original time is in "occurred_at"`);
    return 0;
  }
  throw new Error(`unknown ledger command ${JSON.stringify(sub)}\n\n${HELP.ledger}`);
}

async function cmdReconcile(args, { env, cwd, deps, redact }) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      record: { type: "boolean" },
      actor: { type: "string" },
      dir: { type: "string" },
      "key-from-env": { type: "boolean" },
    },
  });
  if (values.help) {
    out(HELP.reconcile);
    return 0;
  }
  const [cycleId] = positionals;
  if (!cycleId || !/^\d{4}-\d{2}$/.test(cycleId)) throw new Error(`reconcile needs a cycle such as 2026-12\n\n${HELP.reconcile}`);
  const dir = resolve(cwd, values.dir ?? "ledger");
  const ledger = readLedger(dir);
  if (ledger.errors.length) throw new Error(`cannot read ${dir}: ${ledger.errors[0].file}:${ledger.errors[0].lineNo} ${ledger.errors[0].message}`);
  let reader = deps.reader;
  if (!reader) {
    const key = await readAdminKey({ fromEnv: Boolean(values["key-from-env"]), env });
    redact.add(key);
    reader = createCostReader(await createAnthropicClient(key));
  }
  const now = deps.now ? deps.now() : new Date();
  const res = await reconcileCycle({ cycleId, entries: ledger.entries, actor: values.actor ?? null, record: Boolean(values.record) }, { reader, now });
  out(`Cycle ${cycleId}, ${res.window.startingAt} to ${res.window.endingAt}${res.open ? " (cycle still open)" : ""}`);
  out(formatTable(res.result));
  out("Provider data can take up to 24 hours to land; closed months can still be revised.");
  if (res.record) {
    const [written] = appendRecords(dir, [res.record], { now });
    out(`ledger/${written.file}: ${written.line}`);
  }
  return 0;
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
