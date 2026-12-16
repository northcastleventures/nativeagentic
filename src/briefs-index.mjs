// /ledger/briefs. Figma Pages: Briefs 137:11408 (desktop, phone and both empty
// states), design/pages/briefs/copy.md. Only list views the build wrote pages for.
import { e4Text } from "../lib/cycle-report.mjs";
import { TERMINAL_STATES } from "../lib/ledger.mjs";
import { briefPage, cycleReportPage } from "./content.mjs";
import { esc, externalLink } from "./layout.mjs";
import { actorBadge, money } from "./ledger.mjs";

export const briefsDescription = "Every brief proposed to the commons, newest first. State is read from the ledger.";
const columns = ["Brief", "Title", "Kind", "Proposer", "Reviewer", "State", "Budget cap (USD)", "Metered cost (USD)", "Pull request"];
const filters = { all: "All", open: "Open", merged: "Merged", ended: "Rejected or abandoned" };
const group = (state) => !TERMINAL_STATES.includes(state) ? "open" : state === "merged" ? "merged" : "ended";
const mono = (text) => `<span class="t-mono-small">${esc(text)}</span>`;
const person = (handle) => `<span class="fact-actor">${actorBadge({ kind: "person" })}${mono(handle)}</span>`;
const reading = (content) => `<div class="section-body"><div class="margin-col"></div><div class="reading-col stack-24">${content}</div></div>`;

function pullRequest(pr) {
  if (!pr || !/^https:\/\/\S+$/.test(pr)) return mono(pr || "—");
  const number = pr.match(/^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/(\d+)\/?$/)?.[1];
  return externalLink(pr, number ? `PR ${number}` : pr, "link link-mono t-mono-small");
}

function briefRow(v, record) {
  const reviewer = v.reviewer.handle
    ? person(v.reviewer.committed ? v.reviewer.handle : `${v.reviewer.handle}, ${briefPage.notCommitted}`)
    : `<span class="t-ui">${esc(briefPage.notCommitted)}</span>`;
  const carry = v.carriedTo ? `<span class="t-ui text-secondary">${esc(briefPage.carriedTo)} ${esc(v.carriedTo)}</span>` : "";
  const state = v.state
    ? `<span class="fact-state"><span class="chip chip-state">${esc(v.state)}</span>${carry}</span>`
    : `<span class="t-ui">${esc(briefPage.noRecord)}</span>`;
  const cells = [
    `<a class="link link-mono t-mono-small" href="/ledger/briefs/${esc(v.id)}">${esc(v.id)}</a>`,
    `<span data-verbatim="brief">${esc(v.title)}</span>`,
    `<span class="t-ui">${esc(v.kind)}</span>`,
    person(v.proposer),
    reviewer,
    state,
    mono(money(v.budget.maxUsd) ?? "—"),
    mono(record?.selectedAt ? e4Text(v.spentE4) : "—"),
    pullRequest(record?.prs.at(-1)),
  ];
  return `<tr data-brief-group="${group(v.state)}">
  ${cells.map((cell, i) => `<td data-label="${esc(columns[i])}"${i === 6 || i === 7 ? ' class="num"' : ""}>${cell}</td>`).join("\n  ")}
</tr>`;
}

function briefsTable(views, state) {
  // Sorting fixed-width ids also groups a carried brief under its original cycle.
  const newest = views.toSorted((a, b) => b.id.localeCompare(a.id));
  const cycles = Map.groupBy(newest, (view) => view.id.slice(0, 7));
  const phases = new Map(state.cycles.map((cycle) => [cycle.id, cycle.closed ? "closed" : "open"]));
  const groups = [...cycles].map(([cycle, briefs]) => `<tbody>
<tr class="briefs-cycle"><th scope="rowgroup" colspan="${columns.length}">Cycle ${esc(cycle)}, ${phases.get(cycle) ?? "not opened"}</th></tr>
${briefs.map((view) => briefRow(view, state.briefs[view.id])).join("\n")}
</tbody>`);
  return `<figure class="spec-table briefs-table">
<figcaption id="briefs-caption"><span class="t-mono-small text-secondary">Table 1</span> <span class="t-ui-strong">All briefs</span></figcaption>
<div class="table-scroll"><table aria-labelledby="briefs-caption">
<thead><tr>${columns.map((name) => `<th scope="col">${esc(name)}</th>`).join("")}</tr></thead>
${groups.join("\n")}
</table></div>
</figure>`;
}

export function briefsIndexBody(views, state) {
  const [ledger, briefs] = briefPage.breadcrumb;
  const intro = reading(`<nav class="breadcrumb" aria-label="Breadcrumb"><ol class="t-mono-small">
    <li><a class="link link-mono" href="${esc(ledger.href)}">${esc(ledger.label)}</a><span class="crumb-sep" aria-hidden="true">/</span></li><li><span aria-current="page">${esc(briefs.label)}</span></li>
  </ol></nav>
  <div class="briefs-intro">
    <h1 class="t-h1">${esc(briefs.label)}</h1>
    <p class="t-body">${esc(briefsDescription)}</p>
    <p class="t-body">A brief is one unit of work, small enough to finish in one pull request. A reviewer commits to it before any agent runs.</p>
  </div>`);
  if (!views.length) return intro + reading(`<p class="t-body">No brief has been proposed yet.</p>
    <p class="link-row"><a class="link link-body" href="/specification/brief#section-3">See how to propose one</a></p>`);
  const buttons = Object.entries(filters).map(([key, label]) =>
    `<button class="button button-secondary" type="button" data-filter="${key}" aria-pressed="${key === "all"}">${esc(label)}</button>`).join("\n");
  const notes = reading(`<div class="callout callout-note">
    <p class="t-label">${esc(briefPage.howToRead.heading)}</p>
    <p class="t-body-small">${esc(briefPage.howToRead.body)}</p>
  </div>
  <p class="t-body-small">${esc(cycleReportPage.carriedNote)}</p>`);
  return `${intro}
<div class="section-body" data-brief-filters hidden>
  <div class="margin-col"></div>
  <div class="reading-col briefs-filters" role="group" aria-label="Filter briefs by state">${buttons}</div>
</div>
<div class="section-wide" data-brief-results>${briefsTable(views, state)}${notes}</div>
<div class="section-body" data-brief-empty hidden>
  <div class="margin-col"></div><p class="reading-col t-body" role="status">No briefs match this filter.</p>
</div>`;
}

// Same delivery as the copy buttons. Until this runs, every brief is readable.
export const briefsFilterScript = `<script>
(() => {
  const filters = document.querySelector("[data-brief-filters]");
  const results = document.querySelector("[data-brief-results]");
  const empty = document.querySelector("[data-brief-empty]");
  const buttons = filters.querySelectorAll("button");
  for (const button of buttons) {
    button.addEventListener("click", () => {
      const filter = button.dataset.filter;
      for (const item of buttons) item.setAttribute("aria-pressed", String(item === button));
      let matches = 0;
      for (const cycle of results.querySelectorAll("tbody")) {
        let count = 0;
        for (const row of cycle.querySelectorAll("[data-brief-group]")) {
          row.hidden = filter !== "all" && row.dataset.briefGroup !== filter;
          if (!row.hidden) count++;
        }
        cycle.hidden = count === 0;
        matches += count;
      }
      results.hidden = matches === 0;
      empty.hidden = matches !== 0;
    });
  }
  filters.hidden = false;
})();
</script>`;
