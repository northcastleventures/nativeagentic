// Brief page body (/ledger/briefs/<id>; Figma "Pages: Brief", Brief / Desktop 137:989 and
// Brief / Phone 137:1128; copy in design/pages/brief/copy.md). Title, repository, kind,
// proposer, done_when, Scope and Prompt come from the brief file (lib/brief.mjs); state,
// reviewer, budget snapshot, runs, costs and pull requests come from the ledger (replay in
// lib/ledger.mjs). Nothing here invents a value: a field the ledger has nothing for shows
// the empty text copy.md gives.
import { Marked } from "marked";
import { briefCostBreakdown } from "../lib/ledger.mjs";
import { briefPage as c } from "./content.mjs";
import { esc, externalLink, icons, sectionHeading } from "./layout.mjs";
import { actorBadge, cycleRows, fmtTime, ledgerTable, money } from "./ledger.mjs";

// Text taken from the brief file (done_when, Scope, Prompt) is marked data-verbatim="brief"
// so scripts/check-dist.mjs can tell the brief's own words from the site's markup.
// Scope is Markdown written by people; raw HTML in it is shown as text, never as markup.
const scopeMarkdown = new Marked({ gfm: true, renderer: { html: ({ text }) => esc(text) } });

const isNumber = (v) => typeof v === "number" && Number.isFinite(v);

/** A metered cost: at least 2 decimals, up to the 4 the ledger allows ("3.50", "0.8712"). */
export const formatCost = (value) => {
  if (!isNumber(value)) return "";
  const fixed = value.toFixed(4);
  return fixed.replace(/0{1,2}$/, "");
};

/** The extra fields of a record shown in its "Data" line (copy.md item 10); "" when none. */
export function recordData(record) {
  const parts = [];
  if (isNumber(record.max_usd) || isNumber(record.max_runs)) {
    parts.push([isNumber(record.max_usd) ? `max_usd ${money(record.max_usd)}` : null, isNumber(record.max_runs) ? `max_runs ${record.max_runs}` : null].filter(Boolean).join(", "));
  }
  if (record.event === "reservation_carried") {
    const bits = [isNumber(record.amount_usd) ? money(record.amount_usd) : null, record.from_cycle ? `from ${record.from_cycle}` : null].filter(Boolean).join(" ");
    parts.push([bits, record.carries !== undefined && record.carries !== null ? `carry ${record.carries}` : null].filter(Boolean).join(", "));
  } else if (isNumber(record.amount_usd)) {
    parts.push(record.event === "selected" || record.event === "reservation_added" ? `Reserved ${money(record.amount_usd)}` : `amount_usd ${money(record.amount_usd)}`);
  }
  if (typeof record.verdict === "string" && record.verdict) parts.push(`verdict: ${record.verdict}`);
  // A correction's reason is already in its Action cell.
  if (typeof record.reason === "string" && record.reason && record.event !== "correction") parts.push(`Reason: ${record.reason}`);
  return parts.filter(Boolean).join(". ");
}

/**
 * Runs from the brief's records in ledger order: each run_started paired with the next
 * run_finished; the pull request is the pr_opened that follows that run.
 */
export function briefRuns(records) {
  const runs = [];
  for (const record of records) {
    if (record.event === "run_started") runs.push({ started: record, finished: null, pr: null });
    else if (record.event === "run_finished") {
      const open = runs.findLast((r) => !r.finished);
      if (open) open.finished = record;
    } else if (record.event === "pr_opened") {
      const last = runs.at(-1);
      if (last && last.finished && !last.pr) last.pr = record;
    }
  }
  return runs;
}

/**
 * Everything the page shows, from the parsed brief file, the replayed ledger state and
 * the cycles (cyclesFromLedger, oldest first).
 */
