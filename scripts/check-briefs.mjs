#!/usr/bin/env node
// Brief file check (brief spec section 3), run on every pull request.
//
//   node scripts/check-briefs.mjs [--dir briefs] [--ledger ledger] [--base <git-ref>]
//
// Every `briefs/*.md` (README.md excepted) must pass validateBriefShape, be named
// `<id>.md`, and carry an id no other brief file carries. A non-null `funder`
// fails while no `policy_amended` record has switched funders on. A brief named in
// the ledger must have a file: a warning while it has not passed `proposed`, an
// error after that.
//
// With --base, the change rules apply to every brief file the working tree changes
// against <git-ref> (added, modified, deleted), reading each brief's state from
// the ledger as it is at <git-ref>:
// - while `eligible`, a change fails unless the same diff adds a `prompt_reopened`
//   record for that brief;
// - from `selected` to `returned`, or `awaiting_reviewer`, any change fails (the
//   brief is abandoned and proposed again under a new id);
// - after `merged`, `rejected` or `abandoned`, any change fails.
//
// Prints one line per finding (`path: rule: message`) and exits 1 on any error.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parseBrief, validateBriefShape, briefFileNameErrors, briefIdFromPath } from "../lib/brief.mjs";
import { CYCLE_FILE, SELECTED_STATES, TERMINAL_STATES, parseCycleFile, readLedger, replay } from "../lib/ledger.mjs";

/** Brief files in a directory listing: `*.md`, README.md excepted. */
const isBriefFile = (name) => name.endsWith(".md") && name.toLowerCase() !== "readme.md";

/** Default git runner: returns stdout; throws with git's message on failure. */
export function defaultGit(args, { cwd } = {}) {
  return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}

/** Ledger entries as they are at `base`, read through git (no checkout). */
export function readLedgerAtRef(git, base, ledgerDir) {
  const listing = git(["ls-tree", "--name-only", base, `${ledgerDir}/`]);
  const names = listing
    .split("\n")
    .map((p) => p.split("/").pop())
    .filter((n) => n && CYCLE_FILE.test(n))
    .sort();
  const entries = [];
  for (const name of names) {
    const text = git(["show", `${base}:./${ledgerDir}/${name}`]);
    entries.push(...parseCycleFile(name, text).lines);
  }
  return entries;
}

/** Brief files changed between `base` and the working tree: [{status, path}] with paths relative to cwd. */
export function changedBriefFiles(git, base, dir) {
  const out = git(["diff", "--name-status", "--no-renames", "--relative", base, "--", `${dir}/`]);
  return out
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [status, ...rest] = line.split("\t");
      return { status: status[0], path: rest.join("\t") };
    })
    .filter(({ path }) => !path.slice(dir.length + 1).includes("/") && isBriefFile(path.split("/").pop()));
}

function frontMatterId(text, path) {
  const id = parseBrief(text, { path }).frontMatter?.id;
  return typeof id === "string" ? id : null;
}

/**
 * Runs the brief check. Returns { errors, warnings }, each [{file, rule, message}].
 * `dir` and `ledgerDir` are relative to `cwd` (required to be, with `base`).
 * `git(args, {cwd})` is injectable for tests.
 */
export function checkBriefs({ dir = "briefs", ledgerDir = "ledger", base = null, cwd = process.cwd(), git = defaultGit } = {}) {
  const errors = [];
  const warnings = [];
  const abs = (p) => (isAbsolute(p) ? p : join(cwd, p));
  const rel = (p) => (isAbsolute(p) ? relative(cwd, p) : p).replace(/\\/g, "/").replace(/\/+$/, "");
  const err = (file, rule, message) => errors.push({ file, rule, message });

  const ledger = readLedger(abs(ledgerDir));
  const state = replay(ledger.entries);
  const fundersAllowed = state.features.has("funders");

  // Every brief file: shape, file name, unique id.
  const briefDir = abs(dir);
  const names = existsSync(briefDir) ? readdirSync(briefDir).filter(isBriefFile).sort() : [];
  const byId = new Map();
  for (const name of names) {
    const file = `${rel(dir)}/${name}`;
    const parsed = parseBrief(readFileSync(join(briefDir, name), "utf8"), { path: file });
    for (const e of [...validateBriefShape(parsed, { fundersAllowed }), ...briefFileNameErrors(parsed)]) err(file, e.rule, e.message);
    const id = typeof parsed.frontMatter?.id === "string" ? parsed.frontMatter.id : null;
    if (id) {
      if (byId.has(id)) err(file, "duplicate-id", `id ${id} is also used by ${byId.get(id)}`);
      else byId.set(id, file);
    }
  }

  // Every brief the ledger names has a file.
  const fileIds = new Set([...byId.keys(), ...names.map((n) => briefIdFromPath(n))]);
  for (const brief of Object.values(state.briefs)) {
    if (fileIds.has(brief.id)) continue;
    const message = `the ledger names brief ${brief.id} (state ${brief.state ?? "none"}) but ${rel(dir)}/${brief.id}.md does not exist`;
    if (brief.state === null || brief.state === "proposed") warnings.push({ file: `${rel(dir)}/${brief.id}.md`, rule: "missing-file", message });
    else err(`${rel(dir)}/${brief.id}.md`, "missing-file", message);
  }

  if (base) checkChanges({ base, dir: rel(dir), ledgerDir: rel(ledgerDir), cwd, git, ledger, err });
  return { errors, warnings };
}

