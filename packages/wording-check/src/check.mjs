// Pure functions for the controlled-wording check. They take text or HTML and
// return findings; they never print, read files or exit.
//
// A finding is { rule, match, line } plus, for the pattern rules, `pattern` (the
// rule's regular expression as text, e.g. "/\\bcertified\\b/i"):
// - rule: "banned", "placeholder", "planned-company-line", "related-party-line"
//   or "one-word-spelling";
// - match: the text that triggered the rule;
// - line: the 1-based line of the input where the match is.
import { BANNED, PLACEHOLDERS, PLANNED_LINE, TRUCAST_LINE } from "./rules.mjs";

export { BANNED, PLACEHOLDERS, PLANNED_LINE, TRUCAST_LINE };

const NAMES_COMPANY = /Native Agentic/;
const NAMES_TRUCAST = /tru ?cast/i;
const ONE_WORD = /NativeAgentic/;

const decode = (s) =>
  s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ");

// Visible text plus the attributes people read (alt, title, aria-label, meta content).
export const readable = (html) => {
  const attrs = [...html.matchAll(/\s(?:alt|title|aria-label|content)="([^"]*)"/g)].map((m) => m[1]).join(" ");
  const text = html
    .replace(/<script[\s\S]*?<\/script>/g, " ")
    .replace(/<style[\s\S]*?<\/style>/g, " ")
    .replace(/<[^>]+>/g, " ");
  return decode(`${text} ${attrs}`).replace(/\s+/g, " ");
};

// Remove the spec's verbatim regions (balanced <div ... data-verbatim="spec">...</div>).
export const withoutVerbatim = (html) => {
  let out = html;
  for (;;) {
    const start = out.search(/<div\b[^>]*data-verbatim="spec"[^>]*>/);
    if (start < 0) return out;
    let depth = 0;
    const re = /<(\/?)div\b[^>]*>/g;
    re.lastIndex = start;
    let end = -1;
    for (let m = re.exec(out); m; m = re.exec(out)) {
      depth += m[1] ? -1 : 1;
      if (depth === 0) {
        end = m.index + m[0].length;
        break;
      }
    }
    if (end < 0) return out;
    out = out.slice(0, start) + out.slice(end);
  }
};

// Remove the lockup wordmark, the one place the one-word spelling is allowed.
export const lockupless = (html) => html.replace(/<span class="lockup-word"[^>]*>NativeAgentic<\/span>/g, "");

// Best-effort line numbers for page findings: the first line of the HTML whose
// decoded text contains the match, or 1 when the match cannot be placed (it spans
// lines or tags).
const lineFinder = (html) => {
  const lines = html.split("\n").map((l) => decode(l).replace(/\s+/g, " "));
  return (needle) => {
    const i = lines.findIndex((l) => l.includes(needle));
    return i < 0 ? 1 : i + 1;
  };
};

/**
 * Check a built HTML page as a whole, as scripts/check-copy.mjs does for dist/.
 * Findings come in this order: banned (one per rule), planned-company-line,
 * related-party-line, one-word-spelling (one per occurrence), placeholder (one per
 * rule). Placeholders inside data-verbatim="spec" regions are not reported.
 */
export function checkHtml(html) {
  const findings = [];
  const lineOf = lineFinder(html);
  const text = readable(html);
  for (const pattern of BANNED) {
    const m = text.match(pattern);
    if (m) findings.push({ rule: "banned", match: m[0], line: lineOf(m[0]), pattern: String(pattern) });
  }
  const company = text.match(NAMES_COMPANY);
  if (company && !text.includes(PLANNED_LINE)) findings.push({ rule: "planned-company-line", match: company[0], line: lineOf(company[0]) });
  const trucast = text.match(NAMES_TRUCAST);
  if (trucast && !text.includes(TRUCAST_LINE)) findings.push({ rule: "related-party-line", match: trucast[0], line: lineOf(trucast[0]) });
  const outside = lockupless(html);
  const oneWord = readable(outside).match(/NativeAgentic/g) ?? [];
  // Lines of the HTML (outside the lockup) that carry the one-word spelling, in order.
  const oneWordLines = outside.split("\n").flatMap((l, i) => Array(decode(l).split("NativeAgentic").length - 1).fill(i + 1));
  oneWord.forEach((match, k) => findings.push({ rule: "one-word-spelling", match, line: oneWordLines[k] ?? 1 }));
  const siteText = readable(withoutVerbatim(html));
  for (const pattern of PLACEHOLDERS) {
    const m = siteText.match(pattern);
    if (m) findings.push({ rule: "placeholder", match: m[0], line: lineOf(m[0]), pattern: String(pattern) });
  }
  return findings;
}

/**
 * Check source text line by line, as scripts/check-copy.mjs does for src/ and the
 * README. On each line: banned rules, then placeholder rules (one finding per rule),
 * then the one-word spelling, which a line that mentions "lockup" may use. The
 * disclosure lines are page rules and are not checked here.
 */
export function checkText(text) {
  const findings = [];
  text.split("\n").forEach((line, i) => {
    for (const [rule, patterns] of [["banned", BANNED], ["placeholder", PLACEHOLDERS]]) {
      for (const pattern of patterns) {
        const m = line.match(pattern);
        if (m) findings.push({ rule, match: m[0], line: i + 1, pattern: String(pattern) });
      }
    }
    if (ONE_WORD.test(line) && !/lockup/.test(line)) findings.push({ rule: "one-word-spelling", match: "NativeAgentic", line: i + 1 });
  });
  return findings;
}

/** A one-line, human-readable message for a finding. */
export function describe(finding) {
  switch (finding.rule) {
    case "banned":
      return `banned word or name ${finding.pattern}: "${finding.match}"`;
    case "placeholder":
      return `placeholder ${finding.pattern}: "${finding.match}"`;
    case "planned-company-line":
      return `names Native Agentic without the planned-company line: "${PLANNED_LINE}"`;
    case "related-party-line":
      return `names TruCast without the related-party line: "${TRUCAST_LINE}"`;
    case "one-word-spelling":
      return '"NativeAgentic" outside the lockup; write "Native Agentic"';
    default:
      return `${finding.rule}: "${finding.match}"`;
  }
}
