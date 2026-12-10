// Reads ledger cycle files (ledger/YYYY-MM.jsonl, ledger spec section 1) and
// renders them. Nothing here invents a value: every cell comes from a record.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { esc, icons, sectionHeading } from "./layout.mjs";

export const CYCLE_FILE = /^(\d{4})-(\d{2})\.jsonl$/;

export function readCycles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => CYCLE_FILE.test(name))
    .sort()
    .reverse()
    .map((name) => {
      const lines = readFileSync(join(dir, name), "utf8").split("\n").filter((line) => line.trim() !== "");
      const records = lines.map((line, index) => {
        let record;
        try {
          record = JSON.parse(line);
        } catch (error) {
          throw new Error(`ledger/${name}: line ${index + 1} is not JSON (${error.message}).`);
        }
        return { record, line, seq: index + 1, hash: createHash("sha256").update(line).digest("hex") };
      });
      return { name, cycle: name.replace(/\.jsonl$/, ""), records };
    });
}

// readLedger (lib/ledger.mjs) output in readCycles' shape, oldest file first, so pages built
// from lib/ledger.mjs render rows with the same functions as the Ledger page. Lines that
// are not JSON objects are left out (check:ledger reports them).
export function cyclesFromLedger(ledger) {
  return ledger.files.map((file) => ({
    name: file.name,
    cycle: file.cycle,
    records: file.lines.filter((l) => l.record).map((l) => ({ record: l.record, line: l.text, seq: l.lineNo, hash: l.hash })),
  }));
}

export const money = (value) => {
  const n = typeof value === "number" ? value : Number.parseFloat(value);
  return Number.isFinite(n) ? n.toFixed(2) : null;
};
export const fmtTime = (at) => (typeof at === "string" ? at.replace("T", " ").replace(/\.\d+Z$/, "Z") : "");

export const actorBadge = ({ kind, forRole, compact = true, surface = "page" }) => {
  const size = compact ? "badge-compact" : "badge-default";
  if (kind === "agent" && forRole) {
    return `<span class="badge badge-agent ${size} badge-${surface}">${icons.agent}<span class="badge-agent-word">Agent,</span> <span class="badge-for">for ${icons.personMark}Person: ${esc(forRole)}</span></span>`;
  }
  if (kind === "agent") return `<span class="badge badge-agent ${size} badge-${surface}">${icons.agent}<span class="badge-agent-word">Agent</span></span>`;
  return `<span class="badge badge-person ${size} badge-${surface}">${icons.person}<span class="badge-person-word">Person</span></span>`;
};

const headerCells = ["Seq", "Time (UTC)", "Actor", "On whose authority", "Action", "Subject", "Cost (USD)", "Hash", "Prior"];

