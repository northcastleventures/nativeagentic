// Brief files (brief spec section 3): front matter between `---` fences, then a
// body with exactly two level-2 sections, `## Scope` and `## Prompt`.
//
// A section heading is a line that starts with "## " (fenced code is not
// special), so the Prompt section and the heading check read the file the same way.
// Markdown has other ways to write a level-2 heading (a line underlined with
// "---", an ATX heading indented by up to three spaces, one inside a quote or a
// list, or a raw HTML <h2>); a renderer shows them as headings too, so the
// check refuses them.
import { createHash } from "node:crypto";
import { basename } from "node:path";
import { marked } from "marked";
import { parseDocument } from "yaml";

export const KEYS = ["id", "title", "repo", "kind", "proposer", "reviewer", "funder", "budget", "licence", "done_when"];
export const KINDS = ["maintenance", "feature", "docs", "research"];
export const BUDGET_KEYS = ["max_usd", "max_runs"];
/** Keys that would carry state; refused at any level (brief spec section 3). */
export const STATE_KEYS = ["status", "state", "phase", "selected"];
export const SECTIONS = ["Scope", "Prompt"];
/** Brief id: the cycle year-month, then a three-digit sequence. */
export const BRIEF_ID = /^\d{4}-\d{2}-\d{3}$/;
export const HANDLE = /^@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;
export const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** CRLF -> LF. */
export function normalizeNewlines(text) {
  return String(text).replace(/\r\n/g, "\n");
}

const isBlank = (line) => line.trim() === "";

/** Drops leading and trailing blank (empty or whitespace-only) lines. */
export function trimBlankLines(lines) {
  let start = 0;
  let end = lines.length;
  while (start < end && isBlank(lines[start])) start += 1;
  while (end > start && isBlank(lines[end - 1])) end -= 1;
  return lines.slice(start, end);
}

/** Level-2 headings (text after "## "), in order. */
export function level2Headings(body) {
  return normalizeNewlines(body)
    .split("\n")
    .filter((line) => line.startsWith("## "))
    .map((line) => line.slice(3));
}

/**
 * Level-2 headings that Markdown renders but that are not "## " lines at the
 * start of a line: setext ("Title" over "---"), indented ATX, nested in a
 * quote or list, or a raw HTML <h2>. Fenced code is skipped, as Markdown skips it.
 */
export function otherLevel2Headings(body) {
  const found = [];
  const walk = (tokens, nested) => {
    for (const token of tokens ?? []) {
      if (token.type === "heading" && token.depth === 2 && (nested || !String(token.raw).startsWith("## "))) found.push(token.text);
      // Raw HTML: GitHub renders <h2> as a level-2 heading too.
      if (token.type === "html") {
        for (const m of String(token.raw).matchAll(/<h2(?:[\s>][^]*?)?(?:<\/h2\s*>|$)/gi)) {
          found.push(m[0].replace(/<[^>]*>/g, "").trim() || "<h2>");
        }
      }
      walk(token.tokens, true);
      if (token.items) walk(token.items, true);
    }
  };
  walk(marked.lexer(normalizeNewlines(body), { gfm: true }), false);
  return found;
}

/**
 * The text of the first section whose heading line is exactly `## <name>`, up to
 * the next line starting with "## " or the end; CRLF -> LF; leading and trailing
 * blank lines stripped; inner whitespace kept. Null when there is no such heading.
 */
export function sectionText(text, name) {
  const lines = normalizeNewlines(text).split("\n");
  const start = lines.indexOf(`## ${name}`);
  if (start === -1) return null;
  let end = start + 1;
  while (end < lines.length && !lines[end].startsWith("## ")) end += 1;
  return trimBlankLines(lines.slice(start + 1, end)).join("\n");
}

/**
 * The Prompt section's text (see sectionText); null when the file has no
 * `## Prompt`. When the file opens with front matter, only the body is searched,
 * so a YAML comment line "## Prompt" cannot be taken for the heading.
 */
export function promptText(text) {
  const split = splitFrontMatter(text);
  return sectionText(split.error ? text : split.body, "Prompt");
}