function checkChanges({ base, dir, ledgerDir, cwd, git, ledger, err }) {
  const run = (args) => git(args, { cwd });
  let baseEntries;
  let changes;
  try {
    run(["rev-parse", "--verify", "--quiet", `${base}^{commit}`]);
    baseEntries = readLedgerAtRef(run, base, ledgerDir);
    changes = changedBriefFiles(run, base, dir);
  } catch (error) {
    err(dir, "base", `cannot compare with ${base}: ${String(error.stderr || error.message).trim()}`);
    return;
  }
  const baseState = replay(baseEntries);
  const baseIds = new Set(baseEntries.map((e) => e.record?.id).filter(Boolean));
  const addedReopens = new Set(
    ledger.entries
      .filter((e) => e.record && !baseIds.has(e.record.id) && e.record.event === "prompt_reopened" && typeof e.record.brief === "string")
      .map((e) => e.record.brief),
  );

  for (const { status, path } of changes) {
    const ids = new Set([briefIdFromPath(path)]);
    if (status !== "A") {
      try {
        const id = frontMatterId(run(["show", `${base}:./${path}`]), path);
        if (id) ids.add(id);
      } catch {
        // The file did not exist at base under this path; the path's id is enough.
      }
    }
    if (status !== "D" && existsSync(join(cwd, path))) {
      const id = frontMatterId(readFileSync(join(cwd, path), "utf8"), path);
      if (id) ids.add(id);
    }
    const verb = status === "D" ? "deletes" : status === "A" ? "adds" : "changes";
    for (const id of ids) {
      const brief = baseState.briefs[id];
      const at = brief?.state ?? null;
      if (at === "eligible") {
        if (!addedReopens.has(id)) {
          err(path, "change-eligible", `this pull request ${verb} brief ${id} while it is eligible; add a prompt_reopened record for it in the same pull request (it returns to reviewer_committed)`);
        }
      } else if (SELECTED_STATES.includes(at) || at === "awaiting_reviewer") {
        err(path, "change-selected", `this pull request ${verb} brief ${id} while it is ${at}; after selection a brief that needs a change is abandoned and proposed again under a new id`);
      } else if (TERMINAL_STATES.includes(at)) {
        err(path, "change-ended", `this pull request ${verb} brief ${id} after it was ${at}; nothing in it may change`);
      }
    }
  }
}

function parseArgs(argv) {
  const opts = { dir: "briefs", ledgerDir: "ledger", base: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith("--")) throw new Error(`${arg} needs a value`);
      i += 1;
      return v;
    };
    if (arg === "--dir") opts.dir = value();
    else if (arg === "--ledger") opts.ledgerDir = value();
    else if (arg === "--base") opts.base = value();
    else throw new Error(`unknown argument ${arg}`);
  }
  return opts;
}

export function main(argv = process.argv.slice(2), { cwd = process.cwd(), git = defaultGit, log = console.log, error = console.error } = {}) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    error(`check-briefs: ${e.message}`);
    error("usage: node scripts/check-briefs.mjs [--dir briefs] [--ledger ledger] [--base <git-ref>]");
    return 2;
  }
  const { errors, warnings } = checkBriefs({ ...opts, cwd, git });
  for (const w of warnings) log(`warning: ${w.file}: ${w.rule}: ${w.message}`);
  for (const e of errors) error(`${e.file}: ${e.rule}: ${e.message}`);
  if (errors.length) {
    error(`check-briefs: ${errors.length} error${errors.length === 1 ? "" : "s"}`);
    return 1;
  }
  log(`check-briefs: ok${warnings.length ? ` (${warnings.length} warning${warnings.length === 1 ? "" : "s"})` : ""}`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main();
}
