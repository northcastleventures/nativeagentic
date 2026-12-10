#!/usr/bin/env node
// Builds the site into a temporary folder from the synthetic fixture in
// scripts/fixtures/cycle-report (one closed cycle, 2027-01, and the start of the next, 2027-02,
// written with lib/ledger.mjs) and checks the cycle report pages (/ledger/cycles/<cycle>):
// - the closed cycle gets a report with its own title, description, Open Graph tags and
//   canonical link, showing every figure test/cycle-report.test.mjs works out by hand;
// - brief ids link to /ledger/briefs/<id> only where the build wrote that page;
// - the open cycle gets no report, and the Ledger page links the closed cycle's summary
//   to its report and no other;
// - the sitemap lists the report (cycle reports are indexed like the other pages).
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const fixture = join(root, "scripts/fixtures/cycle-report");
const errors = [];

const out = mkdtempSync(join(tmpdir(), "na-cycle-report-"));
let report = "";
let ledgerHtml = "";
let sitemap = "";
let openReport = true;
try {
  execFileSync(process.execPath, [join(root, "scripts/build.mjs"), "--out", out, "--ledger", join(fixture, "ledger"), "--briefs", join(fixture, "briefs")], { stdio: "pipe" });
  const path = join(out, "ledger/cycles/2027-01.html");
  if (existsSync(path)) report = readFileSync(path, "utf8");
  else errors.push("dist/ledger/cycles/2027-01.html was not built.");
  openReport = existsSync(join(out, "ledger/cycles/2027-02.html"));
  ledgerHtml = readFileSync(join(out, "ledger.html"), "utf8");
  sitemap = readFileSync(join(out, "sitemap.xml"), "utf8");
} finally {
  rmSync(out, { recursive: true, force: true });
}

const section = (html, id) => {
  const start = html.indexOf(`id="${id}"`);
  if (start === -1) return "";
  const end = html.indexOf("</section>", start);
  return html.slice(start, end === -1 ? undefined : end);
};
const expect = (html, where, texts) => {
  for (const text of texts) if (!html.includes(text)) errors.push(`${where}: "${text}" is not on the page.`);
};

// The open cycle.
if (openReport) errors.push("the open cycle 2027-02 has a report page.");
if (!ledgerHtml.includes('href="/ledger/cycles/2027-01"')) errors.push("the Ledger page does not link cycle 2027-01 to its report.");
if (ledgerHtml.includes("/ledger/cycles/2027-02")) errors.push("the Ledger page links the open cycle 2027-02 to a report.");
if (!sitemap.includes("<loc>https://www.nativeagentic.com/ledger/cycles/2027-01</loc>")) errors.push("sitemap.xml does not list the cycle 2027-01 report.");
if (sitemap.includes("/ledger/cycles/2027-02")) errors.push("sitemap.xml lists the open cycle 2027-02.");

// Head.
expect(report, "head", [
  "<title>Cycle 2027-01 report · Native Agentic</title>",
  '<link rel="canonical" href="https://www.nativeagentic.com/ledger/cycles/2027-01">',
  '<meta name="description" content="Report for ledger cycle 2027-01',
  '<meta property="og:title" content="Cycle 2027-01 report · Native Agentic">',
  '<meta property="og:url" content="https://www.nativeagentic.com/ledger/cycles/2027-01">',
  '<meta property="og:type" content="website">',
]);
if (report.includes('<meta name="robots" content="noindex">')) errors.push("head: the report carries noindex.");

// Title, summary and facts.
expect(report, "title block", [
  '<a class="link link-mono" href="/ledger">Ledger</a>',
  '<span aria-current="page">Cycle 2027-01</span>',
  '<h1 class="t-h1">Cycle 2027-01 report</h1>',
  '<div class="cycle-summary">',
  "2027-01, closed",
]);
const facts = report.slice(report.indexOf("Cycle facts"), report.indexOf("</dl>", report.indexOf("Cycle facts")));
expect(facts, "cycle facts", [
  "In Phase 0 the steward selects every brief and one committed reviewer approves each result.",
  "3 selected, 1 merged, 1 returned, 1 abandoned, 1 carried",
  "Pool set by the steward</dt><dd><span class=\"t-mono-small\">120.00 USD",
  "Reservations carried in</dt><dd><span class=\"t-mono-small\">0.00 USD",
  "Pool after carried reservations</dt><dd><span class=\"t-mono-small\">120.00 USD",
  "37.75 USD, 1 brief (2027-01-003)",
  "Off in Phase 0",
  "6.9845 USD",
  "Reconciled to provider usage",
  'href="/ledger#2027-01-29"',
]);
if (facts.includes("Not reconciled")) errors.push('cycle facts: says "Not reconciled" next to a cost_reconciled record.');

// Briefs.
const briefs = section(report, "briefs");
expect(briefs, "briefs table", [
  "Table 1",
  '<a class="link link-mono" href="/ledger/briefs/2027-01-001">2027-01-001</a>',
  '<span class="t-mono-small">2027-01-002</span>',
  '<a class="link link-mono" href="/ledger/briefs/2027-01-003">2027-01-003</a>',
  "Sample brief merged in cycle 2027-01",
  "Sample brief carried to cycle 2027-02",
  "Sample data: abandoned because the scope changed.",
  ">merged<",
  ">abandoned<",
  ">returned, carried to 2027-02<",
  "@sample-reviewer-01",
  ">3.50<",
  ">1.2345<",
  ">2.25<",
  'href="https://github.com/sample-owner/sample-repo/pull/1"',
  'href="https://github.com/sample-owner/sample-repo/pull/3"',
  "Carried: the brief was still open when the cycle closed.",
]);
if (briefs.includes('href="/ledger/briefs/2027-01-002"')) errors.push("briefs table: 2027-01-002 links to a brief page the build did not write.");

// Reviewers, value records, releases, callout.
expect(section(report, "reviewers"), "reviewers table", ["Table 2", "@sample-reviewer-01", ">3 briefs<", '<td data-label="Briefs committed"><span class="t-mono-small">3<', '<td data-label="Reviews recorded"><span class="t-mono-small">2<', ">None<", ">1.5<"]);
expect(section(report, "values"), "value records", ["Table 3", "None this cycle. Value records are off until a policy record switches them on."]);
expect(section(report, "releases"), "releases", ["Table 4", "None this cycle."]);
expect(report, "callout", ["Source of figures", "Every figure on this page is read from this cycle's ledger file. Nothing is entered by hand."]);
if (/Sample data<\/span><\/span>/.test(report) || report.includes("chip-sample")) errors.push("the report shows a Sample data chip; a page built from records does not.");

if (errors.length) {
  console.error(errors.map((e) => `test-cycle-report: ${e}`).join("\n"));
  process.exit(1);
}
console.log("test-cycle-report: clean (closed cycle 2027-01 reported with every figure; open cycle 2027-02 has no report)");
