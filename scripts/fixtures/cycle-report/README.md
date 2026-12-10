Test fixture for `scripts/test-cycle-report.mjs` and `test/cycle-report.test.mjs`. Synthetic records: no person, agent, repository, cost, hash or pull request in them is real, and none of them is a brief or a record of the commons. Every handle starts with `sample-` and every record carries a reason that starts "Sample data". The site never builds from this folder except in those tests.

- `ledger/2027-01.jsonl`: one closed cycle (Phase 0). Three briefs are selected: `2027-01-001` runs, is approved and merged; `2027-01-002` runs and is abandoned with a reason; `2027-01-003` runs, is returned and is still open at `cycle_closed`. One reviewer declares capacity and records two reviews, one with `review_hours`. A `cost_reconciled` record follows the close.
- `ledger/2027-02.jsonl`: the start of the next cycle, still open: its `cycle_opened` and the `reservation_carried` for `2027-01-003`.
- `briefs/2027-01-001.md`, `briefs/2027-01-003.md`: brief files for two of the three briefs, so the report links those ids and shows `2027-01-002` as text.

The cycle files are written by `make-ledger.mjs` with `appendRecords` from `lib/ledger.mjs`, so ids and the hash chain are the ones the runner would write. To change them, edit `make-ledger.mjs` and run `node scripts/fixtures/cycle-report/make-ledger.mjs`. The figures the tests expect are worked out by hand in `test/cycle-report.test.mjs`.
