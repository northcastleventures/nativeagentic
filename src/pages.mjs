// Home and Ledger page bodies (Figma: NCV review 6:2 and 6:63,
// ledger / Desktop 77:526, ledger / Phone 79:526).
import { cycleReportPage, home, ledgerPage } from "./content.mjs";
import { esc, externalLink, sampleChip, sectionHeading } from "./layout.mjs";
import { actorBadge, cycleSummary, ledgerTable, renderCycle } from "./ledger.mjs";

// Render a historical excerpt, never a live Git status. Only link published briefs.
export function ledgerExcerpt(cycles, briefIds) {
  const cycle = cycles.filter(c => c.records.length).sort((a,b) => b.cycle.localeCompare(a.cycle))[0];
  if (!cycle) return `<aside class="ledger-excerpt"><a class="link" href="/ledger">Read the ledger</a></aside>`;
  const records = cycle.records.map(({ record }) => record);
  const recent = new Map();
  for (const { brief, event } of records) {
    if (!brief || !briefIds.includes(brief)) continue;
    recent.delete(brief);
    recent.set(brief, event);
  }
  const date = records.at(-1).at.slice(0, 10);
  const last = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(date));
  const rows = [...recent].slice(-3).map(([id, event]) => {
    const label = event.replace(/^pr_/, "pull request ").replaceAll("_", " ");
    return `<li><a class="link t-mono-small" href="/ledger/briefs/${esc(id)}">${esc(id)}</a><span class="t-ui text-secondary">${esc(label[0].toUpperCase() + label.slice(1))}</span></li>`;
  });
  return `<aside class="ledger-excerpt" aria-labelledby="excerpt-title">
    <header class="folio"><h2 id="excerpt-title"><a class="link" href="/ledger">Public ledger</a></h2><span>Cycle ${esc(cycle.cycle)}</span></header>
    <div><p class="event-count">${records.length} ${records.length === 1 ? "event" : "events"}</p>
    <p class="t-mono-small text-secondary">Last entry &nbsp;/&nbsp; <time datetime="${esc(date)}">${esc(last)}</time></p></div>
    ${rows.length ? `<div><p class="t-ui text-secondary">Last recorded event by brief</p><ul>${rows.join("")}</ul></div>` : ""}
    <a class="link see-briefs" href="/ledger/briefs">View all briefs</a>
  </aside>`;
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

export function homeBody({ cycles = [], briefIds = [] } = {}) {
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
    <p class="t-mono-small text-secondary">Definition · ${esc(d.asOf)}</p>
  </div>
  ${ledgerExcerpt(cycles, briefIds)}
</section>

<section class="self-test" aria-labelledby="test">
  <div class="test-intro">
    <p class="folio">02 &nbsp; / &nbsp; Self-assessment</p>
    <h2 id="test">${esc(test.heading)}</h2>
    <p class="t-mono-small" role="status"></p>
    <p class="t-body-small text-secondary">${esc(test.intro)}</p>
    <button class="link" type="button" hidden>Reset answers</button>
  </div>
  <ol class="questions">
    ${test.questions.map((q, i) => `<li>
      <fieldset>
        <legend><span class="sr-only">Question ${i + 1}. </span>${esc(q)}</legend>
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
export function ledgerBody({ cycles, asOf, reports = [] }) {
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
    <p class="t-body">${esc(p.description)}</p>
    <a class="link see-briefs" href="/ledger/briefs">View all briefs</a>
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
