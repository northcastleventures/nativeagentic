#!/usr/bin/env node
// wording-check: run the controlled-wording check on files or folders.
// HTML files (.html, .htm) are checked as whole pages (checkHtml); every other file
// line by line (checkText). Exit status: 0 clean, 1 on any finding, 2 on a usage
// error or a path that cannot be read.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { checkHtml, checkText, describe } from "../src/check.mjs";

const USAGE = `Usage: wording-check <file or folder>...

Checks text against the Native Agentic copy rules (AGENTS.md): banned words and
names, "LLC" after Native Agentic, the planned-company and related-party lines, the
one-word lockup spelling, and placeholder text.

HTML files (.html, .htm) are checked as whole pages; other files line by line.
Folders are searched recursively for .html, .htm, .md, .mjs, .js, .cjs, .css and
.txt files, skipping node_modules and .git.

Prints one line per finding as path:line: message.
Exits 0 when clean, 1 on any finding, 2 on a usage error.

Options:
  -h, --help  Show this help.`;

const TEXT_FILE = /\.(html?|md|mjs|js|cjs|css|txt)$/i;
const SKIP = new Set(["node_modules", ".git"]);

const walk = (dir) =>
  readdirSync(dir)
    .sort()
    .flatMap((entry) => {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) return SKIP.has(entry) ? [] : walk(path);
      return TEXT_FILE.test(entry) ? [path] : [];
    });

const args = process.argv.slice(2);
if (args.includes("-h") || args.includes("--help")) {
  console.log(USAGE);
  process.exit(0);
}
const unknown = args.find((a) => a.startsWith("-"));
if (!args.length || unknown) {
  if (unknown) console.error(`wording-check: unknown option ${unknown}`);
  console.error(USAGE);
  process.exit(2);
}

let files;
try {
  files = args.flatMap((arg) => (statSync(arg).isDirectory() ? walk(arg) : [arg]));
} catch (error) {
  console.error(`wording-check: ${error.message}`);
  process.exit(2);
}

let count = 0;
for (const file of files) {
  const content = readFileSync(file, "utf8");
  const findings = /\.html?$/i.test(file) ? checkHtml(content) : checkText(content);
  for (const finding of findings) console.log(`${file}:${finding.line}: ${describe(finding)}`);
  count += findings.length;
}
process.exit(count ? 1 : 0);
