# Cycle report: copy

Route: `/ledger/cycles/<cycle>` (for example `/ledger/cycles/2026-12`). One page per cycle file in `ledger/` whose cycle has a `cycle_closed` record (ledger spec, section 7). Values in angle brackets are computed from the cycle's records; everything else is fixed copy. See `desktop.png` and `phone.png`.

1. Breadcrumb: `Ledger / Cycle <cycle>` (Ledger links to `/ledger`).
2. H1: `Cycle <cycle> report`.
3. Cycle summary component, closed variant (the same one the Ledger page shows for a cycle).
4. Definition block, caption "Cycle facts", rows:
   - Phase: `<phase>`; under it, in Phase 0 only: "In Phase 0 the steward selects every brief and one committed reviewer approves each result."
   - Briefs: `<n> selected, <n> merged, <n> returned, <n> abandoned, <n> carried`
   - Pool set by the steward: `<pool_gross_usd> USD`
   - Reservations carried in: `<carried_in_usd> USD`
   - Pool after carried reservations: `<amount_usd of cycle_opened> USD`
   - Reservations carried out: `<sum> USD, <n> brief(s) (<ids>)` (the next cycle's `reservation_carried` records whose `from_cycle` is this cycle; "0.00 USD" when none)
   - Maintenance share: "Off in Phase 0" in Phase 0, otherwise `<amount> USD` from `maintenance_allocated`
   - Total metered cost: `<sum of run_finished cost_usd> USD`
   - Reconciliation: Chip "Reconciled to provider usage" with a link to the `cost_reconciled` record, or Chip "Not reconciled" and the line "Not yet matched to the provider's invoice."
5. Section 1 "Briefs": caption "Table 1 Briefs"; columns Brief (links to `/ledger/briefs/<id>`), Title, State at close (the brief's state at `cycle_closed`, plus ", carried to <next cycle>" when it carried), Reviewer (Person badge, latest committed), Metered cost (USD), Pull request. A brief abandoned or rejected in the cycle shows the record's `reason` under its title. Under the table: "Carried: the brief was still open when the cycle closed. Its unspent budget is the first claim on the next cycle's pool. A brief carries at most twice."
6. Section 2 "Reviewers": caption "Table 2 Reviewers"; columns Reviewer, Capacity declared, Briefs committed, Reviews recorded, Released or replaced, Review hours ("Not recorded" when no review carries `review_hours`).
7. Section 3 "Value recorded for earlier merged briefs": caption "Table 3 Value records"; columns Brief, Measure, Value, Source; empty: "None this cycle. Value records are off until a policy record switches them on." while that feature is off, otherwise "None this cycle."
8. Section 4 "Releases published": caption "Table 4 Releases"; columns Release, Brief, Published (UTC), Released by, Provenance; empty: "None this cycle."
9. Callout "Source of figures": "Every figure on this page is read from this cycle's ledger file. Nothing is entered by hand."
