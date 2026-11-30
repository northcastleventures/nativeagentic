// `reconcile <cycle>`: compares the cycle's metered run costs (run_finished
// cost_usd) with Anthropic's Usage and Cost Analytics report
// (GET /v1/organizations/analytics/cost, grouped by api_key_id), read with the
// admin key. Each brief has its own key named `commons-<brief-id>`.
// Read-only towards Anthropic. With --record it appends `cost_reconciled`.
import { fileOfCycle, replay, usdToE4 } from "../lib/ledger.mjs";

export const KEY_NAME = /^commons-(\d{4}-\d{2}-\d{3})$/;
const DAY_MS = 24 * 60 * 60 * 1000;
/** The analytics endpoint spans at most 31 days per request. */
export const MAX_SPAN_MS = 31 * DAY_MS;

/** A decimal string in cents ("1234.5678") -> integer ten-thousandths of a dollar. */
export function centsStringToE4(text) {
  if (typeof text !== "string" || !/^-?\d+(\.\d+)?$/.test(text)) return null;
  const [whole, frac = ""] = text.replace(/^-/, "").split(".");
  const e4 = Number(whole) * 100 + Number(`${frac}00`.slice(0, 2)) + (Number(frac.slice(2, 3) || 0) >= 5 ? 1 : 0);
  return text.startsWith("-") ? -e4 : e4;
}

const usd = (e4) => `$${(e4 / 10000).toFixed(2)}`;
const utcMidnight = (ms) => Math.floor(ms / DAY_MS) * DAY_MS;

/**
 * The cycle's report window: from UTC midnight of its cycle_opened day to UTC
 * midnight after its cycle_closed (or after `now` while open), split into
 * spans of at most 31 days.
 */
export function cycleWindow(cycle, { now = new Date() } = {}) {
  const start = utcMidnight(Date.parse(cycle.openedAt));
  const endSource = cycle.closedAt ? Date.parse(cycle.closedAt) : now.getTime();
  const end = utcMidnight(endSource) + DAY_MS;
  const spans = [];
  for (let s = start; s < end; s += MAX_SPAN_MS) spans.push({ starting_at: new Date(s).toISOString().replace(/\.000Z$/, "Z"), ending_at: new Date(Math.min(end, s + MAX_SPAN_MS)).toISOString().replace(/\.000Z$/, "Z") });
  return { startingAt: spans[0].starting_at, endingAt: spans.at(-1).ending_at, spans };
}

/** Sum of run_finished cost_usd per brief for the records in the cycle's file, in E4. */
export function meteredByBrief(state, cycleId) {
  const file = fileOfCycle(cycleId);
  const out = {};
  for (const ref of state.events.run_finished ?? []) {
    if (ref.file !== file || typeof ref.brief !== "string") continue;
    out[ref.brief] = (out[ref.brief] ?? 0) + (usdToE4(ref.record.cost_usd) ?? 0);
  }
  return out;
}

/**
 * Pure comparison. `keys`: [{id, name}]; `costItems`: [{group:{api_key_id}, cost:{amount, list_amount}}].
 * Returns { rows:[{brief, keyId, meteredE4, listE4, amountE4, diffE4}], otherKeys:[...], totals }.
 * The comparison uses list_amount, because the runner meters list cost.
 */
export function reconcileRows({ keys, costItems, metered }) {
  const keyToBrief = new Map();
  for (const k of keys) {
    const m = KEY_NAME.exec(k.name ?? "");
    if (m) keyToBrief.set(k.id, m[1]);
  }
  const provider = {};
  const otherKeys = {};
  for (const item of costItems) {
    const keyId = item.group?.api_key_id ?? null;
    const listE4 = centsStringToE4(item.cost?.list_amount) ?? 0;
    const amountE4 = centsStringToE4(item.cost?.amount) ?? 0;
    const brief = keyId ? keyToBrief.get(keyId) : null;
    if (!brief) {
      const k = keyId ?? "(no key)";
      otherKeys[k] = { keyId: k, listE4: (otherKeys[k]?.listE4 ?? 0) + listE4, amountE4: (otherKeys[k]?.amountE4 ?? 0) + amountE4 };
      continue;
    }
    const p = (provider[brief] ??= { keyId, listE4: 0, amountE4: 0 });
    p.listE4 += listE4;
    p.amountE4 += amountE4;
  }
  const briefs = [...new Set([...Object.keys(metered), ...Object.keys(provider)])].sort();
  const rows = briefs.map((brief) => {
    const meteredE4 = metered[brief] ?? 0;
    const p = provider[brief] ?? { keyId: [...keyToBrief].find(([, b]) => b === brief)?.[0] ?? null, listE4: 0, amountE4: 0 };
    return { brief, keyId: p.keyId, meteredE4, listE4: p.listE4, amountE4: p.amountE4, diffE4: p.listE4 - meteredE4 };
  });
  const sum = (f) => rows.reduce((a, r) => a + r[f], 0);
  const totals = { meteredE4: sum("meteredE4"), listE4: sum("listE4"), amountE4: sum("amountE4") };
  totals.diffE4 = totals.listE4 - totals.meteredE4;
  return { rows, otherKeys: Object.values(otherKeys), totals };
}