/** SHA-256 hex of the Prompt section's UTF-8 bytes; null when there is no Prompt section. */
export function promptSha256(text) {
  const prompt = promptText(text);
  return prompt === null ? null : createHash("sha256").update(prompt, "utf8").digest("hex");
}

/**
 * Splits a brief file into front matter and body. Front matter must start the
 * file with a `---` line and end at the next `---` line.
 * Returns { frontMatterText, body } or { error }.
 */
export function splitFrontMatter(text) {
  const lines = normalizeNewlines(text).split("\n");
  if (lines[0] !== "---") return { error: "the file must start with a `---` line that opens the front matter" };
  const close = lines.indexOf("---", 1);
  if (close === -1) return { error: "the front matter has no closing `---` line" };
  return { frontMatterText: lines.slice(1, close).join("\n"), body: lines.slice(close + 1).join("\n") };
}

/**
 * Parses a brief file. Never throws. `errors` holds front-matter and YAML
 * problems only; validateBriefShape adds the section 3 rules.
 */
export function parseBrief(text, { path } = {}) {
  const errors = [];
  const split = splitFrontMatter(text);
  let frontMatter = null;
  let frontMatterText = null;
  let body = "";
  if (split.error) {
    errors.push({ rule: "front-matter", message: split.error });
    body = normalizeNewlines(text);
  } else {
    frontMatterText = split.frontMatterText;
    body = split.body;
    const doc = parseDocument(frontMatterText, { uniqueKeys: true, prettyErrors: false });
    for (const e of doc.errors) errors.push({ rule: "yaml", message: `front matter YAML: ${e.message}` });
    if (doc.errors.length === 0) {
      const value = doc.toJS();
      if (value && typeof value === "object" && !Array.isArray(value)) frontMatter = value;
      else errors.push({ rule: "front-matter", message: "the front matter must be a YAML mapping" });
    }
  }
  return {
    path: path ?? null,
    frontMatter,
    raw: { frontMatterText, scope: sectionText(body, "Scope"), prompt: promptText(body) },
    headings: level2Headings(body),
    otherHeadings: otherLevel2Headings(body),
    errors,
  };
}

/** Paths ("budget.status", "budget[0].state") of state keys at any level. */
export function findStateKeys(value, prefix = "") {
  const found = [];
  if (Array.isArray(value)) {
    value.forEach((item, i) => found.push(...findStateKeys(item, `${prefix}[${i}]`)));
  } else if (value && typeof value === "object") {
    for (const [key, inner] of Object.entries(value)) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (STATE_KEYS.includes(key.toLowerCase())) found.push(path);
      found.push(...findStateKeys(inner, path));
    }
  }
  return found;
}

const isPositiveNumber = (v) => typeof v === "number" && Number.isFinite(v) && v > 0;
const nonEmptyString = (v) => typeof v === "string" && v.trim() !== "";

/**
 * Section 3 static rules. Returns parse errors plus shape errors, each
 * { rule, message }, so callers report only this list. The change rules (which
 * need git and the ledger) and the file-name rule (briefFileNameErrors) are
 * separate.
 */
