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
// The rules and the checking functions live in packages/wording-check; this script
// walks the site, turns their findings into messages and sets the exit status.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { checkHtml, checkText, TRUCAST_LINE } from "../packages/wording-check/src/check.mjs";

export { PLANNED_LINE, TRUCAST_LINE } from "../packages/wording-check/src/rules.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = join(root, "dist");
const errors = [];

const walk = (dir) =>
  existsSync(dir)
    ? readdirSync(dir).flatMap((entry) => {
        const path = join(dir, entry);
        return statSync(path).isDirectory() ? walk(path) : [path];
      })
    : [];

// 1. Built pages.
const pages = walk(dist).filter((f) => f.endsWith(".html"));
if (!pages.length) errors.push("dist/ has no pages. Run `pnpm build` first.");
for (const file of pages) {
  const where = relative(root, file);
  const findings = checkHtml(readFileSync(file, "utf8"));
  const oneWord = findings.filter((f) => f.rule === "one-word-spelling").length;
  let oneWordReported = false;
  for (const f of findings) {
    if (f.rule === "banned") errors.push(`${where}: banned word or name ${f.pattern}.`);
    else if (f.rule === "planned-company-line") errors.push(`${where}: names Native Agentic without the planned-company line.`);
    else if (f.rule === "related-party-line") errors.push(`${where}: names TruCast without "${TRUCAST_LINE}"`);
    else if (f.rule === "one-word-spelling" && !oneWordReported) {
      errors.push(`${where}: "NativeAgentic" outside the lockup (${oneWord}x); write "Native Agentic".`);
      oneWordReported = true;
    } else if (f.rule === "placeholder") errors.push(`${where}: placeholder ${f.pattern}: "${f.match}".`);
  }
}

// 2. Source: page copy and templates (src/), and the README.
const sources = [...walk(join(root, "src")).filter((f) => /\.(mjs|css|html)$/.test(f)), join(root, "README.md")];
for (const file of sources) {
  const where = relative(root, file);
  const text = readFileSync(file, "utf8");
  const lines = text.split("\n");
  for (const f of checkText(text)) {
    if (f.rule === "one-word-spelling") errors.push(`${where}:${f.line}: "NativeAgentic" outside the lockup.`);
    else errors.push(`${where}:${f.line}: ${f.pattern} in "${lines[f.line - 1].trim().slice(0, 100)}"`);
  }
}

if (errors.length) {
  console.error(errors.map((e) => `check-copy: ${e}`).join("\n"));
  process.exit(1);
}
console.log(`check-copy: clean (${pages.length} pages, ${sources.length} source files)`);
