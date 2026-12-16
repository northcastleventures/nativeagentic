#!/usr/bin/env node
// Checks the built site in dist/ (run `pnpm build` first):
// - every page exists, has one <h1>, a title, a description and Open Graph tags; every page but the
//   404 (cycle reports at /ledger/cycles/<cycle> included) carries a canonical link at the served
//   host and no noindex, and the 404 carries noindex and no canonical link;
// - robots.txt allows crawling and names the sitemap; sitemap.xml lists exactly the canonical URLs;
// - vercel.json sends no X-Robots-Tag;
// - no third-party script, stylesheet or font (but for the Ventures stream's GA4 snippet on a production
//   build): every src/href is local, except the
//   allowed outside links (reading list, Native Agentic social pages, the contact
//   address, and links the specifications themselves carry);
// - every internal link and #fragment resolves; no duplicate ids;
// - the briefs index lists each brief page and links back to the ledger; every brief file
//   has its page at /ledger/briefs/<id> with the brief's title as <h1> and a breadcrumb back
//   to the index. Both may link to the pull requests the ledger's pr_opened records name;
// - every cycle with a cycle_closed record in its own file has its report at /ledger/cycles/<cycle>
//   with "Cycle <cycle> report" as <h1>, and no other cycle has one; a report may link to the pull
//   requests, release provenance and value sources the ledger names;
// - fonts are self-hosted with their OFL licence files;
// - the footer carries the contact facts on every page;
// - only site files are deployed.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { BRIEF_ID, parseBrief } from "../lib/brief.mjs";
import { closedCycles } from "../lib/cycle-report.mjs";
import { readLedger } from "../lib/ledger.mjs";
import { home, site } from "../src/content.mjs";
import { analyticsSnippet } from "../src/layout.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = join(root, "dist");
const errors = [];
const fail = (m) => errors.push(m);
if (!existsSync(dist)) {
  console.error("check-dist: dist/ does not exist. Run `pnpm build` first.");
  process.exit(1);
}

const expected = {
  "index.html": "What native agentic means",
  "specification/brief.html": "Native agentic briefs: specification",
  "specification/ledger.html": "Native agentic ledger: specification",
  "ledger.html": "Public ledger",
  "ledger/briefs.html": "Briefs",
  "404.html": "Page not found",
};
// One page per brief file (scripts/build.mjs), titled with the brief's own title.
const briefsDir = join(root, "briefs");
for (const name of existsSync(briefsDir) ? readdirSync(briefsDir).filter((n) => n.endsWith(".md") && BRIEF_ID.test(n.slice(0, -3))) : []) {
  const fm = parseBrief(readFileSync(join(briefsDir, name), "utf8")).frontMatter;
  expected[`ledger/briefs/${name.slice(0, -3)}.html`] = String(fm?.title ?? "");
}
// Pull requests the ledger names (pr_opened); the home previews, brief pages and cycle reports link to them.
const ledgerEntries = readLedger(join(root, "ledger")).entries;
const prLinks = new Set(
  ledgerEntries
    .map((e) => e.record)
    .filter((r) => r && r.event === "pr_opened" && typeof r.pr === "string")
    .map((r) => r.pr),
);
// Release provenance and value sources the ledger names; cycle reports link to them.
const reportLinks = new Set([
  ...prLinks,
  ...ledgerEntries.map((e) => e.record?.release?.provenance).filter((v) => typeof v === "string"),
  ...ledgerEntries.map((e) => (e.record?.event === "value_recorded" ? e.record.value_source : null)).filter((v) => typeof v === "string"),
]);
// One report per cycle whose file holds a cycle_closed record (scripts/build.mjs); they are indexed like the other pages.
const reportFiles = new Set(closedCycles(ledgerEntries).map((cycle) => `ledger/cycles/${cycle}.html`));
for (const file of reportFiles) expected[file] = `Cycle ${file.slice(14, -5)} report`;
const isReportFile = (file) => file.startsWith("ledger/cycles/");
// Words taken from a brief file (data-verbatim="brief", and the prompt's copy value) are the
// brief's text, escaped by the build: they may name analytics without loading any.
const withoutBriefText = (html) =>
  html.replace(/<(\w+)\b[^>]*data-verbatim="brief"[^>]*>[\s\S]*?<\/\1>/g, "").replace(/\sdata-copy="[^"]*"/g, "");

const walk = (dir) =>
  readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
const files = walk(dist).map((p) => relative(dist, p));

