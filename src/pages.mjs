// Home and Ledger page bodies (Figma: NCV review 6:2 and 6:63,
// ledger / Desktop 77:526, ledger / Phone 79:526).
import { cycleReportPage, home, ledgerPage } from "./content.mjs";
import { esc, externalLink, sampleChip, sectionHeading } from "./layout.mjs";
import { actorBadge, cycleSummary, ledgerTable, renderCycle } from "./ledger.mjs";

const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const eventDate = at => `<time datetime="${esc(at.slice(0, 10))}">${esc(dateFormat.format(new Date(at)))}</time>`;

function eventName(event) {
  const label = event.replace(/^pr_/, "pull request ").replaceAll("_", " ");
  return label.charAt(0).toUpperCase() + label.slice(1);
}

// Select by ledger order, never by the live pull request state.
function latestCycle(cycles, titles) {
  const cycle = cycles.filter(c => c.records.length).sort((a, b) => b.cycle.localeCompare(a.cycle))[0];
  if (!cycle) return { recent: [] };
  const records = cycle.records.map(({ record }) => record);
  const recent = new Map();
  for (const record of records) {
    if (!record.brief || !Object.hasOwn(titles, record.brief)) continue;
    recent.delete(record.brief);
    recent.set(record.brief, record);
  }
  return { cycle, records, recent: [...recent.values()].reverse().slice(0, 3) };
}

export function ledgerExcerpt(cycles, titles, { inline = false } = {}) {
  const { cycle, records, recent } = latestCycle(cycles, titles);
  const id = inline ? ' id="public-ledger" tabindex="-1"' : "";
  if (!cycle) return `<aside${id} class="ledger-excerpt">
    ${inline ? '<a class="link see-briefs" href="#test">← Return to the test</a>' : ""}
    <a class="link" href="/ledger">Read the ledger</a></aside>`;
  const rows = recent.map(({ brief, event, at }) => {
    const href = inline ? `#brief-${brief}` : `/ledger/briefs/${brief}`;
    return `<li>
      <a class="record-link" href="${esc(href)}">
        <span class="record-meta t-mono-small"><span>${esc(brief)}</span>${eventDate(at)}</span>
        <span class="record-title">${esc(titles[brief])} <span aria-hidden="true">→</span></span>
        <span class="t-ui text-secondary">${esc(eventName(event))}</span>
      </a>
    </li>`;
  });
  return `<aside${id} class="ledger-excerpt" aria-labelledby="excerpt-title">
    ${inline ? `<div class="ledger-intro"><h2 class="t-h1">Public ledger</h2><a class="link see-briefs" href="#test">← Return to the test</a>
      <p class="t-body-small">Open a brief to see its history. A recorded event describes what happened on that date. The pull request may have changed since then.</p></div>` : ""}
    <header class="folio"><h2 id="excerpt-title"><a class="link" href="${inline ? "#public-ledger" : "#cycles"}">Public ledger</a></h2><span>Cycle ${esc(cycle.cycle)}</span></header>
    <div class="record-meta"><p class="event-count">${records.length} ${records.length === 1 ? "event" : "events"}</p>
      <p class="t-mono-small text-secondary">Last entry &nbsp;/&nbsp; ${eventDate(records.at(-1).at)}</p></div>
    ${rows.length ? `<div><p class="t-ui text-secondary">Last recorded event by brief</p><ul>${rows.join("")}</ul></div>` : ""}
    <div class="record-meta">
      <a class="link see-briefs" href="${inline ? "/ledger#cycles" : "#cycles"}"${inline ? ' target="_blank" rel="noopener"' : ""}>Open all ${records.length} ${records.length === 1 ? "record" : "records"} ↗</a>
      <a class="link see-briefs" href="/ledger/briefs">View all briefs</a>
    </div>
  </aside>`;
}

