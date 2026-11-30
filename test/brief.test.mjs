import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  KEYS,
  KINDS,
  parseBrief,
  promptText,
  promptSha256,
  validateBriefShape,
  splitFrontMatter,
  findStateKeys,
  briefIdFromPath,
  briefFileNameErrors,
  level2Headings,
  sectionText,
} from "../lib/brief.mjs";

const fixturePath = fileURLToPath(new URL("./fixtures/core/briefs/2026-12-001.md", import.meta.url));
const VALID = readFileSync(fixturePath, "utf8");
const sha = (s) => createHash("sha256").update(s, "utf8").digest("hex");

const FRONT = {
  id: "2026-12-001",
  title: "Add a test for the ledger reader",
  repo: "northcastleventures/nativeagentic",
  kind: "maintenance",
  proposer: '"@test-proposer"',
  reviewer: '"@palizad"',
  funder: "null",
  budget: "\n  max_usd: 40\n  max_runs: 3",
  licence: "Apache-2.0",
  done_when: "The new test runs in CI and passes.",
};
const BODY = "\n## Scope\n\nIn: one test.\n\n## Prompt\n\nWrite one test.\n";

/** Builds a brief from FRONT with overrides; `undefined` drops a key; `extra` is raw YAML appended. */
function brief({ front = {}, extra = "", body = BODY } = {}) {
  const merged = { ...FRONT, ...front };
  const yaml = Object.entries(merged)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}:${v.startsWith("\n") ? "" : " "}${v}`)
    .join("\n");
  return `---\n${yaml}${extra ? `\n${extra}` : ""}\n---\n${body}`;
}
const check = (text, opts) => validateBriefShape(parseBrief(text, { path: "briefs/2026-12-001.md" }), opts);
const rulesOf = (text, opts) => check(text, opts).map((e) => e.rule);

describe("constants", () => {
  it("KEYS and KINDS follow brief spec section 3", () => {
    assert.deepEqual(KEYS, ["id", "title", "repo", "kind", "proposer", "reviewer", "funder", "budget", "licence", "done_when"]);
    assert.deepEqual(KINDS, ["maintenance", "feature", "docs", "research"]);
  });
});

describe("parseBrief", () => {
  it("parses the fixture", () => {
    const parsed = parseBrief(VALID, { path: fixturePath });
    assert.deepEqual(parsed.errors, []);
    assert.equal(parsed.frontMatter.id, "2026-12-001");
    assert.equal(parsed.frontMatter.proposer, "@test-proposer");
    assert.equal(parsed.frontMatter.funder, null);
    assert.deepEqual(parsed.frontMatter.budget, { max_usd: 40, max_runs: 3 });
    assert.equal(parsed.frontMatter.done_when, "The new test runs in CI and passes.\n");
    assert.deepEqual(parsed.headings, ["Scope", "Prompt"]);
    assert.equal(parsed.raw.scope, "In: one test file. Out: changes to the reader.");
    assert.equal(parsed.raw.prompt, "Write one test for the ledger reader.\n\n  Keep this indented line exactly.");
    assert.match(parsed.raw.frontMatterText, /^id: 2026-12-001\n/);
    assert.equal(parsed.path, fixturePath);
    assert.deepEqual(validateBriefShape(parsed), []);
  });

  it("reads an unquoted id as a string", () => {
    assert.equal(typeof parseBrief(brief()).frontMatter.id, "string");
  });

  it("requires front matter fences", () => {
    const none = parseBrief("id: 2026-12-001\n## Scope\n## Prompt\n");
    assert.equal(none.frontMatter, null);
    assert.deepEqual(none.errors.map((e) => e.rule), ["front-matter"]);
    assert.deepEqual(none.headings, ["Scope", "Prompt"]);
    const open = parseBrief("---\nid: 2026-12-001\n## Scope\n");
    assert.match(open.errors[0].message, /closing/);
    assert.deepEqual(splitFrontMatter("---\na: 1\n---\nbody"), { frontMatterText: "a: 1", body: "body" });
  });

  it("reports YAML errors, duplicate keys and non-mapping front matter", () => {
    assert.deepEqual(parseBrief("---\nid: [unclosed\n---\n").errors.map((e) => e.rule), ["yaml"]);
    assert.ok(parseBrief("---\nid: a\nid: b\n---\n").errors.some((e) => e.rule === "yaml"));
    assert.ok(parseBrief("---\nproposer: @handle\n---\n").errors.some((e) => e.rule === "yaml"));
    assert.deepEqual(parseBrief("---\n- a\n- b\n---\n").errors.map((e) => e.rule), ["front-matter"]);
    assert.deepEqual(parseBrief("---\n---\n").errors.map((e) => e.rule), ["front-matter"]);
  });

  it("parses CRLF files like LF files", () => {
    const crlf = parseBrief(VALID.replace(/\n/g, "\r\n"));
    const lf = parseBrief(VALID);
    assert.deepEqual(crlf.frontMatter, lf.frontMatter);
    assert.deepEqual(crlf.headings, lf.headings);
    assert.equal(crlf.raw.prompt, lf.raw.prompt);
  });

  it("level2Headings counts only lines starting with '## '", () => {
    assert.deepEqual(level2Headings("# One\n## Two\n### Three\n##Four\n ## Five\n## Six"), ["Two", "Six"]);
  });
});

describe("promptText and promptSha256", () => {
  it("takes everything after ## Prompt to the end", () => {
    assert.equal(promptText("## Prompt\nDo it.\n"), "Do it.");
  });

  it("stops at the next line starting with '## '", () => {
    assert.equal(promptText("## Prompt\nDo it.\n## Scope\nNot this.\n"), "Do it.");
    assert.equal(promptText("## Prompt\nDo it.\n\n## Notes\nNot this.\n"), "Do it.");
  });

  it("keeps deeper headings and '##' without a space inside the prompt", () => {
    assert.equal(promptText("## Prompt\nA\n### Step\n##not\nB\n"), "A\n### Step\n##not\nB");
  });

  it("normalises CRLF to LF, so the hash does not depend on line endings", () => {
    const lf = "## Prompt\nLine one.\n\nLine two.\n";
    const crlf = lf.replace(/\n/g, "\r\n");
    assert.equal(promptText(crlf), "Line one.\n\nLine two.");
    assert.equal(promptSha256(crlf), promptSha256(lf));
    assert.equal(promptSha256(VALID.replace(/\n/g, "\r\n")), promptSha256(VALID));
  });

  it("strips leading and trailing blank lines, including whitespace-only ones", () => {
    assert.equal(promptText("## Prompt\n\n  \n\t\nBody.\n\n   \n\n"), "Body.");
    assert.equal(promptSha256("## Prompt\n\n\nBody.\n\n\n"), promptSha256("## Prompt\nBody."));
  });

  it("keeps inner whitespace exactly", () => {
    const inner = "  Indented.\n\n\n\tTabbed.   \nTrailing spaces kept.  ";
    assert.equal(promptText(`## Prompt\n\n${inner}\n\n`), inner);
    assert.notEqual(promptSha256("## Prompt\nA  B"), promptSha256("## Prompt\nA B"));
    assert.notEqual(promptSha256("## Prompt\nA\n\nB"), promptSha256("## Prompt\nA\nB"));
  });

  it("hashes the UTF-8 bytes of the prompt text", () => {
    assert.equal(promptSha256("## Prompt\nNaïve café.\n"), sha("Naïve café."));
    assert.equal(promptSha256(VALID), sha("Write one test for the ledger reader.\n\n  Keep this indented line exactly."));
  });

  it("an empty Prompt section hashes the empty string", () => {
    assert.equal(promptText("## Prompt\n\n## Scope\nx"), "");
    assert.equal(promptSha256("## Prompt\n"), sha(""));
  });

  it("returns null with no Prompt section or a heading that is not exactly '## Prompt'", () => {
    assert.equal(promptText("## Scope\nx\n"), null);
    assert.equal(promptSha256("## Scope\nx\n"), null);
    assert.equal(promptText("## Prompt \nx\n"), null);
    assert.equal(promptText("## prompt\nx\n"), null);
  });

  it("uses the first Prompt section", () => {
    assert.equal(promptText("## Prompt\nfirst\n## Prompt\nsecond\n"), "first");
  });

  it("ignores a '## Prompt' YAML comment in the front matter", () => {
    const text = "---\n## Prompt\nid: x\n---\n## Prompt\nReal.\n";
    assert.equal(promptText(text), "Real.");
    assert.deepEqual(parseBrief(text).headings, ["Prompt"]);
  });

  it("sectionText reads Scope the same way", () => {
    assert.equal(sectionText("## Scope\n\nIn.\n\n## Prompt\nP", "Scope"), "In.");
  });
});