export function validateBriefShape(parsed, { fundersAllowed = false } = {}) {
  const errors = [...parsed.errors];
  const add = (rule, message) => errors.push({ rule, message });
  const fm = parsed.frontMatter;

  if (fm) {
    const stateKeys = new Set(findStateKeys(fm));
    for (const path of stateKeys) add("state-key", `front matter may not carry state: "${path}" (the ledger records a brief's state)`);
    for (const key of Object.keys(fm)) {
      if (!KEYS.includes(key) && !stateKeys.has(key)) add("unknown-key", `front-matter key "${key}" is not allowed`);
    }
    for (const key of KEYS) if (!(key in fm)) add("missing-key", `front-matter key "${key}" is missing`);

    if ("id" in fm && !(typeof fm.id === "string" && BRIEF_ID.test(fm.id))) add("id", `id must be <YYYY-MM>-<NNN>, found ${JSON.stringify(fm.id)}`);
    if ("title" in fm && !nonEmptyString(fm.title)) add("title", "title must be a non-empty string");
    if ("repo" in fm && !(typeof fm.repo === "string" && REPO.test(fm.repo))) add("repo", `repo must be owner/name, found ${JSON.stringify(fm.repo)}`);
    if ("kind" in fm && !KINDS.includes(fm.kind)) add("kind", `kind must be one of ${KINDS.join(", ")}, found ${JSON.stringify(fm.kind)}`);
    if ("proposer" in fm && !(typeof fm.proposer === "string" && HANDLE.test(fm.proposer))) add("proposer", `proposer must be an @handle, found ${JSON.stringify(fm.proposer)}`);
    if ("reviewer" in fm && fm.reviewer !== null && !(typeof fm.reviewer === "string" && HANDLE.test(fm.reviewer))) {
      add("reviewer", `reviewer must be an @handle or null, found ${JSON.stringify(fm.reviewer)}`);
    }
    if (typeof fm.proposer === "string" && typeof fm.reviewer === "string" && fm.proposer.toLowerCase() === fm.reviewer.toLowerCase()) {
      add("proposer-reviewer", `the proposer and the reviewer are the same handle (${fm.proposer})`);
    }
    if ("funder" in fm && fm.funder !== null && !fundersAllowed) add("funder", "funder must be null: no policy_amended record allows funders");
    if ("budget" in fm) {
      const b = fm.budget;
      if (!b || typeof b !== "object" || Array.isArray(b)) add("budget", "budget must hold max_usd and max_runs");
      else {
        for (const key of Object.keys(b)) {
          if (!BUDGET_KEYS.includes(key) && !stateKeys.has(`budget.${key}`)) add("budget", `budget may hold only max_usd and max_runs, found "${key}"`);
        }
        for (const key of BUDGET_KEYS) {
          if (!(key in b)) add("budget", `budget.${key} is missing`);
          else if (!isPositiveNumber(b[key])) add("budget", `budget.${key} must be a positive number, found ${JSON.stringify(b[key])}`);
        }
        if (isPositiveNumber(b.max_runs) && !Number.isInteger(b.max_runs)) add("budget", `budget.max_runs must be a whole number, found ${b.max_runs}`);
        if (isPositiveNumber(b.max_usd) && Math.abs(b.max_usd * 100 - Math.round(b.max_usd * 100)) > 1e-6) {
          add("budget", `budget.max_usd has more than 2 decimals (${b.max_usd})`);
        }
      }
    }
    if ("licence" in fm && !nonEmptyString(fm.licence)) add("licence", "licence must be a non-empty string");
    if ("done_when" in fm && !nonEmptyString(fm.done_when)) add("done_when", "done_when must be a non-empty string");
  } else if (!parsed.errors.length) {
    add("front-matter", "the front matter could not be read");
  }

  for (const heading of parsed.headings) {
    if (!SECTIONS.includes(heading)) add("heading", `level-2 heading "## ${heading}" is not allowed; only ## Scope and ## Prompt`);
  }
  for (const heading of parsed.otherHeadings ?? []) {
    add("heading", `level-2 heading "${heading}" is not allowed; the only level-2 headings are the lines "## Scope" and "## Prompt"`);
  }
  for (const name of SECTIONS) {
    const count = parsed.headings.filter((h) => h === name).length;
    if (count === 0) add("heading", `the "## ${name}" section is missing`);
    if (count > 1) add("heading", `"## ${name}" appears ${count} times`);
  }
  return errors;
}

/** The id a brief path names: "briefs/2026-12-001.md" -> "2026-12-001". */
export function briefIdFromPath(path) {
  return basename(String(path)).replace(/\.md$/, "");
}

/** File name must equal `<id>.md`. */
export function briefFileNameErrors(parsed) {
  if (!parsed.path || !parsed.frontMatter || typeof parsed.frontMatter.id !== "string") return [];
  const name = basename(parsed.path);
  return name === `${parsed.frontMatter.id}.md` ? [] : [{ rule: "file-name", message: `the file name ${name} must be ${parsed.frontMatter.id}.md` }];
}