// Fragment navigation keeps answers in the original document. No answers
// are saved to the URL, browser storage, a network request or analytics.
function briefPreview(view) {
  const rows = [...view.rows].reverse();
  const id = esc(view.id);
  const last = rows[0]?.record;
  const pr = rows.find(({ record }) => record.event === "pr_opened")?.record.pr;
  const number = pr?.match(/^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/(\d+)\/?$/)?.[1];
  return `<section id="brief-${id}" class="brief-preview" tabindex="-1" aria-labelledby="title-${id}">
    <a class="link see-briefs" href="#public-ledger">← Back to public ledger</a>
    <p class="folio">Brief / ${id}</p>
    <h2 class="t-h1" id="title-${id}">${esc(view.title)}</h2>
    ${last ? `<p class="record-meta last-event t-ui"><strong>${esc(eventName(last.event))}</strong>${eventDate(last.at)}</p>` : ""}
    <div class="record-meta">
      <a class="link see-briefs" href="/ledger/briefs/${id}" target="_blank" rel="noopener">Read full brief ↗</a>
      ${number ? `<a class="link see-briefs" href="${esc(pr)}" target="_blank" rel="noopener external">Pull request #${number} ↗</a>` : ""}
    </div>
    <h3 class="t-h3">Completion criteria</h3>
    <p class="t-body" data-verbatim="brief">${esc(view.doneWhen)}</p>
    <h3 class="folio">Recorded events / ${rows.length}</h3>
    <ol>${rows.map(({ record, seqHref }) => `<li><a class="link record-meta" href="${esc(seqHref)}" target="_blank" rel="noopener">
      ${eventDate(record.at)} <span>${esc(eventName(record.event))} ↗</span>
    </a></li>`).join("")}</ol>
    <a class="link see-briefs" href="#test">← Return to the test</a>
  </section>`;
}

// Each group works without JavaScript. The counter adds feedback, with no storage or submission.
export const testScript = `<script>
(() => {
  const test = document.querySelector(".self-test");
  if (!test) return;
  const status = test.querySelector("[role=status]");
  const reset = test.querySelector("button");
  const total = test.querySelectorAll("fieldset").length;
  const update = () => {
    const answers = Array.from(test.querySelectorAll("input:checked"), input => input.value);
    const summary = answers.length === total
      ? " · " + ["Yes", "No", "Unsure"].map(label => answers.filter(value => value === label).length + " " + label.toLowerCase()).join(", ")
      : "";
    status.textContent = answers.length + " of " + total + " answered" + summary;
    reset.disabled = !answers.length;
  };
  test.addEventListener("change", update);
  reset.addEventListener("click", () => {
    test.querySelectorAll("input").forEach(input => input.checked = false);
    update();
    test.querySelector("input").focus();
  });
  reset.hidden = false;
  window.addEventListener("pageshow", update);
  update();
})();
</script>`;

export function homeBody({ cycles = [], briefTitles = {}, briefViews = [] } = {}) {
  const recent = new Set(latestCycle(cycles, briefTitles).recent.map(record => record.brief));
  const { definition: d, test } = home;
  return `
<section class="home-definition" aria-labelledby="definition">
  <div class="home-lead">
    <p class="folio">01 &nbsp; / &nbsp; Definition</p>
    <h1 class="t-display" id="definition">${esc(home.title)}</h1>
    <p class="definition-text">${esc(d.text)}</p>
    <div class="actions">
      ${home.actions.map((a) => `<a class="button button-${a.kind}" href="${esc(a.href)}">${esc(a.label)}</a>`).join("\n      ")}
    </div>
    <p class="folio">Definition / ${esc(dateFormat.format(new Date(d.asOf)))}</p>
  </div>
  ${ledgerExcerpt(cycles, briefTitles, { inline: true })}
</section>

${briefViews.filter(view => recent.has(view.id)).map(briefPreview).join("")}
<section class="self-test" aria-labelledby="test">
  <div class="test-intro">
    <p class="folio">02 &nbsp; / &nbsp; Self-assessment</p>
    <h2 id="test" tabindex="-1">${esc(test.heading)}</h2>
    <p class="t-body-small text-secondary">${esc(test.intro)}</p>
    <div class="record-meta"><p class="t-mono-small" role="status"></p>
      <button class="link" type="button" hidden>Reset answers</button>
    </div>
    <a class="link see-briefs" href="#public-ledger">Inspect public ledger →</a>
  </div>
  <ol class="questions">
    ${test.questions.map((q, i) => `<li>
      <fieldset>
        <legend><span class="question-number folio">${String(i + 1).padStart(2, "0")} / ${String(test.questions.length).padStart(2, "0")}<span class="answer-state" aria-hidden="true"></span></span>${esc(q)}</legend>
        <div class="answers">${["Yes", "No", "Unsure"].map(answer =>
          `<label><input type="radio" name="question-${i}" value="${answer}" autocomplete="off">${answer}</label>`
        ).join("")}</div>
      </fieldset>
    </li>`).join("\n    ")}
  </ol>
</section>

<section class="home-section" aria-labelledby="reading">
${sectionHeading(home.reading.number, home.reading.heading, "reading")}
  <div class="section-body"><div class="margin-col"></div><div class="reading-col">
    <ul class="reading-list">
      ${home.reading.items
        .map(
          (item) => `<li class="reading-item">
        <p class="t-mono-small text-secondary"><time datetime="${esc(item.date)}">${esc(item.date)}</time></p>
        <p class="t-body-strong title">${externalLink(item.href, item.title, "link link-title")}</p>
        <p class="t-ui text-secondary">${esc(item.source)}</p>
      </li>`,
        )
        .join("\n      ")}
    </ul>
  </div></div>
</section>

<section class="home-section" aria-labelledby="commons">
${sectionHeading(home.commons.number, home.commons.heading, "commons")}
  <div class="section-body"><div class="margin-col"></div><div class="reading-col stack-24">
    <p class="t-body">${esc(home.commons.text)}</p>
    <p class="link-row">${home.commons.links.map((l) => `<a class="link link-body" href="${esc(l.href)}">${esc(l.label)}</a>`).join("")}</p>
  </div></div>
</section>

<section class="home-section not-claimed-row" aria-label="What we do not claim">
  <div class="section-body"><div class="margin-col"></div><div class="reading-col">
    <div class="callout callout-not-claimed">
      <p class="t-label">What we do not claim</p>
      <p class="t-body-small">${home.notClaimed.map(esc).join("<br>")}</p>
    </div>
  </div></div>
</section>`;
}

// `reports`: the cycles the build writes a report page for (/ledger/cycles/<cycle>); each
// of their summaries links to it.
export function ledgerBody({ cycles, briefTitles = {}, asOf, reports = [] }) {
  const p = ledgerPage;
  const ex = p.example;
  const none = cycles.length === 0;
  let table = 0;
  const cyclesHtml = none
    ? `<div class="empty-state">
      <p class="t-label text-secondary">${esc(p.empty.label)}</p>
      <p class="t-h3">${esc(p.empty.heading)}</p>
      <p class="t-body-small text-secondary">${esc(p.empty.body)}</p>
    </div>`
    : "";
  const cycleBlocks = none ? "" : cycles.map((c) =>
        renderCycle(c, ++table, cycles, reports.includes(c.cycle) ? { reportHref: `/ledger/cycles/${c.cycle}`, reportLabel: cycleReportPage.reportLink(c.cycle) } : {}),
      ).join("\n");
  const sampleRows = ex.rows.map((r) => ({ ...r, anchor: `sample-${r.seq}`, priorAnchor: ex.rows.some((x) => x.seq === r.prior) ? `sample-${r.prior}` : "" }));

  return `
<div class="title-block">
  <div class="margin-col">
    <p class="t-label text-secondary">Ledger</p>
    <p class="t-mono-small text-secondary">As of ${esc(asOf)}</p>
  </div>
  <div class="reading-col stack-24">
    <h1 class="t-h1">${esc(p.title)}</h1>
    <a class="link see-briefs" href="/#test">← Return to the test</a>
    <p class="t-body">${esc(p.description)}</p>
    ${none ? '<a class="link see-briefs" href="/ledger/briefs">View all briefs</a>' : ledgerExcerpt(cycles, briefTitles)}
    ${
      none
        ? `<div class="callout callout-note">
      <p class="t-label">${esc(p.phase0.heading)}</p>
      <p class="t-body-small">${esc(p.phase0.body)}</p>
    </div>`
        : ""
    }
  </div>
</div>

<section class="ledger-section" aria-labelledby="cycles">
${sectionHeading("1", none ? "First cycle" : "Cycles", "cycles")}
  ${
    none
      ? `<div class="section-body"><div class="margin-col margin-meta"><p class="t-label">Status</p><p class="t-mono-small">Not opened</p></div><div class="reading-col">
    ${cyclesHtml}
  </div></div>`
      : `<div class="section-body section-wide">${cycleBlocks}</div>`
  }
</section>

<section class="ledger-section" aria-labelledby="example">
${sectionHeading("2", "Example", "example")}
  <div class="section-body"><div class="margin-col margin-meta"><p class="t-label">Sample data</p><p class="t-mono-small">Format only</p></div><div class="reading-col stack-12">
    ${sampleChip()}
    <p class="t-body-small">${esc(ex.intro)}</p>
  </div></div>
  <div class="sample-ledger">
    ${cycleSummary({ ...ex.summary, sample: true, current: false })}
    ${ledgerTable({ number: table + 1, caption: ex.caption, rows: sampleRows, sample: true })}
  </div>
</section>

<section class="ledger-section" aria-labelledby="how-to-read">
${sectionHeading("3", "How to read this", "how-to-read")}
  <div class="section-body"><div class="margin-col margin-meta"><p class="t-label">${esc(p.howToRead.marginLabel)}</p><p class="t-mono-small">${esc(p.howToRead.marginNote)}</p></div><div class="reading-col stack-24">
    ${p.howToRead.items
      .map(
        (item) => `<div class="read-item">
      <h3 class="t-h4">${esc(item.term)}</h3>
      ${item.badges ? `<p class="badge-row">${actorBadge({ kind: "person", compact: false })}${actorBadge({ kind: "agent", compact: false })}${actorBadge({ kind: "agent", forRole: "steward", compact: false })}</p>` : ""}
      <p class="t-body">${esc(item.text)}</p>
    </div>`,
      )
      .join("\n    ")}
  </div></div>
</section>`;
}

// Copies a hash. The outcome is a word beside the button ("Copied" or "Copy failed"),
// never a colour alone, and is announced in a live region that is cleared first, so a
// second identical outcome is announced again (first-party, no dependencies).
export const copyScript = `<div class="sr-only" aria-live="polite" id="copy-status"></div>
<script>
(() => {
  const status = document.getElementById("copy-status");
  const timers = new WeakMap();
  const show = (button, text, failed) => {
    let note = button.nextElementSibling;
    if (!note || !note.classList.contains("copy-note")) {
      note = document.createElement("span");
      note.className = "copy-note";
      note.setAttribute("aria-hidden", "true");
      button.after(note);
    }
    note.textContent = text;
    note.classList.toggle("is-failed", failed);
    status.textContent = "";
    setTimeout(() => { status.textContent = text; }, 50);
    clearTimeout(timers.get(button));
    timers.set(button, setTimeout(() => { note.remove(); status.textContent = ""; }, 2000));
  };
  document.addEventListener("click", async (event) => {
    const button = event.target.closest(".copy-button");
    if (!button) return;
    try {
      await navigator.clipboard.writeText(button.dataset.copy);
      show(button, "Copied", false);
    } catch {
      show(button, "Copy failed", true);
    }
  });
})();
</script>`;
