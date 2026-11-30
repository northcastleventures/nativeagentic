// `ledger add` and `ledger rebase`: write ledger records by hand with the right
// id and prev_hash. Used by the steward and reviewers for cycle and decision
// records; the runner appends its own records in run.mjs.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ACTOR_KINDS,
  ACTOR_ROLES,
  ALL_EVENTS,
  CYCLE_FILE,
  buildRecords,
  isValidAt,
  readLedger,
  replay,
  verifyChain,
} from "../lib/ledger.mjs";
import { parseMaintainers } from "../lib/maintainers.mjs";
import { readLedgerAtRef } from "./run.mjs";

const HANDLE = /^@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;
/** Fields the add command sets itself; --field may not set them. */
const RESERVED = ["id", "at", "prev_hash", "brief", "event", "actor"];

/** "k=v": v is read as JSON when it parses (numbers, true, null, arrays, objects), else as a string. */
export function parseField(text) {
  const eq = String(text).indexOf("=");
  if (eq <= 0) throw new Error(`--field expects key=value, found ${JSON.stringify(text)}`);
  const key = text.slice(0, eq);
  const raw = text.slice(eq + 1);
  if (RESERVED.includes(key)) throw new Error(`--field may not set "${key}"; use the matching option`);
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    value = raw;
  }
  return [key, value];
}

/** Builds the partial record for `ledger add` from parsed options. Pure. */
export function addPartial(opts) {
  const problems = [];
  if (!ALL_EVENTS.includes(opts.event)) problems.push(`--event ${JSON.stringify(opts.event)} is not a ledger event`);
  const brief = opts.brief === undefined || opts.brief === "null" ? null : opts.brief;
  if (brief !== null && !/^\d{4}-\d{2}-\d{3}$/.test(brief)) problems.push(`--brief ${JSON.stringify(brief)} is not a brief id or null`);
  if (!ACTOR_KINDS.includes(opts.kind)) problems.push(`--kind must be person or agent`);
  if (!ACTOR_ROLES.includes(opts.role)) problems.push(`--role must be one of ${ACTOR_ROLES.join(", ")}`);
  if (opts.kind === "person" && !HANDLE.test(String(opts.actor))) problems.push(`--actor must be an @handle for a person`);
  if (opts.kind === "agent" && !HANDLE.test(String(opts.onBehalfOf ?? ""))) problems.push(`an agent record needs --on-behalf-of @handle`);
  if (opts.at !== undefined && !isValidAt(opts.at)) problems.push(`--at must be UTC ISO 8601 with second precision and Z`);
  if (problems.length) throw new Error(problems.join("\n"));
  const actor = { kind: opts.kind, handle: opts.actor, role: opts.role };
  if (opts.kind === "agent") actor.on_behalf_of = opts.onBehalfOf;
  const partial = { brief, event: opts.event, actor };
  if (opts.at) partial.at = opts.at;
  for (const f of opts.fields ?? []) {
    const [k, v] = parseField(f);
    partial[k] = v;
  }
  return partial;
}

/**
 * `ledger add`: appends one record to the ledger in `dir` and returns the line.
 * Refuses when the ledger does not verify, or when replaying the new record
 * flags it (a transition the lifecycle table does not allow, and similar),
 * unless `force` is set.
 */
export function ledgerAdd(opts, { dir, now = new Date(), maintainersText = null } = {}) {
  const partial = addPartial(opts);
  const ledger = readLedger(dir);
  const problems = [...ledger.errors, ...verifyChain(ledger.entries)];
  if (problems.length) throw new Error(`the ledger in ${dir} does not verify; nothing written:\n${problems.map((p) => `${p.file}:${p.lineNo} ${p.message}`).join("\n")}`);
  const [built] = buildRecords(ledger.entries, [partial], { now });
  const maintainers = maintainersText === null ? undefined : parseMaintainers(maintainersText);
  const before = replay(ledger.entries, { maintainers }).errors.length;
  const after = replay([...ledger.entries, { text: built.line, record: built.record, hash: built.hash, file: built.file, lineNo: built.lineNo }], { maintainers });
  const flags = after.errors.slice(before);
  if (flags.length && !opts.force) {
    throw new Error(`the record would be flagged by replay; nothing written (pass --force to write it anyway):\n${flags.map((f) => `${f.rule}: ${f.message}`).join("\n")}`);
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, built.file), `${built.line}\n`, { flag: "a" });
  return { ...built, flags };
}

