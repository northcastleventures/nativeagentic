# Native agentic ledger: specification (draft v0.4)

Status: draft, 2026-11-30. Not published. Companion to [`native-agentic-brief.md`](native-agentic-brief.md), which defines the roles, states and events used here.

The ledger is the public record of every brief, decision, run, review and cost in the commons. It lives in the same repository as the briefs (brief spec, section 3). It is authoritative: where a brief's file and the ledger disagree about state, the ledger wins. It applies the native agentic test to the commons itself: for every step, the record shows who acted, and whether that was a person or an agent.

## 1. Format

- One JSON Lines file per cycle (`ledger/2027-01.jsonl`) in a public repository, one record per line, rendered as a page per cycle and a page per brief.
- **Append-only.** A record is never edited or removed. A correction is a new record with `event: "correction"` and `corrects` set to the earlier record's `id`.
- **Chained.** Each record carries `prev_hash`, the SHA-256 of the previous line, so anyone can verify that no line changed. The ledger's branch is protected: pull requests only, no force-push, no deletion.
- Times are UTC, ISO 8601.

## 2. Record

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | always | Unique record id |
| `at` | always | When it happened |
| `prev_hash` | always | SHA-256 of the previous line; the first line of a cycle file hashes the last line of the previous file |
| `brief` | always | Brief id, or `null` for cycle-level records |
| `event` | always | One of the events in section 3 |
| `actor.kind` | always | `person` or `agent` |
| `actor.handle` | always | The person's handle, or the runner's name |
| `actor.role` | always | `proposer`, `reviewer`, `maintainer`, `member`, `steward`, `runner` or `releaser`, as defined in the brief spec |
| `actor.on_behalf_of` | agent records | The handle of the person whose selection started the run |
| `prompt_sha256` | `prompt_approved`, `run_started` | SHA-256 of the Prompt section |
| `max_usd`, `max_runs` | `prompt_approved` | Snapshot of the brief's budget at approval; the runner and the checks read the budget from here, not from the file |
| `model` | `run_started` | Provider and model name as the provider labels it |
| `own_compute` | `selected`, `run_started`, `run_finished` | `true` when a member chose to run the brief on their own account (at `selected`) or did (on runs) |
| `cost_usd` | `run_finished` | The runner's metered cost, or for an own-compute run the provider's usage export filtered by the brief's key and the run's times |
| `invoice_ref` | `cost_reconciled` | The provider invoice or usage-export line that matches the metered costs |
| `verdict` | `review` | `approve` or `return` |
| `pr` | `pr_opened` onward | Pull request URL |
| `amount_usd` | `cycle_opened` (the net pool: gross less carried claims), `maintenance_allocated`, `selected`, `reservation_added`, `reservation_carried`, `merged`, `abandoned`, `reimbursement_claimed`, `reimbursement_paid`, `payout`, `refund`, `payment` | Pool size, maintenance share, reservation, reservation released, or the amount of money moved |
| `payee` | `reimbursement_paid`, `payout`, `refund` | Handle of the person or funder paid |
| `pool_gross_usd`, `carried_in_usd` | `cycle_opened` | The pool the steward set, and the total of first claims deducted from it (`reservation_carried`, and `reservation_added` with `first_claim: true`) |
| `first_claim` | `reservation_added` | `true` when the reservation is a first claim made right after `cycle_opened` (brief spec, section 7) |
| `reviewer`, `capacity` | `capacity_declared` | A reviewer and the number of briefs, at most three, they will review this cycle |
| `replaces` | `reviewer_committed` | Handle of the reviewer this one replaces, after `reviewer_released` |
| `prior_state` | `reviewer_released` | The brief's state when its reviewer withdrew or lapsed |
| `state` | `resumed` | The state the brief resumes at after a replacement's `prompt_approved`: the last state it reached, before or during the wait |
| `from_cycle`, `carries` | `reservation_carried` | The cycle the reservation came from, and how many times the brief has carried forward |
| `phase` | `cycle_opened` | `0` or `1`; the checks in section 6 read it |
| `votes`, `credits` | `votes_tallied` | Total votes and total credits spent on the brief |
| `review_hours` | `review`, optional | Hours, if the reviewer chooses to record them |
| `usage_export_ref` | `reimbursement_claimed` | The provider's usage-export line for an own-compute run |
| `value_kind`, `value`, `value_source` | `value_recorded` | What was measured (downloads, dependents, citations, use note), its value, and its source or UNSUPPORTED |
| `release` | `release_published` | Tag, artifact digests and provenance link |
| `mandate_ref` | `payment` | The signed spending mandate a charge was made under |
| `allows`, `revokes` | `policy_amended` | Features switched on, or off, by this record: any of `own_compute`, `funders`, `reimbursement`, `payouts`, `refunds`, `value_records`, `agent_spending`. A feature is on once any record allows it and stays on until a later record revokes it |
| `repo`, `consent_ref`, `signer` | `repo_opted_in`, `repo_opted_out` | The outside repository, the link to its written consent or revocation, and who gave it |
| `last_funded_cycle` | `funding_notice` | The last cycle the steward will fund |
| `succession_plan_ref`, `owners` | `phase_changed` | Link to the written succession plan, and the handles of the two or more owners of the organization account |
| `reason` | decisions | Plain-sentence reason for a selection, rejection, return, abandonment, release or lapse, carry beyond the second, takeover reservation, voided credits, phase change or correction |
| `corrects` | `correction` | Id of the record being corrected |

