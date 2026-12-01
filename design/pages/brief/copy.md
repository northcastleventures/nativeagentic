# Brief page: copy

Route: `/ledger/briefs/<brief-id>`. One page per brief file in `briefs/`. Values in angle brackets come from the brief file or the ledger; everything else is fixed copy. See `desktop.png` and `phone.png`.

1. Breadcrumb: `Ledger / Briefs / <id>` (Ledger links to `/ledger`, Briefs to `/ledger/briefs`).
2. H1: `<title>`.
3. Definition block, caption "Brief facts", rows:
   - Brief id: `<id>`
   - Repository: `<repo>`
   - Kind: `<kind>`
   - Proposer: Person badge, `<proposer>`
   - Reviewer: Person badge, the latest committed reviewer from the ledger; when none has committed, `<reviewer from the file>, not yet committed`
   - Budget: `Up to <max_usd> USD across up to <max_runs> runs` (from the ledger's `prompt_approved` snapshot once approved, otherwise the file, followed by "(proposed)")
   - Licence: `<licence>`
   - State: neutral Chip with the state name; when the brief carried, a note `carried to <cycle>`
4. Callout "How to read this": "State names are the ledger's own. proposed: submitted. reviewer_committed: a reviewer has agreed to review the result. eligible: the reviewer approved the prompt. selected: the steward set aside its budget. running, run_finished: an agent run. pr_opened: a pull request is waiting for review. returned: the reviewer sent it back. awaiting_reviewer: its reviewer withdrew. merged, rejected, abandoned: finished."
5. Callout "Ledger state": "State comes from the ledger, not from the brief file. The budget is the cap recorded when the reviewer approved the prompt."
6. Section 1 "Done when": `<done_when>`.
7. Section 2 "Scope": the brief's Scope section, rendered as Markdown.
8. Section 3 "Prompt": Code block (label "TEXT prompt", Copy button) with the Prompt section verbatim; below it "SHA-256 of this prompt, recorded when the reviewer approved it" and the hash from the latest `prompt_approved` record. Before approval: "Not yet approved." and no hash.
9. Section 4 "Runs and cost": table caption "Table 1 Runs and cost"; columns Run, Started (UTC), Finished (UTC), Model, Metered cost (USD), Pull request; one row per run (pair each `run_started` with its `run_finished`; the pull request is the `pr_opened` that follows); last row "Budget used (USD)" with `<spent> of <max_usd>`; under the table "Runs used: <n> of <max_runs>". With no runs: "No runs yet."
10. Section 5 "Record": table caption "Table 2 Ledger events, brief <id>"; the brief's ledger records in order, using the Ledger row component exactly as the Ledger page renders them (Seq, Time (UTC), Actor, On whose authority, Action, Subject, Cost (USD), Hash, Prior), each linking to its row on `/ledger`. A record's extra fields (reason, verdict, max_usd and max_runs, amount_usd, from_cycle and carries) show in a "Data" line under its row, as in the design.