export function briefView({ parsed, state, cycles }) {
  const fm = parsed.frontMatter;
  const id = fm.id;
  const ledgerBrief = state.briefs[id] ?? null;
  const rows = cycles.flatMap((cycle) => cycleRows(cycle, cycles, { linkBase: "/ledger" })).filter((row) => row.record.brief === id);
  for (const row of rows) row.data = recordData(row.record) || null;
  const records = rows.map((row) => row.record);
  const approved = ledgerBrief && isNumber(ledgerBrief.maxUsd);
  const maxUsd = approved ? ledgerBrief.maxUsd : fm.budget?.max_usd;
  const maxRuns = approved && isNumber(ledgerBrief.maxRuns) ? ledgerBrief.maxRuns : fm.budget?.max_runs;
  const lastCarry = ledgerBrief?.carryRecords.at(-1) ?? null;
  return {
    id,
    title: fm.title,
    repo: fm.repo,
    kind: fm.kind,
    proposer: fm.proposer,
    reviewer: ledgerBrief?.currentReviewer ? { handle: ledgerBrief.currentReviewer, committed: true } : { handle: fm.reviewer ?? null, committed: false },
    budget: { maxUsd, maxRuns, proposed: !approved },
    licence: fm.licence,
    state: ledgerBrief?.state ?? null,
    carriedTo: lastCarry?.cycle ?? null,
    doneWhen: String(fm.done_when ?? "").trim(),
    scope: parsed.raw.scope ?? "",
    prompt: parsed.raw.prompt ?? "",
    approvedSha: ledgerBrief?.approvedSha ?? null,
    runs: briefRuns(records),
    runsUsed: ledgerBrief?.runs ?? 0,
    spentE4: ledgerBrief ? briefCostBreakdown(ledgerBrief).totalE4 : 0,
    rows,
  };
}

const fact = (label, value) => `<div class="fact"><dt class="t-ui text-secondary">${esc(label)}</dt><dd>${value}</dd></div>`;
const handle = (h) => `<span class="t-mono-small">${esc(h)}</span>`;
const personBadge = (h) => `<span class="fact-actor">${actorBadge({ kind: "person", compact: false })}${handle(h)}</span>`;

function factsBlock(v) {
  const budget = isNumber(v.budget.maxUsd) && isNumber(v.budget.maxRuns)
    ? `<span class="t-mono-small">Up to ${esc(money(v.budget.maxUsd))} USD across up to ${esc(v.budget.maxRuns)} runs${v.budget.proposed ? ` ${esc(c.proposed)}` : ""}</span>`
    : "";
  const reviewer = v.reviewer.committed
    ? personBadge(v.reviewer.handle)
    : v.reviewer.handle
      ? `<span class="fact-actor">${actorBadge({ kind: "person", compact: false })}<span class="t-mono-small">${esc(v.reviewer.handle)}, ${esc(c.notCommitted)}</span></span>`
      : `<span class="t-ui">${esc(c.notCommitted)}</span>`;
  const state = v.state
    ? `<span class="fact-state"><span class="chip chip-state">${esc(v.state)}</span>${v.carriedTo ? `<span class="t-ui text-secondary">${esc(c.carriedTo)} ${esc(v.carriedTo)}</span>` : ""}</span>`
    : `<span class="t-ui">${esc(c.noRecord)}</span>`;
  return `<div class="definition-block brief-facts">
      <p class="t-ui-strong">${esc(c.factsCaption)}</p>
      <dl class="facts">
        ${[
          fact(c.facts.id, handle(v.id)),
          fact(c.facts.repo, handle(v.repo)),
          fact(c.facts.kind, `<span class="t-body-small">${esc(v.kind)}</span>`),
          fact(c.facts.proposer, personBadge(v.proposer)),
          fact(c.facts.reviewer, reviewer),
          fact(c.facts.budget, budget),
          fact(c.facts.licence, handle(v.licence)),
          fact(c.facts.state, state),
        ].join("\n        ")}
      </dl>
    </div>`;
}

function promptBlock(v) {
  return `<div class="code-frame">
      <div class="code-header"><span class="t-mono-small">${esc(c.promptLabel.lang)}</span> <span class="t-mono-small">${esc(c.promptLabel.name)}</span><span class="code-actions"><span class="hash-cell"><button type="button" class="copy-button copy-button-ink" data-copy="${esc(v.prompt)}" aria-label="Copy prompt">${icons.copy}<span class="t-label">${esc(c.copy)}</span></button></span></span></div>
      <pre class="code-block prompt-block" data-verbatim="brief"><code>${esc(v.prompt)}</code></pre>
    </div>
    ${
      v.approvedSha
        ? `<div class="prompt-hash"><p class="t-mono-small text-secondary">${esc(c.hashNote)}</p><p class="t-mono-small hash-value">${esc(v.approvedSha)}</p></div>`
        : `<p class="t-body-small">${esc(c.notApproved)}</p>`
    }`;
}