/**
 * `ledger rebase`: after origin/main moved, re-chains the records this branch
 * added. Lines whose exact text is on the base ref are the base's; every other
 * line is this branch's own and is rebuilt (new id and prev_hash) on top of the
 * base's lines.
 *
 * `at` never decreases in the ledger, and a branch's records can be older than
 * records that reached the base while it was open (a runner's run_started, for
 * a run that lasted while other ledger pull requests merged). Such a record's
 * `at` moves forward to the base's latest `at`, and its original time is kept
 * in `occurred_at`. Pure: returns the new files' text.
 */
export function rebaseLedger({ baseEntries, localEntries }) {
  const baseTexts = new Set(baseEntries.map((e) => e.text));
  const own = localEntries.filter((e) => !baseTexts.has(e.text));
  const bad = own.filter((e) => !e.record);
  if (bad.length) throw new Error(`cannot rebase: ${bad.map((e) => `${e.file}:${e.lineNo}`).join(", ")} is not a JSON record`);
  let lastAt = baseEntries.map((e) => e.record?.at).filter((at) => isValidAt(at)).sort().at(-1) ?? null;
  let restamped = 0;
  const partials = own.map((e) => {
    const { id, prev_hash, ...rest } = e.record;
    if (lastAt && isValidAt(rest.at) && rest.at < lastAt) {
      rest.occurred_at ??= rest.at;
      rest.at = lastAt;
      restamped += 1;
    }
    if (isValidAt(rest.at) && (!lastAt || rest.at > lastAt)) lastAt = rest.at;
    return rest;
  });
  let built;
  try {
    built = buildRecords(baseEntries, partials, {});
  } catch (error) {
    throw new Error(`cannot rebase: ${error.message}`);
  }
  const files = new Map();
  for (const e of baseEntries) files.set(e.file, `${files.get(e.file) ?? ""}${e.text}\n`);
  for (const b of built) files.set(b.file, `${files.get(b.file) ?? ""}${b.line}\n`);
  return { files, moved: own.length, restamped, records: built };
}

/** Reads the local ledger and the base's, rebases, and writes the files. */
export async function ledgerRebase({ dir, cwd, git, base = "origin/main" }) {
  const local = readLedger(dir);
  if (local.errors.length) throw new Error(`cannot read ${dir}: ${local.errors.map((e) => `${e.file}:${e.lineNo} ${e.message}`).join("; ")}`);
  const baseLedger = await readLedgerAtRef(git, { cwd, ref: base });
  const baseProblems = baseLedger.errors;
  if (baseProblems.length) throw new Error(`the ledger on ${base} does not verify: ${baseProblems.map((e) => `${e.file}:${e.lineNo} ${e.message}`).join("; ")}`);
  const result = rebaseLedger({ baseEntries: baseLedger.entries, localEntries: local.entries });
  for (const [name, text] of result.files) {
    if (CYCLE_FILE.test(name)) writeFileSync(join(dir, name), text);
  }
  for (const file of local.files) {
    if (!result.files.has(file.name)) rmSync(join(dir, file.name));
  }
  // Re-read to be sure what was written verifies.
  const check = readLedger(dir);
  const after = [...check.errors, ...verifyChain(check.entries)];
  if (after.length) throw new Error(`the rebased ledger does not verify: ${after.map((e) => `${e.file}:${e.lineNo} ${e.message}`).join("; ")}`);
  return result;
}

