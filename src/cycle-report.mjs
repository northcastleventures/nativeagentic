// Cycle report body (/ledger/cycles/<cycle>; Figma "Pages: Cycle report", Cycle report /
// Desktop 137:4355 and Cycle report / Phone 137:4496; copy in design/pages/cycle-report/copy.md).
// Every value comes from cycleReport (lib/cycle-report.mjs), which reads the ledger; a value
// the ledger has no record for shows the empty text copy.md gives. Brief titles come from
// the brief files, when the build has one.
import { centsText, e4Text, hoursText } from "../lib/cycle-report.mjs";
import { cycleReportPage as c } from "./content.mjs";
import { esc, externalLink, sectionHeading } from "./layout.mjs";
import { actorBadge, fmtTime } from "./ledger.mjs";

const mono = (text) => `<span class="t-mono-small">${esc(text)}</span>`;
const usd = (cents) => (Number.isInteger(cents) ? mono(`${centsText(cents)} USD`) : `<span class="t-ui">${esc(c.notRecorded)}</span>`);
const none = `<span aria-hidden="true">–</span><span class="sr-only">${esc(c.none)}</span>`;
const person = (handle) => `<span class="fact-actor">${actorBadge({ kind: "person", compact: false })}${mono(handle)}</span>`;
const actor = (kind, handle) => `<span class="fact-actor">${actorBadge({ kind, compact: false })}${mono(handle)}</span>`;
const isUrl = (v) => typeof v === "string" && /^https:\/\/\S+$/.test(v);
const fact = (label, value) => `<div class="fact"><dt class="t-ui text-secondary">${esc(label)}</dt><dd>${value}</dd></div>`;
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** "36.50 USD, 1 brief (2027-01-003)", or "0.00 USD" when nothing carried out. */
export function carriedOutText(carriedOut) {
  if (!carriedOut.briefs.length) return `${centsText(0)} USD`;
  return `${centsText(carriedOut.cents)} USD, ${plural(carriedOut.briefs.length, "brief")} (${carriedOut.briefs.join(", ")})`;
}

export function briefCountsText(n) {
  return `${n.selected} selected, ${n.merged} merged, ${n.returned} returned, ${n.abandoned} abandoned, ${n.carried} carried`;
}

/** "None", or "1 released, 1 replaced". */
export function releasedText(rv) {
  const parts = [rv.released ? `${rv.released} released` : null, rv.replaced ? `${rv.replaced} replaced` : null].filter(Boolean);
  return parts.length ? parts.join(", ") : c.none;
}

function factsBlock(r) {
  const phase =
    r.phase === null
      ? `<span class="t-ui">${esc(c.notRecorded)}</span>`
      : `${mono(String(r.phase))}${r.phase === 0 ? `<span class="t-ui text-secondary fact-note">${esc(c.phase0Note)}</span>` : ""}`;
  const maintenance = r.maintenance.off ? `<span class="t-body-small">${esc(c.maintenanceOff)}</span>` : usd(r.maintenance.cents);
  const reconciliation = r.reconciliation.reconciled
    ? `<span class="fact-state"><span class="chip chip-state">${esc(c.reconciled)}</span><a class="link link-mono t-mono-small" href="/ledger#${esc(r.reconciliation.anchor)}">${esc(r.reconciliation.recordId ?? r.reconciliation.anchor)}</a></span>`
    : `<span class="fact-state"><span class="chip chip-state">${esc(c.notReconciled)}</span></span><span class="t-ui text-secondary fact-note">${esc(c.notReconciledLine)}</span>`;
  return `<div class="definition-block brief-facts report-facts">
      <p class="t-ui-strong">${esc(c.factsCaption)}</p>
      <dl class="facts">
        ${[
          fact(c.facts.phase, phase),
          fact(c.facts.briefs, mono(briefCountsText(r.briefCounts))),
          fact(c.facts.pool, usd(r.poolGrossCents)),
          fact(c.facts.carriedIn, usd(r.carriedInCents)),
          fact(c.facts.poolNet, usd(r.poolNetCents)),
          fact(c.facts.carriedOut, mono(carriedOutText(r.carriedOut))),
          fact(c.facts.maintenance, maintenance),
          fact(c.facts.cost, mono(`${e4Text(r.totalCost.e4)} USD`)),
          fact(c.facts.reconciliation, reconciliation),
        ].join("\n        ")}
      </dl>
    </div>`;
}

