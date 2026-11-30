# Briefs index: copy

Route: `/ledger/briefs`. Values in angle brackets come from the brief files and the ledger; everything else is fixed copy. See `desktop.png`, `phone.png`, `desktop-empty.png` and `phone-empty.png`.

1. Breadcrumb: `Ledger / Briefs` (Ledger links to `/ledger`).
2. H1: "Briefs".
3. Intro: "Every brief proposed to the commons, newest first. State is read from the ledger." and "A brief is one unit of work, small enough to finish in one pull request. A reviewer commits to it before any agent runs."
4. Filter buttons: All, Open, Merged, Rejected or abandoned. They are buttons with `aria-pressed`; the pressed one is underlined (not colour alone); 44px targets on phone. "Open" means any state that is not merged, rejected or abandoned. Without JavaScript every brief shows and the buttons are hidden.
5. Table caption "Table 1 All briefs"; columns Brief (links to `/ledger/briefs/<id>`), Title, Kind, Proposer (Person badge), Reviewer (Person badge; "<handle>, not yet committed" before `reviewer_committed`), State (neutral Chip; note "carried to <cycle>" when carried), Budget cap (USD), Metered cost (USD) ("—" before selection, "0.00" once selected with no run), Pull request ("—" when none). Rows are grouped by the cycle in the brief id, newest cycle first, with a group row "Cycle <cycle>, open" or "Cycle <cycle>, closed" (a cycle with no `cycle_opened` yet shows "Cycle <cycle>, not opened").
6. Callout "How to read this" (same text as the brief page) and the "Carried:" note (same text as the cycle report).
7. Empty states (see the Empty frames): with no brief files, the table and filters are replaced by "No brief has been proposed yet." and the link "See how to propose one" to `/specification/brief#section-3`; when a filter matches nothing, "No briefs match this filter."
