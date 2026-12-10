Test fixture for `scripts/test-brief.mjs`. Synthetic records: no person, agent, repository, cost, hash or pull request in them is real, and none of them is a brief or a record of the commons. Every handle starts with `sample-` and every record carries a reason that starts "Sample data". The site never builds from this folder except in that test.

- `briefs/2027-01-001.md`: a brief with ledger records (proposed through a run, a pull request, a review and a carried reservation).
- `briefs/2027-01-002.md`: a brief with no ledger records.
- `ledger/2027-01.jsonl`, `ledger/2027-02.jsonl`: the cycle files, written by `make-ledger.mjs` with `appendRecords` from `lib/ledger.mjs`, so ids and the hash chain are the ones the runner would write. To change them, edit `make-ledger.mjs` and run `node scripts/fixtures/brief/make-ledger.mjs`.