function runsBlock(v) {
  if (!v.runs.length) return `<p class="t-body-small">${esc(c.noRuns)}</p>`;
  const [run, started, finished, model, cost, pr] = c.runsColumns;
  const rows = v.runs
    .map(
      (r) => `<tr>
  <td data-label="${esc(run)}">${esc(r.started.id ?? "")}</td>
  <td data-label="${esc(started)}">${esc(fmtTime(r.started.at))}</td>
  <td data-label="${esc(finished)}">${r.finished ? esc(fmtTime(r.finished.at)) : ""}</td>
  <td data-label="${esc(model)}">${esc(r.started.model ?? "")}</td>
  <td data-label="${esc(cost)}" class="num">${r.finished ? esc(formatCost(r.finished.cost_usd)) : ""}</td>
  <td data-label="${esc(pr)}">${typeof r.pr?.pr === "string" ? externalLink(r.pr.pr, r.pr.pr.replace(/^https:\/\/github\.com\//, ""), "link link-mono") : ""}</td>
</tr>`,
    )
    .join("\n");
  const spent = formatCost(v.spentE4 / 10000);
  return `<figure class="spec-table runs-table">
<figcaption><span class="t-mono-small text-secondary">Table 1</span> <span class="t-ui-strong">${esc(c.runsCaption)}</span></figcaption>
<div class="table-scroll"><table>
<thead><tr>${c.runsColumns.map((h) => `<th scope="col"${h === cost ? ' class="num"' : ""}>${esc(h)}</th>`).join("")}</tr></thead>
<tbody>
${rows}
<tr class="total-row"><td class="t-ui-strong">${esc(c.budgetUsed)}</td><td></td><td></td><td></td><td class="num" data-label="${esc(c.budgetUsed)}">${esc(spent)} of ${esc(money(v.budget.maxUsd) ?? "")}</td><td></td></tr>
</tbody>
</table></div>
</figure>
<p class="t-mono-small">${esc(c.runsUsed)} ${esc(v.runsUsed)} of ${esc(v.budget.maxRuns ?? "")}</p>`;
}

const section = (number, title, id, inner, { wide = false, accent = false } = {}) => `
<section class="ledger-section" aria-labelledby="${id}">
${sectionHeading(number, title, id, { accent })}
  ${wide ? `<div class="section-body section-wide">${inner}</div>` : `<div class="section-body"><div class="margin-col"></div><div class="reading-col stack-12">${inner}</div></div>`}
</section>`;

export function briefBody(v) {
  const s = c.sections;
  return `
<div class="title-block">
  <div class="margin-col"></div>
  <div class="reading-col stack-24">
    <a class="link see-briefs" href="/ledger">← Back to public ledger</a>
    <nav class="breadcrumb" aria-label="Breadcrumb"><ol class="t-mono-small">
      ${c.breadcrumb.map((b) => `<li><a class="link link-mono" href="${esc(b.href)}">${esc(b.label)}</a><span class="crumb-sep" aria-hidden="true">/</span></li>`).join("")}<li><span aria-current="page">${esc(v.id)}</span></li>
    </ol></nav>
    <h1 class="t-h1">${esc(v.title)}</h1>
    ${factsBlock(v)}
    <div class="callout callout-note">
      <p class="t-label">${esc(c.howToRead.heading)}</p>
      <p class="t-body-small">${esc(c.howToRead.body)}</p>
    </div>
    <div class="callout callout-note">
      <p class="t-label">${esc(c.ledgerState.heading)}</p>
      <p class="t-body-small">${esc(c.ledgerState.body)}</p>
    </div>
  </div>
</div>
${section("1", s.doneWhen, "done-when", `<p class="t-body" data-verbatim="brief">${esc(v.doneWhen)}</p>`)}
${section("2", s.scope, "scope", `<div class="spec-prose brief-scope" data-verbatim="brief">${scopeMarkdown.parse(v.scope)}</div>`)}
${section("3", s.prompt, "prompt", promptBlock(v))}
${section("4", s.runs, "runs", runsBlock(v), { wide: true })}
${section("5", s.record, "record", v.rows.length ? ledgerTable({ number: 2, caption: `${c.recordCaption} ${v.id}`, rows: v.rows, sample: false }) : "", { wide: true, accent: true })}`;
}