// One ledger row (and, when the row carries `data`, its "Data" line). The Ledger page and
// the brief page both render records through this function, so their rows cannot drift.
// `seqHref` links the Seq cell to the record's row on /ledger; `priorHref` overrides the
// in-page link to the prior row (the brief page links to /ledger instead).
export function ledgerRow(row, { sample = false } = {}) {
  const priorHref = row.priorHref ?? (row.priorAnchor ? `#${row.priorAnchor}` : null);
  const seq = row.seqHref ? `<a class="link link-mono" href="${esc(row.seqHref)}">${esc(row.seq)}</a>` : esc(row.seq);
  const tr = `<tr id="${esc(row.anchor)}" class="actor-${row.actor}${row.correction ? " is-correction" : ""}">
  <td data-label="Seq" class="t-mono-small text-secondary">${seq}</td>
  <td data-label="Time (UTC)" class="t-mono-small">${esc(row.time)}</td>
  <td data-label="Actor"><span class="actor-cell">${actorBadge({ kind: row.actor, forRole: row.forRole })}<span class="t-mono-small">${esc(row.id)}</span></span></td>
  <td data-label="On whose authority" class="t-ui">${esc(row.authority)}</td>
  <td data-label="Action" class="t-ui${row.correction ? " text-critical" : ""}">${esc(row.action)}</td>
  <td data-label="Subject" class="t-ui">${row.subject ? `<span class="subject">${esc(row.subject)}</span>` : ""}</td>
  <td data-label="Cost (USD)" class="t-mono-small num">${esc(row.cost ?? "")}</td>
  <td data-label="Hash" class="t-mono-small"><span class="hash-cell"><span>${esc(row.hash)}</span><button type="button" class="copy-button" data-copy="${esc(row.fullHash ?? row.hash)}" aria-label="Copy hash ${esc(row.hash)}">${icons.copy}</button></span></td>
  <td data-label="Prior" class="t-mono-small">${row.prior ? (priorHref ? `<a class="link link-mono" href="${esc(priorHref)}">#${esc(row.prior)}</a>` : `<span>#${esc(row.prior)}</span>`) : ""}${sample ? `<span class="row-sample" role="img" aria-label="Sample data">${icons.hatch}</span>` : ""}</td>
</tr>`;
  if (!row.data) return tr;
  return `${tr}
<tr class="data-row"><td colspan="${headerCells.length}"><span class="t-label">Data</span> <span class="t-mono-small">${esc(row.data)}</span></td></tr>`;
}

export function ledgerTable({ number, caption, rows, sample }) {
  const body = rows.map((row) => ledgerRow(row, { sample })).join("\n");
  return `<figure class="ledger-table">
<figcaption><span class="t-mono-small text-secondary">Table ${esc(number)}</span> <span class="t-ui-strong">${esc(caption)}</span>${sample ? sampleChipInline() : ""}</figcaption>
<div class="table-scroll"><table>
<thead><tr>${headerCells.map((h) => `<th scope="col"${h === "Cost (USD)" ? ' class="num"' : ""}>${esc(h)}</th>`).join("")}</tr></thead>
<tbody>
${body}
</tbody>
</table></div>
</figure>`;
}

const sampleChipInline = () => `<span class="chip chip-sample chip-page">${icons.hatch}<span>Sample data</span></span>`;

export function cycleSummary({ range, id, events, person, agent, total, closingHash, sample, current }) {
  return `<div class="cycle-summary${current ? " is-current" : ""}">
  <div class="cs-item"><span class="t-label">Cycle</span><span class="t-mono">${esc(range)}</span><span class="t-mono-small cs-secondary">${esc(id)}</span></div>
  <div class="cs-item"><span class="t-label">Events</span><span class="t-mono">${esc(events)}</span></div>
  <div class="cs-item">${actorBadge({ kind: "person", surface: "ink" })}<span class="t-mono cs-person">${esc(person)}</span></div>
  <div class="cs-item">${actorBadge({ kind: "agent", surface: "ink" })}<span class="t-mono cs-agent">${esc(agent)}</span></div>
  <div class="cs-item"><span class="t-label">Total cost (USD)</span><span class="t-readout">${esc(total)}</span></div>
  <div class="cs-item"><span class="t-label">Closing hash</span><span class="t-mono">${esc(closingHash)}</span></div>
  ${sample ? `<span class="cs-spacer"></span><span class="chip chip-sample chip-ink">${icons.hatch}<span>Sample data</span></span>` : ""}
</div>`;
}

// The role of the person an agent acted for. `actor.on_behalf_of` is the handle of
// "the person whose selection started the run" (ledger spec, section 2), so the role
// is read from that selection only: the latest `selected` record for the same brief,
// by that handle, before the run, in this cycle or an earlier one. Any other record
// of theirs is about another act and is never used. Null when there is no such
// record; the row then says "role not recorded". Nothing is guessed.
const NO_ROLE = "role not recorded";
export function roleOfPerson(handle, brief, beforeSeq, cycle, allCycles = []) {
  if (!handle || !brief) return null;
  const selection = [
    ...allCycles.filter((c) => c.cycle < cycle.cycle).sort((a, b) => (a.cycle < b.cycle ? -1 : 1)).flatMap((c) => c.records),
    ...cycle.records.filter((r) => r.seq < beforeSeq),
  ]
    .filter(({ record }) => record && typeof record === "object" && record.event === "selected" && record.brief === brief)
    .filter(({ record }) => record.actor?.kind !== "agent" && record.actor?.handle === handle)
    .filter(({ record }) => typeof record.actor.role === "string" && record.actor.role.trim() !== "")
    .at(-1);
  return selection ? selection.record.actor.role : null;
}

// The rows of one real cycle file, as the Ledger page shows them. `linkBase` is "" on the
// Ledger page (links stay on the page) and "/ledger" elsewhere: each row's Seq then links
// to the record's row on the Ledger page, and Prior to the prior row there. Each row keeps
// its `record` so a caller can pick a brief's rows.
export function cycleRows(cycle, allCycles = [], { linkBase = "" } = {}) {
  return cycle.records.map(({ record, seq, hash }) => {
    const actor = record.actor ?? {};
    const kind = actor.kind === "agent" ? "agent" : "person";
    const forRole = kind === "agent" && actor.on_behalf_of ? (roleOfPerson(actor.on_behalf_of, record.brief, seq, cycle, allCycles) || NO_ROLE) : null;
    const authority = kind === "agent" ? (forRole ? `Person: ${forRole}` : `Rule: ${actor.role ?? ""}`) : `Own role: ${actor.role ?? ""}`;
    const correction = record.event === "correction";
    const cost = money(record.cost_usd);
    const anchor = `${cycle.cycle}-${seq}`;
    const priorAnchor = seq > 1 ? `${cycle.cycle}-${seq - 1}` : null;
    return {
      record,
      anchor,
      seq: String(seq),
      seqHref: linkBase ? `${linkBase}#${anchor}` : null,
      time: fmtTime(record.at),
      actor: kind,
      forRole,
      id: actor.handle ?? "",
      authority,
      action: correction ? `Correction of ${record.corrects ?? ""}${record.reason ? `: ${record.reason}` : ""}` : (record.event ?? ""),
      correction,
      subject: record.brief ?? "",
      cost,
      hash: hash.slice(0, 8),
      fullHash: hash,
      prior: seq > 1 ? String(seq - 1) : null,
      priorAnchor,
      priorHref: linkBase && priorAnchor ? `${linkBase}#${priorAnchor}` : null,
    };
  });
}