const table = (number, caption, columns, rows, numeric = []) => `<figure class="spec-table report-table">
<figcaption><span class="t-mono-small text-secondary">Table ${esc(number)}</span> <span class="t-ui-strong">${esc(caption)}</span></figcaption>
<div class="table-scroll"><table>
<thead><tr>${columns.map((h) => `<th scope="col"${numeric.includes(h) ? ' class="num"' : ""}>${esc(h)}</th>`).join("")}</tr></thead>
<tbody>
${rows}
</tbody>
</table></div>
</figure>`;

const emptyRow = (columns, text) => `<tr class="empty-row"><td colspan="${columns.length}" class="t-body-small">${esc(text)}</td></tr>`;

function briefsTable(r, { titles, briefPages }) {
  const [brief, title, state, reviewer, cost, pr] = c.briefsColumns;
  const rows = r.briefs
    .map((b) => {
      const id = briefPages.includes(b.id) ? `<a class="link link-mono" href="/ledger/briefs/${esc(b.id)}">${esc(b.id)}</a>` : mono(b.id);
      const name = titles[b.id] ? `<span data-verbatim="brief">${esc(titles[b.id])}</span>` : none;
      const reason = b.reason ? `<span class="report-reason t-ui text-secondary"><span class="sr-only">Reason: </span>${esc(b.reason)}</span>` : "";
      const stateText = b.stateAtClose ? `${b.stateAtClose}${b.carriedTo ? `, ${c.carriedTo} ${b.carriedTo}` : ""}` : c.notRecorded;
      const prCell = typeof b.pr === "string" ? (isUrl(b.pr) ? externalLink(b.pr, b.pr.replace(/^https:\/\/github\.com\//, ""), "link link-mono") : mono(b.pr)) : none;
      return `<tr>
  <td data-label="${esc(brief)}">${id}</td>
  <td data-label="${esc(title)}"><span class="report-title">${name}${reason}</span></td>
  <td data-label="${esc(state)}">${mono(stateText)}</td>
  <td data-label="${esc(reviewer)}">${b.reviewer ? person(b.reviewer) : `<span class="t-ui">${esc(c.none)}</span>`}</td>
  <td data-label="${esc(cost)}" class="num">${mono(e4Text(b.costE4))}</td>
  <td data-label="${esc(pr)}">${prCell}</td>
</tr>`;
    })
    .join("\n");
  return table(1, c.briefsCaption, c.briefsColumns, rows || emptyRow(c.briefsColumns, c.noneThisCycle), [cost]);
}

function reviewersTable(r) {
  const [reviewer, capacity, committed, reviews, released, hours] = c.reviewersColumns;
  const rows = r.reviewers
    .map(
      (rv) => `<tr>
  <td data-label="${esc(reviewer)}">${person(rv.handle)}</td>
  <td data-label="${esc(capacity)}">${Number.isInteger(rv.capacity) ? mono(plural(rv.capacity, "brief")) : `<span class="t-ui">${esc(c.notRecorded)}</span>`}</td>
  <td data-label="${esc(committed)}">${mono(String(rv.committed))}</td>
  <td data-label="${esc(reviews)}">${mono(String(rv.reviews))}</td>
  <td data-label="${esc(released)}"><span class="t-ui">${esc(releasedText(rv))}</span></td>
  <td data-label="${esc(hours)}">${rv.reviewHoursHundredths === null ? `<span class="t-ui">${esc(c.notRecorded)}</span>` : mono(hoursText(rv.reviewHoursHundredths))}</td>
</tr>`,
    )
    .join("\n");
  return table(2, c.reviewersCaption, c.reviewersColumns, rows || emptyRow(c.reviewersColumns, c.noneThisCycle));
}

function valuesTable(r) {
  const [brief, measure, value, source] = c.valuesColumns;
  const rows = r.valueRecords
    .map(
      (v) => `<tr>
  <td data-label="${esc(brief)}">${mono(v.brief ?? "")}</td>
  <td data-label="${esc(measure)}"><span class="t-ui">${esc(v.kind ?? "")}</span></td>
  <td data-label="${esc(value)}">${mono(v.value === null ? "" : String(v.value))}</td>
  <td data-label="${esc(source)}">${isUrl(v.source) ? externalLink(v.source, v.source, "link link-mono") : mono(v.source ?? "")}</td>
</tr>`,
    )
    .join("\n");
  return table(3, c.valuesCaption, c.valuesColumns, rows || emptyRow(c.valuesColumns, r.valueRecordsOn ? c.noneThisCycle : c.valuesOff));
}

function releasesTable(r) {
  const [release, brief, published, by, provenance] = c.releasesColumns;
  const rows = r.releases
    .map(
      (x) => `<tr>
  <td data-label="${esc(release)}">${mono(x.tag ?? "")}</td>
  <td data-label="${esc(brief)}">${mono(x.brief ?? "")}</td>
  <td data-label="${esc(published)}">${mono(fmtTime(x.at))}</td>
  <td data-label="${esc(by)}">${x.by.handle ? actor(x.by.kind, x.by.handle) : ""}</td>
  <td data-label="${esc(provenance)}">${isUrl(x.provenance) ? externalLink(x.provenance, x.provenance, "link link-mono") : mono(x.provenance ?? "")}</td>
</tr>`,
    )
    .join("\n");
  return table(4, c.releasesCaption, c.releasesColumns, rows || emptyRow(c.releasesColumns, c.noneThisCycle));
}

const section = (number, title, id, wideInner, readingInner = "") => `
<section class="ledger-section" aria-labelledby="${id}">
${sectionHeading(number, title, id, { accent: false })}
  <div class="section-body section-wide">${wideInner}</div>${
    readingInner ? `\n  <div class="section-body"><div class="margin-col"></div><div class="reading-col stack-12">${readingInner}</div></div>` : ""
  }
</section>`;

/**
 * The page body. `report` is cycleReport's result; `summary` the cycle summary HTML
 * (realCycleSummary in src/ledger.mjs); `titles` maps brief ids to their files' titles;
 * `briefPages` lists the brief ids the build writes a page for.
 */
export function cycleReportBody(report, { summary, titles = {}, briefPages = [] }) {
  const s = c.sections;
  return `
<div class="title-block">
  <div class="margin-col"></div>
  <div class="reading-col stack-24">
    <nav class="breadcrumb" aria-label="Breadcrumb"><ol class="t-mono-small">
      <li><a class="link link-mono" href="${esc(c.breadcrumb.href)}">${esc(c.breadcrumb.label)}</a><span class="crumb-sep" aria-hidden="true">/</span></li><li><span aria-current="page">${esc(c.crumb)} ${esc(report.cycle)}</span></li>
    </ol></nav>
    <h1 class="t-h1">${esc(c.title(report.cycle))}</h1>
  </div>
</div>
<div class="report-summary">
${summary}
</div>
<div class="title-block">
  <div class="margin-col"></div>
  <div class="reading-col">
    ${factsBlock(report)}
  </div>
</div>
${section("1", s.briefs, "briefs", briefsTable(report, { titles, briefPages }), `<p class="t-body">${esc(c.carriedNote)}</p>`)}
${section("2", s.reviewers, "reviewers", reviewersTable(report))}
${section("3", s.values, "values", valuesTable(report))}
${section("4", s.releases, "releases", releasesTable(report))}
<div class="title-block">
  <div class="margin-col"></div>
  <div class="reading-col">
    <div class="callout callout-note">
      <p class="t-label">${esc(c.sourceCallout.heading)}</p>
      <p class="t-body-small">${esc(c.sourceCallout.body)}</p>
    </div>
  </div>
</div>`;
}