for (const file of files) {
  if (!/^(index\.html|404\.html|ledger\.html|ledger\/briefs(\/\d{4}-\d{2}-\d{3})?\.html|ledger\/cycles\/\d{4}-\d{2}\.html|specification\/(brief|ledger)\.html|robots\.txt|sitemap\.xml|favicon\.svg|share\.png|styles\/site\.css|fonts\/[a-z0-9-]+\.woff2|fonts\/OFL-[A-Za-z0-9-]+\.txt)$/.test(file)) {
    fail(`dist/${file} is not a site file.`);
  }
  if (isReportFile(file) && !reportFiles.has(file)) fail(`dist/${file}: a cycle report for a cycle with no cycle_closed record.`);
}
for (const licence of ["OFL-Source-Serif-4.txt", "OFL-IBM-Plex-Sans.txt", "OFL-IBM-Plex-Mono.txt"]) {
  const path = join(dist, "fonts", licence);
  if (!existsSync(path) || !/SIL Open Font License/.test(readFileSync(path, "utf8"))) fail(`dist/fonts/${licence} is missing or not the OFL.`);
}
const robots = existsSync(join(dist, "robots.txt")) ? readFileSync(join(dist, "robots.txt"), "utf8") : "";
if (!/^User-agent:\s*\*\s*$/m.test(robots) || /^Disallow:\s*\S/m.test(robots)) fail("dist/robots.txt must be `User-agent: *` with nothing disallowed.");
if (!robots.includes(`Sitemap: ${site.origin}/sitemap.xml`)) fail(`dist/robots.txt must name ${site.origin}/sitemap.xml.`);
if (/X-Robots-Tag/i.test(readFileSync(join(root, "vercel.json"), "utf8"))) fail("vercel.json must not send X-Robots-Tag: the site is open to search engines.");
const css = readFileSync(join(dist, "styles/site.css"), "utf8");
for (const m of css.matchAll(/url\(\s*["']?([^"')]+)/g)) {
  if (!m[1].startsWith("/fonts/")) fail(`site.css loads ${m[1]}; only /fonts/ is allowed.`);
}
if (/@import/.test(css)) fail("site.css must not @import.");

const pages = new Map(files.filter((f) => f.endsWith(".html")).map((f) => [f, readFileSync(join(dist, f), "utf8")]));
const ids = new Map([...pages].map(([f, html]) => [f, [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])]));
const resolve = (path) => {
  if (path === "/" || path === "") return "index.html";
  const clean = path.replace(/^\//, "").replace(/\/$/, "");
  if (pages.has(`${clean}.html`)) return `${clean}.html`;
  if (files.includes(clean)) return clean;
  return null;
};

// Outside links the site may carry. Spec pages may also carry the links written in
// the specification files (they are moved verbatim).
const specLinks = new Set(
  ["native-agentic-brief.md", "native-agentic-ledger.md"].flatMap((f) =>
    [...readFileSync(join(root, "specs", f), "utf8").matchAll(/\]\((https?:\/\/[^)\s]+)\)/g)].map((m) => m[1]),
  ),
);
const allowed = new Set([site.contact.web, site.contact.inquiry, `mailto:${site.contact.email}`, ...site.social.map((s) => s.href), ...home.reading.items.map((i) => i.href)]);

for (const [file, expectedH1] of Object.entries(expected)) {
  const html = pages.get(file);
  if (!html) {
    fail(`dist/${file} is missing.`);
    continue;
  }
  const h1s = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/g)];
  if (h1s.length !== 1) fail(`dist/${file}: ${h1s.length} <h1>; expected one.`);
  else if (h1s[0][1].replace(/<[^>]+>/g, "").trim() !== expectedH1) fail(`dist/${file}: <h1> is "${h1s[0][1]}", expected "${expectedH1}".`);
}