// The cycle summary of a real cycle file. The Ledger page and the cycle report
// (/ledger/cycles/<cycle>) both render it through this function.
export function realCycleSummary(cycle, allCycles = [], rows = cycleRows(cycle, allCycles)) {
  const { records } = cycle;
  const times = records.map((r) => r.record.at).filter(Boolean).sort();
  const closed = records.some((r) => r.record.event === "cycle_closed");
  const count = (kind) => rows.filter((r) => r.actor === kind);
  const sum = (list) => list.reduce((acc, r) => acc + (r.cost ? Number.parseFloat(r.cost) : 0), 0);
  return cycleSummary({
    range: times.length ? `${times[0].slice(0, 10)} to ${times.at(-1).slice(0, 10)}` : cycle.cycle,
    id: `${cycle.cycle}, ${closed ? "closed" : "open"}`,
    events: String(rows.length),
    person: `${count("person").length} events, ${sum(count("person")).toFixed(2)}`,
    agent: `${count("agent").length} events, ${sum(count("agent")).toFixed(2)}`,
    total: sum(rows).toFixed(2),
    closingHash: closed ? records.at(-1).hash.slice(0, 8) : "Pending until close",
    sample: false,
    current: !closed,
  });
}

// A real cycle file, rendered with the same components as the sample. `reportHref`, when
// given, links the summary to the cycle's report (closed cycles the build writes one for).
export function renderCycle(cycle, tableNumber, allCycles = [], { reportHref = null, reportLabel = "" } = {}) {
  const rows = cycleRows(cycle, allCycles);
  const summary = realCycleSummary(cycle, allCycles, rows);
  const link = reportHref ? `\n<p class="cycle-report-link"><a class="link link-ui" href="${esc(reportHref)}">${esc(reportLabel)}</a></p>` : "";
  return `<div class="cycle" id="cycle-${esc(cycle.cycle)}">
${summary}${link}
${ledgerTable({ number: tableNumber, caption: `Ledger events, cycle ${cycle.cycle}`, rows, sample: false })}
</div>`;
}

export const ledgerSectionHeading = sectionHeading;
