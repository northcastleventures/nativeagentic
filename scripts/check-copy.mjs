#!/usr/bin/env node
// Copy rules from AGENTS.md, checked on the site source (src/) and on every built
// page in dist/ (run `pnpm build` first). Fails on:
// - a banned word (AGENTS.md), "LLC" after Native Agentic, or a name AGENTS.md keeps off the site;
// - a page that names Native Agentic without the planned-company line, verbatim;
// - a page that names TruCast without the related-party line;
// - "NativeAgentic" (one word) anywhere but the lockup wordmark;
// - placeholder text (lorem, TODO, TBD, example.com, an @nativeagentic.com address,
//   bracketed capitals such as [PRICE]).
//
// The specification text (marked data-verbatim="spec" in the build) is checked for
// banned words, names and the disclosures, but not for placeholders: it is moved
// verbatim, and its example (ledger spec, section 5) is labelled synthetic and uses
// [HASH]-style stand-ins on purpose. A change to spec text needs independent review.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = join(root, "dist");
const errors = [];

export const PLANNED_LINE = "Native Agentic is a planned company, not yet formed. Inquiries route to North Castle Ventures.";
export const TRUCAST_LINE = "TruCast is a related party of North Castle Ventures.";

const banned = [
  /\bcertified\b/i,
  /\bturnkey\b/i,
  /\bzero[- ]risk\b/i,
  /\balways[- ]available\b/i,
  /\bdata cent(er|re)s?\b/i,
  /\bguaranteed\b/i,
  /\bimmutable\b/i,
  /\btamper[- ]?proof\b/i,
  /\bSOC ?2\b/i,
  /\bISO ?27001\b/i,
  /Native Agentic,? (LLC|L\.L\.C\.|Inc\.?)/,
  /\bTendSquare\b/i,
  /\bNate\b/,
  /\bVerdocs\b/i,
];
const placeholders = [
  /\blorem\b/i,
  /\bipsum\b/i,
  /\bTODO\b/,
  /\bTBD\b/,
  /\bFIXME\b/,
  /\bXXX\b/,
  /example\.com/i,
  /@nativeagentic\.com/i,
  /\[[A-Z][A-Z0-9 _-]{2,}\](?!\()/,
];

const walk = (dir) =>
  existsSync(dir)
    ? readdirSync(dir).flatMap((entry) => {
        const path = join(dir, entry);
        return statSync(path).isDirectory() ? walk(path) : [path];
      })
    : [];

const decode = (s) =>
  s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ");
// Visible text plus the attributes people read (alt, title, aria-label, meta content).
const readable = (html) => {
  const attrs = [...html.matchAll(/\s(?:alt|title|aria-label|content)="([^"]*)"/g)].map((m) => m[1]).join(" ");
  const text = html
    .replace(/<script[\s\S]*?<\/script>/g, " ")
    .replace(/<style[\s\S]*?<\/style>/g, " ")
    .replace(/<[^>]+>/g, " ");
  return decode(`${text} ${attrs}`).replace(/\s+/g, " ");
};
// Remove the spec's verbatim regions (balanced <div ... data-verbatim="spec">...</div>).
const withoutVerbatim = (html) => {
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
const lockupless = (html) => html.replace(/<span class="lockup-word"[^>]*>NativeAgentic<\/span>/g, "");

// 1. Built pages.
const pages = walk(dist).filter((f) => f.endsWith(".html"));
if (!pages.length) errors.push("dist/ has no pages. Run `pnpm build` first.");
for (const file of pages) {
  const where = relative(root, file);
  const html = readFileSync(file, "utf8");
  const text = readable(html);
  for (const pattern of banned) if (pattern.test(text)) errors.push(`${where}: banned word or name ${pattern}.`);
  if (/Native Agentic/.test(text) && !text.includes(PLANNED_LINE)) errors.push(`${where}: names Native Agentic without the planned-company line.`);
  if (/tru ?cast/i.test(text) && !text.includes(TRUCAST_LINE)) errors.push(`${where}: names TruCast without "${TRUCAST_LINE}"`);
  const oneWord = readable(lockupless(html)).match(/NativeAgentic/g);
  if (oneWord) errors.push(`${where}: "NativeAgentic" outside the lockup (${oneWord.length}x); write "Native Agentic".`);
  const siteText = readable(withoutVerbatim(html));
  for (const pattern of placeholders) if (pattern.test(siteText)) errors.push(`${where}: placeholder ${pattern}: "${siteText.match(pattern)[0]}".`);
}

// 2. Source: page copy and templates (src/), and the README.
const sources = [...walk(join(root, "src")).filter((f) => /\.(mjs|css|html)$/.test(f)), join(root, "README.md")];
for (const file of sources) {
  const where = relative(root, file);
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, i) => {
    for (const pattern of [...banned, ...placeholders]) {
      if (pattern.test(line)) errors.push(`${where}:${i + 1}: ${pattern} in "${line.trim().slice(0, 100)}"`);
    }
    if (/NativeAgentic/.test(line) && !/lockup/.test(line)) errors.push(`${where}:${i + 1}: "NativeAgentic" outside the lockup.`);
  });
}

if (errors.length) {
  console.error(errors.map((e) => `check-copy: ${e}`).join("\n"));
  process.exit(1);
}
console.log(`check-copy: clean (${pages.length} pages, ${sources.length} source files)`);