describe("validateBriefShape", () => {
  it("accepts a valid brief, and reviewer: null", () => {
    assert.deepEqual(check(brief()), []);
    assert.deepEqual(check(brief({ front: { reviewer: "null" } })), []);
    assert.deepEqual(check(brief({ front: { budget: "\n  max_usd: 12.5\n  max_runs: 1" } })), []);
  });

  it("refuses a key outside the list", () => {
    assert.deepEqual(rulesOf(brief({ extra: "owner: someone" })), ["unknown-key"]);
  });

  for (const key of ["status", "state", "phase", "selected", "Status"]) {
    it(`refuses a top-level ${key} key`, () => {
      const errors = check(brief({ extra: `${key}: open` }));
      assert.deepEqual(errors.map((e) => e.rule), ["state-key"]);
      assert.match(errors[0].message, new RegExp(`"${key}"`));
    });
  }

  it("refuses state keys nested at any level", () => {
    const nested = check(brief({ front: { budget: "\n  max_usd: 40\n  max_runs: 3\n  status: selected" } }));
    assert.deepEqual(nested.map((e) => e.rule), ["state-key"]);
    assert.match(nested[0].message, /budget\.status/);
    const deep = check(brief({ front: { done_when: "\n  notes:\n    - phase: 1\n    - text: ok" } }));
    assert.ok(deep.some((e) => e.rule === "state-key" && /done_when\.notes\[0\]\.phase/.test(e.message)));
    assert.ok(deep.some((e) => e.rule === "done_when"));
    assert.ok(check(brief({ front: { funder: "\n  name: x\n  selected: true" } }), { fundersAllowed: true }).some((e) => e.rule === "state-key"));
    assert.deepEqual(findStateKeys({ a: [{ b: { state: 1 } }], status: 2 }), ["a[0].b.state", "status"]);
  });

  it("refuses a budget with anything but max_usd and max_runs, or non-positive numbers", () => {
    for (const budget of [
      "\n  max_usd: 40\n  max_runs: 3\n  max_hours: 2",
      "\n  max_usd: 40",
      "\n  max_runs: 3",
      "\n  max_usd: 0\n  max_runs: 3",
      "\n  max_usd: -5\n  max_runs: 3",
      '\n  max_usd: "40"\n  max_runs: 3',
      "\n  max_usd: 40\n  max_runs: 0",
      "\n  max_usd: 40\n  max_runs: 1.5",
      "\n  max_usd: 40.005\n  max_runs: 3",
      " 40",
      " null",
      "\n  - 40\n  - 3",
      "\n  max_usd: .inf\n  max_runs: 3",
    ]) {
      assert.deepEqual(rulesOf(brief({ front: { budget } })), ["budget"], budget);
    }
  });

  for (const key of KEYS) {
    it(`refuses a brief missing ${key}`, () => {
      assert.ok(rulesOf(brief({ front: { [key]: undefined } })).includes("missing-key"));
    });
  }

  it("refuses a kind outside the four values", () => {
    assert.deepEqual(rulesOf(brief({ front: { kind: "refactor" } })), ["kind"]);
    assert.deepEqual(rulesOf(brief({ front: { kind: "Maintenance" } })), ["kind"]);
    for (const kind of KINDS) assert.deepEqual(rulesOf(brief({ front: { kind } })), []);
  });

  it("refuses the same handle as proposer and reviewer, ignoring case", () => {
    assert.deepEqual(rulesOf(brief({ front: { reviewer: '"@test-proposer"' } })), ["proposer-reviewer"]);
    assert.deepEqual(rulesOf(brief({ front: { reviewer: '"@Test-Proposer"' } })), ["proposer-reviewer"]);
  });

  it("refuses a non-null funder unless funders are allowed", () => {
    assert.deepEqual(rulesOf(brief({ front: { funder: '"Some Fund"' } })), ["funder"]);
    assert.deepEqual(rulesOf(brief({ front: { funder: '"Some Fund"' } }), { fundersAllowed: false }), ["funder"]);
    assert.deepEqual(rulesOf(brief({ front: { funder: '"Some Fund"' } }), { fundersAllowed: true }), []);
  });

  it("refuses a level-2 heading other than Scope and Prompt", () => {
    const errors = check(brief({ body: "\n## Scope\nx\n## Notes\ny\n## Prompt\nz\n" }));
    assert.deepEqual(errors.map((e) => e.rule), ["heading"]);
    assert.match(errors[0].message, /## Notes/);
  });

  it("refuses level-2 headings written another way: setext, indented, quoted or in a list", () => {
    for (const [extra, name] of [
      ["Out of scope\n------------\n", "Out of scope"],
      ["   ## Budget notes\n", "Budget notes"],
      ["> ## Quoted\n", "Quoted"],
      ["- ## In a list\n", "In a list"],
      ["<h2>Html</h2>\n", "Html"],
      ['<H2 class="x">Upper case</H2>\n', "Upper case"],
    ]) {
      const errors = check(brief({ body: `\n## Scope\n\nIn: one test.\n\n${extra}\n## Prompt\n\nWrite one test.\n` }));
      assert.deepEqual(errors.map((e) => e.rule), ["heading"], extra);
      assert.ok(errors[0].message.includes(`"${name}"`), errors[0].message);
    }
    // A setext "Scope" is not the section heading either.
    assert.deepEqual(rulesOf(brief({ body: "\nScope\n-----\nx\n\n## Prompt\nz\n" })), ["heading", "heading"]);
    // An HTML <h2> inside a paragraph is refused too; <h3> and an <h2> in fenced code are not.
    assert.deepEqual(rulesOf(brief({ body: "\n## Scope\n\nIn <h2>inline</h2> text.\n\n## Prompt\nz\n" })), ["heading"]);
    assert.deepEqual(check(brief({ body: "\n## Scope\n\n<h3>Small</h3>\n\n```\n<h2>code</h2>\n```\n\n## Prompt\nz\n" })), []);
    // Fenced code is not a heading for Markdown; "## " lines in it still cut the section, as before.
    assert.deepEqual(check(brief({ body: "\n## Scope\n\n```\nNot a heading\n---\n```\n\n## Prompt\nz\n" })), []);
  });

  it("allows level-1 and level-3 headings", () => {
    assert.deepEqual(check(brief({ body: "\n# Title\n## Scope\n### In\nx\n## Prompt\n### Steps\nz\n" })), []);
  });

  it("refuses a brief that lacks Scope or Prompt, or repeats one", () => {
    assert.deepEqual(rulesOf(brief({ body: "\n## Prompt\nz\n" })), ["heading"]);
    assert.deepEqual(rulesOf(brief({ body: "\n## Scope\nz\n" })), ["heading"]);
    assert.deepEqual(rulesOf(brief({ body: "\nNo sections.\n" })), ["heading", "heading"]);
    assert.deepEqual(rulesOf(brief({ body: "\n## Scope\nx\n## Prompt\ny\n## Prompt\nz\n" })), ["heading"]);
    assert.deepEqual(rulesOf(brief({ body: "\n## Scope \nx\n## Prompt\ny\n" })), ["heading", "heading"]);
  });

  it("checks value formats: id, title, repo, handles, licence, done_when", () => {
    assert.deepEqual(rulesOf(brief({ front: { id: "2026-12-1" } })), ["id"]);
    assert.deepEqual(rulesOf(brief({ front: { title: '""' } })), ["title"]);
    assert.deepEqual(rulesOf(brief({ front: { repo: "nativeagentic" } })), ["repo"]);
    assert.deepEqual(rulesOf(brief({ front: { proposer: "someone" } })), ["proposer"]);
    assert.deepEqual(rulesOf(brief({ front: { reviewer: "someone" } })), ["reviewer"]);
    assert.deepEqual(rulesOf(brief({ front: { licence: "null" } })), ["licence"]);
    assert.deepEqual(rulesOf(brief({ front: { done_when: '"  "' } })), ["done_when"]);
  });

  it("includes parse errors so callers report one list", () => {
    assert.deepEqual(rulesOf("no front matter\n## Scope\n## Prompt\n"), ["front-matter"]);
    assert.deepEqual(rulesOf("---\nid: [x\n---\n## Scope\n## Prompt\n"), ["yaml"]);
  });

  it("reports every problem at once", () => {
    const errors = rulesOf(brief({ front: { kind: "x", reviewer: '"@test-proposer"', funder: '"F"', title: undefined }, extra: "status: open", body: "\n## Other\n" }));
    for (const rule of ["kind", "proposer-reviewer", "funder", "missing-key", "state-key", "heading"]) assert.ok(errors.includes(rule), rule);
  });
});

describe("file name", () => {
  it("briefIdFromPath and briefFileNameErrors", () => {
    assert.equal(briefIdFromPath("briefs/2026-12-001.md"), "2026-12-001");
    assert.deepEqual(briefFileNameErrors(parseBrief(VALID, { path: "briefs/2026-12-001.md" })), []);
    assert.deepEqual(briefFileNameErrors(parseBrief(VALID, { path: "briefs/2026-12-002.md" })).map((e) => e.rule), ["file-name"]);
    assert.deepEqual(briefFileNameErrors(parseBrief(VALID)), []);
  });
});
