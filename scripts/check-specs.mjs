#!/usr/bin/env node
// The specifications are moved verbatim. Fails if a spec file's Git blob hash no
// longer matches the table in specs/HISTORY.md: a spec change must update that
// table in the same pull request, which flags it for the independent review
// AGENTS.md requires.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const history = readFileSync(join(root, "specs/HISTORY.md"), "utf8");
const errors = [];
for (const file of ["native-agentic-brief.md", "native-agentic-ledger.md"]) {
  const body = readFileSync(join(root, "specs", file));
  const blob = createHash("sha1").update(`blob ${body.length}\0`).update(body).digest("hex");
  const listed = new RegExp(`\\| \`${file.replace(/\./g, "\\.")}\` \\| \`([0-9a-f]{40})\` \\|`).exec(history)?.[1];
  if (!listed) errors.push(`specs/HISTORY.md lists no blob hash for ${file}.`);
  else if (listed !== blob) errors.push(`specs/${file} changed (blob ${blob}, HISTORY.md says ${listed}). Spec changes need an independent review; update the table with the change.`);
}
if (errors.length) {
  console.error(errors.map((e) => `check-specs: ${e}`).join("\n"));
  process.exit(1);
}
console.log("check-specs: clean (both specifications match specs/HISTORY.md)");