const card = readFileSync(join(dist, "share.png"));
if (card.readUInt32BE(16) !== 1200 || card.readUInt32BE(20) !== 630) fail("Share card should be 1200 by 630 pixels.");
const canonicals = new Set();
for (const [file, html] of pages) {
  const where = `dist/${file}`;
  const noindex = html.includes('<meta name="robots" content="noindex">');
  const canonical = html.match(/<link rel="canonical" href="([^"]+)">/)?.[1];
  if (file === "404.html") {
    if (!noindex) fail(`${where}: the 404 page must carry noindex.`);
    if (canonical) fail(`${where}: the 404 page must not carry a canonical link.`);
  } else {
    if (noindex) fail(`${where}: carries noindex; only the 404 page may.`);
    const path = file === "index.html" ? "/" : `/${file.replace(/\.html$/, "")}`;
    if (canonical !== site.origin + path) fail(`${where}: canonical link is ${canonical ?? "missing"}, expected ${site.origin + path}.`);
    else canonicals.add(canonical);
    const json = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1];
    if (!json || JSON.parse(json).url !== canonical) fail(`${where}: missing or mismatched structured URL.`);
    for (const key of ['property="og:image"', 'name="twitter:image"']) {
      if (!html.includes(`<meta ${key} content="${site.origin}/share.png">`)) fail(`${where}: invalid ${key}.`);
    }
    if (!html.includes('<meta name="twitter:card" content="summary_large_image">')) fail(`${where}: missing large preview.`);
  }
  if (!/<title>[^<]+<\/title>/.test(html)) fail(`${where}: <title> missing.`);
  for (const tag of ['name="description"', 'property="og:title"', 'property="og:description"', 'property="og:url"', 'property="og:type"']) {
    if (!new RegExp(`<meta ${tag} content="[^"]+"`).test(html)) fail(`${where}: <meta ${tag}> missing.`);
  }
  const all = ids.get(file);
  for (const id of new Set(all.filter((id, i) => all.indexOf(id) !== i))) fail(`${where}: duplicate id "${id}".`);
  for (const m of html.matchAll(/<script\b[^>]*\bsrc=/g)) fail(`${where}: external script tag ${m[0]}.`);
  // The one analytics allowed: the Ventures stream's GA4 snippet, exactly as src/layout.mjs writes it (production builds only).
  const isIndex = file === "ledger/briefs.html";
  const isBrief = isIndex || file.startsWith("ledger/briefs/");
  if (isBrief) {
    const crumb = html.match(/<nav\b[^>]*aria-label="Breadcrumb"[^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? "";
    if (!crumb.includes('href="/ledger">Ledger</a>')) fail(`${where}: breadcrumb must link to the ledger.`);
    if (isIndex) {
      if (!crumb.includes('aria-current="page">Briefs<')) fail(`${where}: missing current Briefs breadcrumb.`);
      const links = [...html.matchAll(/href="\/ledger\/briefs\/(\d{4}-\d{2}-\d{3})"/g)].map((m) => m[1]);
      const ids = Object.keys(expected).filter((name) => name.startsWith("ledger/briefs/")).map((name) => name.slice(14, -5)).sort().reverse();
      if (links.join(",") !== ids.join(",")) fail(`${where}: must link to every brief exactly once, newest first.`);
    } else if (!crumb.includes('href="/ledger/briefs">Briefs</a>')) {
      fail(`${where}: breadcrumb must link to the briefs index.`);
    }
  }
  const isReport = isReportFile(file);
  const rest = (isBrief || isReport ? withoutBriefText(html) : html).split(analyticsSnippet(site.gaMeasurementId)).join("");
  if (/googleapis|gstatic|googletagmanager|gtag\(|analytics|plausible|segment\.com|vercel-insights|_vercel\/insights/i.test(rest)) {
    fail(`${where}: analytics or third-party asset reference.`);
  }
  for (const piece of [site.plannedCompanyLine, site.contact.address, site.contact.email, "© 2026 North Castle Ventures LLC"]) {
    if (!html.includes(piece)) fail(`${where}: footer is missing "${piece}".`);
  }
  const isSpec = file.startsWith("specification/");
  for (const m of html.matchAll(/\s(href|src)="([^"]*)"/g)) {
    const url = m[2].replace(/&amp;/g, "&");
    if (/^(https?:)?\/\//.test(url) || /^(mailto|tel|javascript|data):/i.test(url)) {
      if (allowed.has(url) || (isSpec && specLinks.has(url)) || ((isBrief || file === "index.html") && prLinks.has(url)) || (isReport && reportLinks.has(url)) || url === canonical) continue;
      fail(`${where}: outside link not on the allow-list: ${url}`);
      continue;
    }
    const [path, fragment] = url.split("#");
    const target = path === "" ? file : resolve(path);
    if (!target) {
      fail(`${where}: link to ${url} does not resolve.`);
      continue;
    }
    if (fragment && !(ids.get(target) ?? []).includes(fragment)) fail(`${where}: link to ${url}: no id "${fragment}" on ${target}.`);
  }
}

const sitemap = existsSync(join(dist, "sitemap.xml")) ? readFileSync(join(dist, "sitemap.xml"), "utf8") : "";
const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
if (!sitemap.includes('xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"')) fail("dist/sitemap.xml is missing or not a sitemap.");
if (locs.length !== canonicals.size || locs.some((l) => !canonicals.has(l))) fail(`dist/sitemap.xml lists ${locs.join(", ")}; expected the canonical URLs ${[...canonicals].join(", ")}.`);

if (errors.length) {
  console.error(errors.map((e) => `check-dist: ${e}`).join("\n"));
  process.exit(1);
}
console.log(`check-dist: clean (${pages.size} pages, ${reportFiles.size} cycle report(s), canonical links and sitemap agree, only the 404 noindex, no third-party assets, links and fragments resolve)`);
