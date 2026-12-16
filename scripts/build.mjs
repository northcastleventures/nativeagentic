#!/usr/bin/env node
// Builds the static site into dist/.
//
//   node scripts/build.mjs [--out <dir>] [--ledger <dir>] [--briefs <dir>]
//
// Pages: / (home), /specification/brief and /specification/ledger (rendered from
// specs/*.md at build time), /ledger (rendered from ledger/*.jsonl), and
// /ledger/briefs (src/briefs-index.mjs) and /ledger/briefs/<id>, one per brief file in briefs/ (src/brief-page.mjs; state and
// costs from the ledger through lib/ledger.mjs), and /ledger/cycles/<cycle>, one report per
// cycle whose file holds a cycle_closed record (lib/cycle-report.mjs, src/cycle-report.mjs;
// indexed and in the sitemap like the other pages). Fonts are
// copied from the @fontsource packages with their OFL licence files. No network;
// one environment variable, Vercel's VERCEL_ENV: a production build adds the GA4 snippet (src/layout.mjs).
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BRIEF_ID, parseBrief, validateBriefShape } from "../lib/brief.mjs";
import { closedCycles, cycleReport } from "../lib/cycle-report.mjs";
import { readLedger, replay } from "../lib/ledger.mjs";
import { briefBody, briefView } from "../src/brief-page.mjs";
import { briefsDescription, briefsFilterScript, briefsIndexBody } from "../src/briefs-index.mjs";
import { cycleReportBody } from "../src/cycle-report.mjs";
import { page } from "../src/layout.mjs";
import { cyclesFromLedger, readCycles, realCycleSummary } from "../src/ledger.mjs";
import { copyScript, homeBody, ledgerBody, testScript } from "../src/pages.mjs";
import { parseSpec, renderSpec, specPages } from "../src/spec.mjs";
import { cycleReportPage, home, ledgerPage, notFound, site } from "../src/content.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? resolve(process.argv[i + 1]) : fallback;
};
const out = arg("--out", join(root, "dist"));
const ledgerDir = arg("--ledger", join(root, "ledger"));
const briefsDir = arg("--briefs", join(root, "briefs"));

// The date of the last commit, for "Last changed" and the ledger's "As of".
// Falls back to the build date when there is no Git history (a tarball build).
const gitDate = (...paths) => {
  try {
    const date = execFileSync("git", ["log", "-1", "--format=%cs", "--", ...paths], { cwd: root, encoding: "utf8" }).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  } catch {
    // no git
  }
  return new Date().toISOString().slice(0, 10);
};

