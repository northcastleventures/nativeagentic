// Synthetic briefs only. Both builds use temporary directories. The index is part
// of the normal node --test suite, run by pnpm check.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promptSha256 } from "../lib/brief.mjs";
import { appendRecords, readLedger, verifyChain } from "../lib/ledger.mjs";
import { briefsFilterScript } from "../src/briefs-index.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const fixture = join(root, "scripts/fixtures/cycle-report");
function build(t, prepare) {
  const dir = mkdtempSync(join(tmpdir(), "na-briefs-index-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledger = join(dir, "ledger");
  const briefs = join(dir, "briefs");
  const out = join(dir, "dist");
  mkdirSync(ledger);
  mkdirSync(briefs);
  prepare?.(ledger, briefs);
  execFileSync(process.execPath, [join(root, "scripts/build.mjs"), "--out", out, "--ledger", ledger, "--briefs", briefs], { stdio: "pipe" });
  return (file) => readFileSync(join(out, file), "utf8");
}

test("no files: point to the proposal instructions, without a table or script", (t) => {
  const read = build(t);
  const index = read("ledger/briefs.html");
  assert.match(index, /No brief has been proposed yet\./);
  assert.ok(index.includes('href="/specification/brief#section-3">See how to propose one</a>'));
  assert.ok(read("specification/brief.html").includes('id="section-3"'));
  assert.doesNotMatch(index, /<table|data-brief-filters|No briefs match this filter/);
});

// Reuse the synthetic January records but leave the last PR open at the carry.
// Recompute all hashes and add February briefs at different points in review.
function sample(ledger, briefs) {
  const template = readFileSync(join(fixture, "briefs/2027-01-001.md"), "utf8");
  const rows = readLedger(join(fixture, "ledger")).entries.map((e) => e.record)
    .filter((r) => r.brief !== "2027-01-003" || !["review", "returned"].includes(r.event));
  const ids = ["2027-01-001", "2027-01-002", "2027-01-003", "2027-02-001", "2027-02-002", "2027-02-003", "2027-02-004", "2027-03-001"];
  for (const id of ids) {
    const contents = template.replace("2027-01-001", id).replace("merged in cycle 2027-01", `${id} & <title>`);
    writeFileSync(join(briefs, `${id}.md`), contents);
  }
  const [selected, eligible, proposed, rejected] = ids.slice(3);
  const reviewer = { kind: "person", handle: "@sample-reviewer-02", role: "reviewer" };
  const proposer = { kind: "person", handle: "@sample-proposer-01", role: "proposer" };
  const steward = { kind: "person", handle: "@sample-steward-01", role: "steward" };
  for (const brief of [selected, eligible, proposed, rejected]) {
    rows.push({ brief, event: "proposed", actor: proposer });
    if (brief === proposed) continue;
    rows.push({ brief, event: "reviewer_committed", actor: reviewer });
    if (brief === rejected) {
      rows.push({ brief, event: "rejected", actor: reviewer });
      continue;
    }
    rows.push({ brief, event: "prompt_approved", actor: reviewer, max_usd: 27, max_runs: 2 });
    if (brief === selected) rows.push({ brief, event: "selected", actor: steward, amount_usd: 27 });
  }
  for (const row of rows) {
    row.reason = "Sample data for the briefs index.";
    if (["prompt_approved", "run_started"].includes(row.event)) {
      row.prompt_sha256 = promptSha256(readFileSync(join(briefs, `${row.brief}.md`), "utf8"));
    }
  }
  appendRecords(ledger, rows, { now: Date.parse("2027-02-02T00:00:00Z") });
  assert.deepEqual(verifyChain(readLedger(ledger).entries), []);
}

test("the index lists only built brief pages, newest first, with replayed states and costs", (t) => {
  const read = build(t, sample);
  const index = read("ledger/briefs.html");
  assert.ok(index.includes("<title>Briefs · Native Agentic</title>"));
  assert.ok(index.includes('href="/ledger">Ledger</a>'));
  assert.ok(index.includes('aria-current="page">Briefs</span>'));
  assert.ok(index.includes('<meta property="og:title" content="Briefs · Native Agentic">'));
  assert.ok(index.includes('<link rel="canonical" href="https://www.nativeagentic.com/ledger/briefs">'));
  assert.ok(read("sitemap.xml").includes("<loc>https://www.nativeagentic.com/ledger/briefs</loc>"));
  assert.deepEqual([...index.matchAll(/scope="rowgroup"[^>]*>Cycle ([^<]+)/g)].map((m) => m[1]),
    ["2027-03, not opened", "2027-02, open", "2027-01, closed"]);
  const rows = index.match(/<tr data-brief-group="[a-z]+">[\s\S]*?<\/tr>/g);
  const expected = [
    ["2027-03-001", "open", null, "—"],
    ["2027-02-004", "ended", "rejected", "—"],
    ["2027-02-003", "open", "proposed", "—"],
    ["2027-02-002", "open", "eligible", "—"],
    ["2027-02-001", "open", "selected", "0.00"],
    ["2027-01-003", "open", "pr_opened", "2.25"],
    ["2027-01-002", "ended", "abandoned", "1.2345"],
    ["2027-01-001", "merged", "merged", "3.50"],
  ];
  assert.equal(rows.length, expected.length);
  expected.forEach(([id, group, state, cost], i) => {
    const row = rows[i];
    assert.ok(row.includes(`data-brief-group="${group}"`));
    assert.ok(row.includes(`href="/ledger/briefs/${id}">${id}</a>`));
    assert.ok(read(`ledger/briefs/${id}.html`).includes('href="/ledger/briefs">Briefs</a>'));
    assert.ok(row.includes(`Sample brief ${id} &amp; &lt;title&gt;`));
    assert.ok(row.includes(state ? `class="chip chip-state">${state}</span>` : "No ledger record yet"));
    assert.ok(row.includes(`data-label="Metered cost (USD)" class="num"><span class="t-mono-small">${cost}</span>`));
  });
  assert.match(rows[2], /@sample-reviewer-01, not yet committed/);
  assert.match(rows[3], /@sample-reviewer-02<\/span>/);
  assert.ok(rows[3].includes('data-label="Budget cap (USD)" class="num"><span class="t-mono-small">27.00</span>'));
  assert.match(rows[4], /data-label="Pull request"><span class="t-mono-small">—/);
  assert.match(rows[5], /carried to 2027-02/);
  assert.ok(rows[5].includes('href="https://github.com/sample-owner/sample-repo/pull/3"'));
  assert.ok(index.includes("data-brief-filters hidden"));
  assert.ok(index.includes("data-brief-empty hidden"));
  assert.match(index, /No briefs match this filter\./);
  assert.ok(index.includes(briefsFilterScript));
  assert.doesNotMatch(index, /<script\b[^>]*\bsrc=/);
  assert.deepEqual([...index.matchAll(/data-filter="(\w+)" aria-pressed="(\w+)"/g)].map((m) => m.slice(1)),
    [["all", "true"], ["open", "false"], ["merged", "false"], ["ended", "false"]]);
});
