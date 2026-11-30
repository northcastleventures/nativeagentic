# Ledger

The public record of every brief, decision, run, review and cost in the commons. The rules are in the ledger spec ([`specs/native-agentic-ledger.md`](../specs/native-agentic-ledger.md)); this page covers the file format and how to add a record. Where a brief file and the ledger disagree about state, the ledger wins.

The ledger is empty until the first cycle opens.

## Format

- **One file per cycle**, `ledger/YYYY-MM.jsonl`: UTF-8, LF line endings, one JSON object per line, and the file ends with a newline. Blank lines are an error.
- **Which file a record goes in.** A cycle's records go in the file named by its `cycle_opened`, until `cycle_closed`; records after `cycle_closed` stay in that file. The next `cycle_opened` starts a new file named by the month of its own `at`, and every file after the first starts with `cycle_opened`. The one exception is the very first file: records made before any cycle has opened (a `proposed`, say) start it, and it is named by the month of the first record's `at`. A `cycle_opened` in that same month then goes in that file.
- **Record id:** `<YYYY-MM>-<NNNN>`, the cycle and a four-digit sequence within the file starting at `0001` (for the first cycle, `2026-12-0001`). Ids are unique across all files.
- **`at`:** UTC, ISO 8601 to the second, with `Z` (`2026-12-01T15:02:00Z`). It never goes backwards.
- **Key order** when a line is written: `id`, `at`, `prev_hash`, `brief`, `event`, `actor`, then the other fields. No spaces.
- **`brief`** is the brief id, or `null` for cycle-level records.
- **`actor`:** `kind` is `person` or `agent`; `handle` is a person's `@handle` or the runner's name, `commons-runner`; `role` is one of `proposer`, `reviewer`, `maintainer`, `member`, `steward`, `runner`, `releaser`. Agent records also carry `on_behalf_of`, the handle of the person whose selection started the run.
- **Money** is in US dollars as numbers: at most two decimals for amounts (`amount_usd`, `max_usd`), up to four for `cost_usd`. The checks compare money in whole cents, or ten-thousandths of a dollar for costs.

## The hash chain

Each line's hash is the SHA-256 (lowercase hex) of the line's UTF-8 bytes, without the trailing newline. Each record's `prev_hash` is the hash of the line before it:

- within a file, the previous line;
- for the first line of a file, the last line of the previous cycle file (files in name order);
- for the very first line of the ledger, 64 zeros.

Hashes are always of the bytes on disk; existing lines are never rewritten.

## Append-only

A record is never edited or removed. A mistake is fixed with a new record, `event: "correction"`, whose `corrects` names the earlier record's id and whose `reason` says what was wrong. `main` is protected: pull requests only, no force-push, no deletion.

## Adding a record

Use the CLI. It computes the id, the time and `prev_hash`, picks the file, and prints the line it wrote:

```sh
node runner/cli.mjs ledger add --event <event> --brief <id|null> --actor @<handle> --kind person --role <role> [--field key=value ...]
```

Extra fields go in `--field`, one per field (for example `--field reason="Phase 0: steward selection."`). Commit the changed file in a pull request; a brief's first record (`proposed`) goes in the same pull request as its file.

If `main` moved while your pull request was open and another record landed first, your lines' ids and `prev_hash` no longer fit. Run:

```sh
node runner/cli.mjs ledger rebase
```

It recomputes the ids and `prev_hash` of the lines your branch added, and leaves every line already on `origin/main` as it is. Because `at` never goes backwards, a line of yours older than the newest record on `origin/main` gets that record's `at`, and keeps its own time in `occurred_at`.

## Checks

`node scripts/check-ledger.mjs --help` lists every rule the pull-request check applies, by name; a failure prints `check-ledger: <file>:<line> [<rule>] <message>`.

Two rules shape how records land:

- A `cycle_opened` that has `carried_in_usd` must be in the same pull request as the `reservation_carried` (or first `reservation_added`) records it counts; until they land together the `cycle-pool` rule fails.
- `release_published` carries its provenance link as `release.provenance`.

| Check | When | Fails when |
| --- | --- | --- |
| `node scripts/check-ledger.mjs [--dir ledger] [--base <git-ref>]` | every pull request | a line is malformed or out of place, a `prev_hash` or id does not fit, `at` goes backwards, any rule in ledger spec section 6 is broken, or an event Phase 0 refuses appears (section 3). With `--base`, also when a line already in the base ref is changed, removed or reordered |
| `node scripts/daily-check.mjs [--now <time>] [--open-issues]` | daily, 13:00 UTC | a pull request has gone seven days without a review or release of its reviewer, a replacement's approval is two days old with no `resumed` or `abandoned`, a brief has spent 14 days in `awaiting_reviewer`, or a month passes with no cycle or a pool of zero (ledger spec, section 6, "Daily scheduled check"). With `--open-issues` it opens an issue labelled `steward` for each finding, with a stable `[key]` in its title, or comments on the open issue with that key |

The steward answers each daily issue with a ledger record (`reviewer_released`, `abandoned` or `succession_invoked`) and a reason.

## What Phase 0 records

While the latest `cycle_opened` has `phase: 0`, the ledger takes every event except `votes_tallied`, `credits_voided` and `maintenance_allocated` (they wait for `phase_changed`), and `value_recorded` and the money events (they wait for a `policy_amended` record that allows them). Own-compute runs and funders are off until a `policy_amended` record allows them.