rmSync(out, { recursive: true, force: true });
const write = (path, content) => {
  const full = join(out, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
};

// Specifications.
const specs = Object.fromEntries(
  Object.keys(specPages).map((file) => [file, parseSpec(readFileSync(join(root, "specs", file), "utf8"))]),
);
const brief = specs["native-agentic-brief.md"];
const meta = {
  specVersion: `${brief.version ?? ""}${brief.status ? ` (${brief.status.toLowerCase()})` : ""}`.trim(),
  lastChanged: gitDate(),
};

const pages = [];
for (const [file, spec] of Object.entries(specs)) {
  const { route } = specPages[file];
  pages.push({
    file: `${route.slice(1)}.html`,
    path: route,
    html: page({
      path: route,
      title: `${spec.title} · Native Agentic`,
      description: `${spec.title}, ${spec.status ? `${spec.status.toLowerCase()} ` : ""}${spec.version ?? ""}. Rendered from specs/${file}.`,
      active: "specification",
      body: `<div class="page-spec">${renderSpec({ file, spec, all: specs })}</div>`,
      meta,
    }),
  });
}
const cycles = readCycles(ledgerDir);
const ledger = readLedger(ledgerDir);
// Cycle reports: one per cycle with a cycle_closed record in its own file.
const reportCycles = closedCycles(ledger.entries).filter((cycle) => cycles.some((c) => c.cycle === cycle));
// Brief pages: one per brief file (briefs/<id>.md). A file that breaks the format stops the build.
const ledgerState = replay(ledger.entries);
const ledgerCycles = cyclesFromLedger(ledger);
const briefFiles = existsSync(briefsDir) ? readdirSync(briefsDir).filter((n) => BRIEF_ID.test(n.replace(/\.md$/, "")) && n.endsWith(".md")).sort() : [];
const briefTitles = {};
const briefViews = [];
for (const name of briefFiles) {
  const parsed = parseBrief(readFileSync(join(briefsDir, name), "utf8"), { path: name });
  const problems = validateBriefShape(parsed, { fundersAllowed: true });
  if (problems.length) throw new Error(`build: ${name}: ${problems.map((p) => p.message).join("; ")}`);
  if (parsed.frontMatter.id !== name.replace(/\.md$/, "")) throw new Error(`build: ${name}: the file name must be ${parsed.frontMatter.id}.md`);
  const view = briefView({ parsed, state: ledgerState, cycles: ledgerCycles });
  briefTitles[view.id] = view.title;
  briefViews.push(view);
  const route = `/ledger/briefs/${view.id}`;
  pages.push({
    file: `${route.slice(1)}.html`,
    path: route,
    html: page({
      path: route,
      title: `${view.title} · Native Agentic`,
      description: `Brief ${view.id}, ${view.kind}, for ${view.repo}: ${view.title}.`,
      active: "ledger",
      body: `<div class="page-ledger page-brief">${briefBody(view)}</div>`,
      scripts: copyScript,
      meta,
    }),
  });
}
pages.push({
  file: "ledger.html",
  path: "/ledger",
  html: page({
    path: "/ledger",
    title: "Ledger · Native Agentic",
    description: ledgerPage.description,
    active: "ledger",
    body: `<div class="page-ledger">${ledgerBody({ cycles, briefTitles, asOf: gitDate("ledger"), reports: reportCycles })}</div>`,
    scripts: copyScript,
    meta,
  }),
});
// The index links exactly the pages created above, including briefs with no records yet.
pages.push({
  file: "ledger/briefs.html",
  path: "/ledger/briefs",
  html: page({
    path: "/ledger/briefs",
    title: "Briefs · Native Agentic",
    description: briefsDescription,
    active: "ledger",
    body: `<div class="page-ledger page-briefs">${briefsIndexBody(briefViews, ledgerState)}</div>`,
    scripts: briefViews.length ? briefsFilterScript : "",
    meta,
  }),
});
pages.unshift({
  file: "index.html",
  path: "/",
  html: page({ path: "/", title: "What native agentic means · Native Agentic", description: home.description, active: "", body: homeBody({ cycles, briefTitles, briefViews }), scripts: testScript, meta }),
});
// Cycle reports. Brief ids link to /ledger/briefs/<id> only where the loop above wrote that page.
for (const cycle of reportCycles) {
  const report = cycleReport(ledger.entries, cycle);
  if (!report) continue;
  const route = `/ledger/cycles/${cycle}`;
  pages.push({
    file: `${route.slice(1)}.html`,
    path: route,
    html: page({
      path: route,
      title: `${cycleReportPage.title(cycle)} · Native Agentic`,
      description: cycleReportPage.description(cycle),
      active: "ledger",
      body: `<div class="page-ledger page-report">${cycleReportBody(report, {
        summary: realCycleSummary(cycles.find((c) => c.cycle === cycle), cycles),
        titles: briefTitles,
        briefPages: Object.keys(briefTitles),
      })}</div>`,
      meta,
    }),
  });
}
pages.push({
  file: "404.html",
  html: page({
    path: "/404",
    title: "Page not found · Native Agentic",
    description: notFound.body,
    active: "",
    body: `<section class="not-found"><h1 class="t-h1">${notFound.title}</h1><p class="t-body">${notFound.body}</p><ul class="not-found-links">${notFound.links.map((l) => `<li><a class="link link-body" href="${l.href}">${l.label}</a></li>`).join("")}</ul></section>`,
    meta,
    noindex: true,
  }),
});
for (const p of pages) write(p.file, p.html);

// Styles.
write("styles/site.css", `${readFileSync(join(root, "src/styles/tokens.css"), "utf8")}\n${readFileSync(join(root, "src/styles/site.css"), "utf8")}`);

// Fonts (SIL Open Font License 1.1), self-hosted.
const fonts = [
  ["@fontsource-variable/source-serif-4", ["source-serif-4-latin-wght-normal.woff2", "source-serif-4-latin-wght-italic.woff2"], "OFL-Source-Serif-4.txt"],
  ["@fontsource/ibm-plex-sans", ["ibm-plex-sans-latin-400-normal.woff2", "ibm-plex-sans-latin-500-normal.woff2", "ibm-plex-sans-latin-600-normal.woff2"], "OFL-IBM-Plex-Sans.txt"],
  ["@fontsource/ibm-plex-mono", ["ibm-plex-mono-latin-400-normal.woff2", "ibm-plex-mono-latin-500-normal.woff2"], "OFL-IBM-Plex-Mono.txt"],
];
mkdirSync(join(out, "fonts"), { recursive: true });
for (const [pkg, files, licence] of fonts) {
  const dir = join(root, "node_modules", pkg);
  for (const f of files) copyFileSync(join(dir, "files", f), join(out, "fonts", f));
  copyFileSync(join(dir, "LICENSE"), join(out, "fonts", licence));
}

copyFileSync(join(root, "public/share.png"), join(out, "share.png"));

// Favicon: the lockup bar on the page surface, from the tokens.
const tokens = JSON.parse(readFileSync(join(root, "tokens/tokens.json"), "utf8")).color;
write(
  "favicon.svg",
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="4" fill="${tokens["surface-default"].value}"/><rect x="13" y="6" width="6" height="20" fill="${tokens["brand-orange"].value}"/></svg>\n`,
);

// robots.txt and sitemap.xml: every page but the 404 is open to search engines (Parham, 2026-12-10).
// The sitemap lists the pages that carry a canonical link, at the served host (site.origin):
// every page but the 404, which carries noindex.
write("robots.txt", `${readFileSync(join(root, "public/robots.txt"), "utf8").trimEnd()}\nSitemap: ${site.origin}/sitemap.xml\n`);
write(
  "sitemap.xml",
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pages
    .filter((p) => p.path && !p.noindex)
    .map((p) => `  <url><loc>${site.origin}${p.path === "/" ? "/" : p.path}</loc></url>`)
    .join("\n")}\n</urlset>\n`,
);

console.log(`build: ${pages.length} pages (${briefFiles.length} brief page(s), ${reportCycles.length} cycle report(s)), ${cycles.length} ledger cycle file(s) -> ${out}`);
