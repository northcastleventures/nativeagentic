// Home and Ledger page bodies (Figma: home / Desktop 59:10, home / Phone 62:549,
// ledger / Desktop 77:526, ledger / Phone 79:526).
import { cycleReportPage, home, ledgerPage } from "./content.mjs";
import { esc, externalLink, sampleChip, sectionHeading } from "./layout.mjs";
import { actorBadge, cycleSummary, ledgerTable, renderCycle } from "./ledger.mjs";

export function homeBody() {
  const { definition: d } = home;
  return `
<section class="home-definition" aria-labelledby="definition">
  <div class="margin-col"></div>
  <div class="reading-col reading-760">
    <h1 class="t-display" id="definition">${esc(home.title)}</h1>
    <div class="definition-block">
      <p class="t-h2 term"><dfn>${esc(d.term)}</dfn></p>
      <p class="t-body">${esc(d.text)}</p>
      <p class="t-mono-small text-secondary meta"><span>${esc(d.number)}</span><span>${esc(d.asOf)}</span></p>
    </div>
    <div class="actions">
      ${home.actions.map((a) => `<a class="button button-${a.kind}" href="${esc(a.href)}">${esc(a.label)}</a>`).join("\n      ")}
    </div>
  </div>
</section>

<section class="home-section" aria-labelledby="test">
${sectionHeading(home.test.number, home.test.heading, "test")}
  <div class="section-body"><div class="margin-col"></div><div class="reading-col stack-12">
    <p class="t-body">${esc(home.test.intro)}</p>
    <ol class="test-list">
      ${home.test.questions
        .map(
          (q, i) =>
            `<li class="test-item"><span class="t-mono text-secondary index">Q${i + 1}</span><p class="t-body">${esc(q)}</p></li>`,
        )
        .join("\n      ")}
    </ol>
  </div></div>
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