A person's handle may be a pseudonym.

## 3. Events

Brief events follow the lifecycle table in the brief spec: `proposed`, `reviewer_committed`, `prompt_approved`, `prompt_reopened`, `rejected`, `selected`, `run_started`, `run_finished`, `pr_opened`, `review`, `returned`, `merged`, `abandoned`, `reviewer_released`, `resumed`, `reservation_added`, `reservation_carried`.

Cycle events: `cycle_opened`, `capacity_declared`, `maintenance_allocated`, `votes_tallied`, `credits_voided`, `cost_reconciled`, `phase_changed`, `funding_notice`, `succession_invoked`, `policy_amended`, `repo_opted_in`, `repo_opted_out`, `cycle_closed`.

After merge: `value_recorded`, `release_published`.

Money events: `reimbursement_claimed`, `reimbursement_paid`, `payout`, `refund`, `payment`.

Any time: `correction`.

**What Phase 0 refuses.** While the latest `cycle_opened` has `phase: 0`, every event is allowed except `votes_tallied`, `credits_voided` and `maintenance_allocated` (they wait for `phase_changed`), and `value_recorded` and the money events (they wait for a `policy_amended` record that allows them; section 2 explains how `allows` and `revokes` add up). `phase_changed` and `policy_amended` themselves are always allowed; they are how features switch on.

## 4. Votes

In Phase 1 the ledger publishes per-brief totals only (`votes_tallied`), and each cycle the number of reviews whose credits were capped or halved by the pair and ring caps (brief spec, section 6), without naming members. Per-member credits received and spent, and individual ballots, stay private until counsel advises: with few voters, per-member figures can reveal how someone voted.

## 5. Example (synthetic data)

These records are illustrative. No person, cost, hash or pull request in them is real.

```json
{"id":"r-0001","at":"2027-01-04T15:02:00Z","prev_hash":"[HASH]","brief":"2027-01-004","event":"selected","actor":{"kind":"person","handle":"@steward","role":"steward"},"amount_usd":40,"reason":"Phase 0: steward selection; @example committed to review."}
{"id":"r-0002","at":"2027-01-05T09:10:00Z","prev_hash":"[HASH]","brief":"2027-01-004","event":"run_started","actor":{"kind":"agent","handle":"runner-1","role":"runner","on_behalf_of":"@steward"},"prompt_sha256":"[HASH]","model":"[MODEL]"}
{"id":"r-0003","at":"2027-01-05T09:38:00Z","prev_hash":"[HASH]","brief":"2027-01-004","event":"run_finished","actor":{"kind":"agent","handle":"runner-1","role":"runner","on_behalf_of":"@steward"},"cost_usd":"[METERED COST]"}
{"id":"r-0004","at":"2027-01-05T09:41:00Z","prev_hash":"[HASH]","brief":"2027-01-004","event":"pr_opened","actor":{"kind":"agent","handle":"runner-1","role":"runner","on_behalf_of":"@steward"},"pr":"https://example.org/pull/1"}
{"id":"r-0005","at":"2027-01-06T14:20:00Z","prev_hash":"[HASH]","brief":"2027-01-004","event":"review","actor":{"kind":"person","handle":"@example","role":"reviewer"},"verdict":"approve","reason":"Tests pass; README example runs."}
```

## 6. Checks

The repository that holds the ledger runs a check on every pull request that fails when:

- an existing line is modified or removed, or a `prev_hash` does not match;
- a `run_finished` record has no `cost_usd`, or a brief's recorded costs exceed the `max_usd` snapshot at its `prompt_approved`;
- an agent record has no `on_behalf_of`;
- a `review`, `merged`, `rejected` or `selected` record has `actor.kind: agent`;
- a `merged` record lacks the approving reviews its phase requires: in Phase 0, one `review` with `verdict: approve` by the latest committed reviewer; in Phase 1, two reviews with `verdict: approve` from distinct persons other than the proposer, one of them the latest committed reviewer and at least one a maintainer. Reviews by a reviewer released from the brief before the merge do not count;
- a `reviewer_committed` names the brief's proposer, or in Phase 0 a person who is neither in `MAINTAINERS` nor a maintainer of record of the opted-in target repository;
- a `run_started` record's `prompt_sha256` differs from the brief's `prompt_approved` record;
- a `run_started` or `pr_opened` record appears after a brief's latest `reviewer_released` (after selection) and before its `resumed`;
- a replacement's `prompt_approved` has a different `prompt_sha256` from the brief's first approval, or a `resumed` record's `state` is not the last state the brief reached before or during the wait;
- a `reviewer_committed` with `replaces` names a reviewer already released from that brief;
- a runner `run_started` on an own-compute brief has no `reservation_added` covering its remaining budget;
- a `selected` record's `amount_usd` differs from the brief's `max_usd` snapshot, unless the record has `own_compute: true` and reimbursement is not allowed, in which case it must be `0`;
- a record carries `own_compute: true`, or a brief file names a funder, while that feature is not on (allowed and not since revoked);
- an event the Phase 0 rule in section 3 refuses appears while the latest `cycle_opened` has `phase: 0`;
- a `cycle_opened` with `phase: 1` has no earlier `phase_changed` record that passes the check below, or a later `cycle_opened` returns to `phase: 0` without a `policy_amended` reason;
- a `cycle_opened` record's `amount_usd` is not `pool_gross_usd` less `carried_in_usd`, `carried_in_usd` is not the sum of the first claims that follow it (`reservation_carried`, and `reservation_added` with `first_claim: true`), or `pool_gross_usd` is less than `carried_in_usd`;
- the total `max_usd` of own-compute briefs selected in a cycle exceeds, at any of those selections, the cycle's net pool less its reservations so far and its maintenance share;
- a brief open at `cycle_closed` (from `selected` to `returned`, or `awaiting_reviewer`) has neither `reservation_carried` nor `abandoned` before the next cycle's first `selected`; a carried amount is not the sum of the brief's reservations less the cost of its runs on the steward's accounts (never below zero); `carries` does not go up by one; or a brief carries a third time without a `reason`, or a fourth time at all;
- a reviewer's open briefs in a cycle (carried, selected and replacements) exceed the `capacity` in their `capacity_declared` record;
- a `release_published` record has `actor.kind: agent` or no provenance link;
- a `reimbursement_claimed` record has no `usage_export_ref`, or claims more than the brief's remaining budget;
- a money event appears while its feature is not on (none is today);
- a `payout` or `reimbursement_paid` names a payee who is the steward, a related party of the steward, or an agent;
- a `value_recorded` record has no `value_source`;
- a `selected` record targets an outside repository with no `repo_opted_in` record, or whose latest record is `repo_opted_out`;
- a `phase_changed` record has no `succession_plan_ref`, fewer than two `owners`, or fewer than 20 distinct person handles, not counting the steward, that appear in the six cycles before it as the proposer of a merged brief or as the actor of an approving `review` on one.

**Daily scheduled check.** Limits that depend on time cannot be caught by a pull-request check, because nothing may change on the day they run out. A scheduled job runs daily against the ledger and opens an issue for the steward when:

- a brief's latest `pr_opened` is more than seven days old with no later `review` and no later `reviewer_released`;
- a replacement's `prompt_approved` is more than two days old with no `resumed` or `abandoned`;
- a brief has spent more than 14 days in total in `awaiting_reviewer` with no replacement's `prompt_approved`;
- a month passes with no `cycle_opened`, or with a pool of zero, when no `funding_notice` recorded at least three cycles earlier names an earlier last funded cycle, and no `succession_invoked` exists.

The steward answers each issue with a ledger record (`reviewer_released`, `abandoned` or `succession_invoked`) and a reason.

## 7. Cycle report

At `cycle_closed`, a summary page lists: pool size, reservations carried in and out, reviewers released and replaced, value recorded for earlier merged briefs, releases published, maintenance share and what it used, briefs selected, merged, returned and abandoned, total metered cost and whether it reconciles to the provider's invoice (`cost_reconciled`), and review hours where reviewers recorded them.

## 8. Open questions for counsel

- Handles stay in an append-only public record forever. How that sits with requests to erase personal data, and whether pseudonymous handles are enough.
- Whether per-member credit figures may ever be published.