/** Do metered and provider totals differ once both are rounded to cents? */
export function differs(rows) {
  return rows.some((r) => Math.round(r.meteredE4 / 100) !== Math.round(r.listE4 / 100));
}

export function formatTable(result) {
  const lines = ["brief         api key id                metered    provider (list)  provider (amount)  difference"];
  for (const r of result.rows) {
    lines.push(`${r.brief.padEnd(13)} ${String(r.keyId ?? "(no key)").padEnd(25)} ${usd(r.meteredE4).padStart(9)}  ${usd(r.listE4).padStart(15)}  ${usd(r.amountE4).padStart(17)}  ${usd(r.diffE4).padStart(10)}`);
  }
  const t = result.totals;
  lines.push(`${"total".padEnd(13)} ${"".padEnd(25)} ${usd(t.meteredE4).padStart(9)}  ${usd(t.listE4).padStart(15)}  ${usd(t.amountE4).padStart(17)}  ${usd(t.diffE4).padStart(10)}`);
  for (const o of result.otherKeys) lines.push(`not a commons brief key: ${o.keyId} list ${usd(o.listE4)}, amount ${usd(o.amountE4)}`);
  return lines.join("\n");
}

/** The cost_reconciled record (partial). */
export function costReconciledRecord({ cycleId, window, result, actor }) {
  const t = result.totals;
  const record = {
    brief: null,
    event: "cost_reconciled",
    actor: { kind: "person", handle: actor, role: "steward" },
    invoice_ref: `Anthropic Usage and Cost Analytics, GET /v1/organizations/analytics/cost grouped by api_key_id, ${window.startingAt} to ${window.endingAt}, keys commons-<brief-id>: list_amount total ${usd(t.listE4)}, amount total ${usd(t.amountE4)}; metered run_finished total for cycle ${cycleId} ${usd(t.meteredE4)}`,
  };
  if (differs(result.rows)) {
    const parts = result.rows.filter((r) => Math.round(r.meteredE4 / 100) !== Math.round(r.listE4 / 100)).map((r) => `${r.brief} metered ${usd(r.meteredE4)}, provider ${usd(r.listE4)}`);
    record.reason = `Metered and provider list costs differ: ${parts.join("; ")}. Provider data can arrive up to 24 hours late and closed months can be revised.`;
  }
  return record;
}

/** Reads keys and cost rows through an admin client (client.beta.organization.*). */
export function createCostReader(client) {
  const org = client.beta.organization;
  return {
    async listKeys() {
      const keys = [];
      for await (const k of org.apiKeys.list({ limit: 100 })) keys.push({ id: k.id, name: k.name, status: k.status });
      return keys;
    },
    async listCosts({ starting_at, ending_at }) {
      const items = [];
      for await (const item of org.analytics.cost.list({ starting_at, ending_at, group_by: ["api_key_id"], limit: 1000 })) items.push(item);
      return items;
    },
  };
}

/**
 * Runs the reconciliation for `cycleId` against the ledger `entries`.
 * deps: { reader (createCostReader), now }. Returns { window, result, record|null }.
 */
export async function reconcileCycle({ cycleId, entries, actor = null, record = false }, { reader, now = new Date() }) {
  const state = replay(entries);
  const cycle = state.cycles.find((c) => c.id === cycleId);
  if (!cycle) throw new Error(`no cycle_opened for cycle ${cycleId} in the ledger`);
  const window = cycleWindow(cycle, { now });
  const keys = await reader.listKeys();
  const costItems = [];
  for (const span of window.spans) costItems.push(...(await reader.listCosts(span)));
  const result = reconcileRows({ keys, costItems, metered: meteredByBrief(state, cycleId) });
  let rec = null;
  if (record) {
    if (!actor || !/^@[A-Za-z0-9-]+$/.test(actor)) throw new Error("--record needs --actor @handle (the steward recording the reconciliation)");
    rec = costReconciledRecord({ cycleId, window, result, actor });
  }
  return { window, result, record: rec, open: !cycle.closed };
}
