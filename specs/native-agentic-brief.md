# Native agentic briefs: specification (draft v0.4)

Status: draft, 2026-11-30. Not published. Companion: [`native-agentic-ledger.md`](native-agentic-ledger.md).

Where it publishes is not decided. nativeagentic.com is the planned company's canonical URL (`ecosystem.config.ts`), so this spec does not go there until the manifest has an entry for the commons and counsel has approved the steward wording (see section 14). The licence proposed for this text is CC BY 4.0 ([#934](https://github.com/northcastleventures/ncv-ecosystem/issues/934)).

"Native agentic" is a public phrase (Parham, 2026-11-28). This document describes how a community, called **the commons** here as a working name, decides which open-source work gets done, by agents and by people, and how that work is reviewed and recorded.

**The steward** is the party that funds the commons in Phase 0, holds the run accounts and selects briefs. The steward of record is unresolved. It is not Native Agentic, which is a planned company, not yet formed.

**Start with section 2a.** Most of this document describes the commons once it has members. Section 2a lists the part that applies today, in Phase 0, and what stays switched off until then.

Changes in v0.4: the Phase 0 profile (section 2a), a check that keeps state and edits out of approved brief files (section 3), a reviewer who drops out (section 4), briefs that cross a cycle boundary (section 5), pair and ring caps on review credits (section 6), and own-compute runs and the pool (section 7).

## 1. Why this exists

Running an agent is cheap. Reviewing what it produced is not. A commons that votes only on compute fills up with pull requests nobody merges. So the thing this process allocates is **review**: a brief is selected only when a reviewer has committed to review its result, and compute follows that selection.

**The native agentic test** applied throughout: a person and an agent can do the same work under the same rules, and the record shows which one acted. The working definition is drafted in [#928](https://github.com/northcastleventures/ncv-ecosystem/issues/928).

## 2. Roles

| Role | Who | What they may do |
| --- | --- | --- |
| Proposer | Anyone | Write and submit a brief |
| Reviewer | A person with merge rights on the brief's target repository; in Phase 0, also listed in `MAINTAINERS` or a maintainer of record of the opted-in target repository | Approve a brief's prompt, commit to review its result, approve or return the pull request |
| Maintainer | A reviewer listed in the commons' `MAINTAINERS` file | Assign the maintenance share, merge |
| Steward | See above | Fund the pool, hold run accounts, select briefs in Phase 0, declare a phase change, keep the succession plan; record lapses, abandonments, carries and takeover reservations, each with a reason |
| Member | A person with a recorded proposal, review or own-compute run | Vote in Phase 1; run a selected brief on their own account (section 7) |
| Runner | Software operated by the steward | Run a selected brief and open every pull request, including own-compute ones |
| Releaser | A maintainer of a repository the commons controls | Publish a release (section 11); always a person |

Reviews, approvals and merges are made by persons. An agent never reviews, approves, merges, releases, publishes or sends.

## 2a. Phase 0 profile

While the steward picks every brief and few people take part, most of this specification is machinery for a commons that does not exist yet. Phase 0 runs on four things:

1. **The brief file** (section 3), with its file checks.
2. **One reviewer.** The committed reviewer must be listed in `MAINTAINERS` or be a maintainer of record of the opted-in target repository, and may not be the proposer. Their approving review is the one a Phase 0 merge needs. The two-review rule starts with Phase 1. Phase 0 has no second check on the steward's own choices beyond the reason it records for each selection; that is the cost of starting small, and it ends at the phase change.
3. **The monthly cycle** (section 5): a pool the steward sets, each selected brief's budget set aside from it, at most three briefs per reviewer, and unfinished briefs carried forward at most twice.
4. **The ledger** (the companion spec), which records every step of every brief and the opening and closing of each cycle. In Phase 0 it records no votes, credits, maintenance shares, value or payments.

These rules protect people outside the commons and apply from the first brief: runs in a sandbox with no secrets, agents never merge, outside repositories only after a written opt-in (section 10), releases by a person (section 11), prompt pinning (section 4) and the reviewer drop-out rule (section 4).

Off until the commons grows (switched on by `phase_changed`, which also requires the succession conditions in section 13): voting, voting credits and the maintenance share.

Off in every phase until their conditions are met, each switched on by a `policy_amended` record that names it (and switched off again by one that revokes it):

- **Own-compute runs:** counsel's view on members running briefs with their own model-provider keys under the provider's terms.
- **Funders, reimbursements, payouts and refunds:** a fiscal host, with counsel and the CPA (section 8).
- **Agent spending:** the five conditions in section 7.
- **Value records:** at least one merged brief; the steward records the reason.

## 3. The brief

A brief is one unit of work, small enough to finish in one pull request. It is a Markdown file with front matter:

```yaml
id: 2027-01-004            # cycle year-month, then sequence
title: Extract the controlled-wording check as a standalone package
repo: example-org/lexicon-check
kind: maintenance          # maintenance | feature | docs | research
proposer: "@handle"
reviewer: "@maintainer"    # required to be eligible; may not be the proposer
funder: null               # must stay null until a fiscal host exists (section 8)
budget:
  max_usd: 40              # hard cap across all runs, enforced by the runner's meter
  max_runs: 3
licence: Apache-2.0        # must equal the target repository's licence
done_when: >
  The package installs from the registry, its tests pass in CI, and the README
  shows one worked example.
```

The body holds two sections: **Scope** (what is in and what is out, in plain sentences) and **Prompt** (the exact text the agent receives).

`kind: maintenance` covers dependencies, security fixes and corrections to existing documentation. `kind: docs` is new documentation.

The ledger, not the front matter, records a brief's state. Front matter carries no status.

**One repository.** Briefs and the ledger live in the same repository, so a change to a brief and the ledger record that goes with it can land in one pull request.

**Brief file checks.** That repository runs a check on every pull request that fails when a brief file:

- has a front-matter key outside the list above (`id`, `title`, `repo`, `kind`, `proposer`, `reviewer`, `funder`, `budget`, `licence`, `done_when`), or `budget` holds anything but `max_usd` and `max_runs` (both positive numbers); in particular any `status`, `state`, `phase` or `selected` key at any level;
- is missing a required key, or `kind` is not one of the four values;
- names the same handle as `proposer` and `reviewer`;
- has a non-null `funder` while no `policy_amended` record allows funders;
- has a level-2 heading other than `## Scope` and `## Prompt`, or lacks either;
- changes anything (front matter, Scope or Prompt) while the brief is `eligible`, in any state from `selected` to `returned`, or `awaiting_reviewer`, unless the same pull request adds a `prompt_reopened` record (allowed only while `eligible`; it returns the brief to `reviewer_committed`). After `selected`, a brief that needs a change is `abandoned` and proposed again under a new id;
- changes anything at all after `merged`, `rejected` or `abandoned`.

The runner and the ledger checks read a brief's budget from the ledger (the `amount_usd` on its reservation records and the `max_usd` snapshot taken at `prompt_approved`), never from the file.

A brief is rejected before eligibility if it:

- targets a repository that is not on the commons' opt-in list (section 10);
- has no reviewer, no `done_when`, or no budget cap;
- asks for anything a person must decide (a merge, a release, a payment, a message to someone outside the project);
- needs personal data, credentials, or private systems;
- asks the agent to state a figure without a source. Every figure in the output has a source or says UNSUPPORTED.

## 4. Lifecycle

| State | Entered by (ledger event) | Who | Next |
| --- | --- | --- | --- |
| `proposed` | `proposed`; or `reviewer_released` before selection | proposer; reviewer or steward | `reviewer_committed`, `rejected` |
| `reviewer_committed` | `reviewer_committed`; or `prompt_reopened` | reviewer | `eligible`, `proposed` (reviewer released), `rejected` |
| `eligible` | `prompt_approved` (records `prompt_sha256` and a `max_usd` snapshot) | reviewer | `selected`, `reviewer_committed` (`prompt_reopened`), `proposed` (reviewer released), or stays eligible for later cycles |
| `selected` | `selected` (reserves `max_usd` from the pool) | steward or vote tally | `running`, `awaiting_reviewer`, `abandoned` |
| `running` | `run_started` | runner, or the member for an own-compute run | `run_finished`, `awaiting_reviewer` |
| `run_finished` | `run_finished` (records cost) | runner, or the member for an own-compute run | `pr_opened`, `running` (next run, if runs and budget remain), `awaiting_reviewer`, `abandoned` |
| `pr_opened` | `pr_opened` | runner | `merged`, `returned`, `awaiting_reviewer`, `abandoned` |
| `returned` | `returned` | reviewer | `running` (if runs and budget remain), `awaiting_reviewer`, `abandoned` |
| `awaiting_reviewer` | `reviewer_released` after selection (records `prior_state`) | the reviewer, or the steward after a lapse | only `resumed` (to the state it records) or `abandoned`; a replacement's `reviewer_committed` and `prompt_approved` leave it here |
| `merged` | `merged` | maintainer | end; unspent reservation returns to the pool, or to its funder (section 8) |
| `rejected` | `rejected` | reviewer or steward | end; the proposer may submit a new brief |
| `abandoned` | `abandoned` | reviewer, steward, or runner (budget or runs spent) | end; unspent reservation returns to the pool |

Any state from `selected` to `returned`, and `awaiting_reviewer`, may also end in `abandoned`: at its third `cycle_closed` unless the steward records a reason for a final carry, at its fourth in any case (section 5), or when its outside repository opts out (section 10). A brief not yet selected whose repository opts out is `rejected`.

The runner refuses to start when the prompt's SHA-256 differs from the one recorded at `prompt_approved`.

### When a reviewer drops out

A reviewer may withdraw at any time. A reviewer **lapses** when they have not reviewed a pull request seven days after its latest `pr_opened`, or have not answered the steward for seven days at any other point after `prompt_approved`. Either way the reviewer or the steward records `reviewer_released`, with `prior_state` and a reason.

- **Before selection** (`reviewer_committed` or `eligible`): the brief goes back to `proposed`. There is no reservation to release.
- **After selection** (`selected` through `returned`): the brief moves to `awaiting_reviewer`. No run starts and no pull request is opened while it waits. A run already in progress finishes and its cost is recorded, but the brief stays in `awaiting_reviewer`; its `run_finished` record becomes the state it will resume at. The reservation is held.
- **A replacement** records `capacity_declared` (if they have none this cycle) and `reviewer_committed` with `replaces`, then `prompt_approved` with the same hash as the original approval. The brief stays in `awaiting_reviewer` through both. The replacement must meet the same conditions as any reviewer (not the proposer; in Phase 0, a maintainer), and may not be a reviewer already released from this brief. Reviews by a released reviewer no longer count toward a merge. Within two days the steward records `resumed`, naming the last state the brief reached before or during the wait; only then may a run start or a pull request open. An open pull request stays open and the replacement reviews it.
- **Who is accountable.** After selection, the accountable reviewer is the latest `reviewer_committed` in the ledger, not the `reviewer` key in the file, which is frozen.
- **Time limit:** a brief may spend at most **14 days in total** in `awaiting_reviewer`, counted across every release. When they run out without a replacement's `prompt_approved`, the steward records `abandoned` and the unspent reservation is released.

The seven-day and 14-day limits are checked by a scheduled job that runs daily and opens an issue for the steward, not by a pull-request check (ledger spec, section 6).

## 5. The cycle

Cycles run monthly.

1. **The cycle opens** with its pool in dollars (`cycle_opened`). Each reviewer records their capacity for the cycle (`capacity_declared`): the number of briefs they will review, at most three. They may record it at any point in the cycle and raise it later, up to three. Carried briefs count against their reviewer's capacity first; a replacement counts against the replacing reviewer. A reviewer whose carried briefs are not covered by a `capacity_declared` record before the cycle's first selection is released from them (`reviewer_released`, recorded by the steward).
2. **From Phase 1, maintenance comes off the top.** Maintainers assign a fixed share of the pool to `kind: maintenance` briefs. Proposed default: one third. Whatever that share does not use joins the voted pool in the same cycle. (Switched off in Phase 0, section 2a.)
3. **The rest goes by order of support** among eligible briefs: steward selection in Phase 0, vote tally in Phase 1. Briefs are selected in order until the pool or reviewer capacity runs out. Selection reserves each brief's `max_usd`, except own-compute briefs while reimbursement is off (section 7). Ties go to the brief proposed earlier.

### Briefs that cross a cycle boundary

A reservation belongs to the cycle that made it. At `cycle_closed`, every brief still open (any state from `selected` to `returned`, or `awaiting_reviewer`) either carries forward or is abandoned:

- **Carry:** its unspent reservation (every reservation it holds, less the cost of its runs on the steward's accounts, and never below zero; own-compute run costs are not deducted, since they were not paid from the pool) becomes a **first claim on the next cycle's pool**, recorded as `reservation_carried` right after the next `cycle_opened`. Carried claims are deducted before the maintenance share and before any new selection. The brief keeps its reviewer and counts against that reviewer's capacity in the new cycle.
- **Limit:** a brief may carry forward at most **twice**. At its third `cycle_closed` it is `abandoned`, unless the steward records a reason for one final carry. No brief carries a fourth time.
- **When carried claims exceed the new pool,** the steward either sets the pool at least as high as the carried total, or abandons carried briefs, oldest first, until they fit.
- Whatever part of a cycle's pool was never reserved does not roll over; the next pool is set when that cycle opens.

## 6. Who decides

**Phase 0, steward decides.** The steward selects briefs and records a reason for each.

**Phase change.** When at least 20 distinct persons, not counting the steward and agents, have a merged brief as proposer or an approving review on a merged brief within the last six cycles, the steward records `phase_changed` and voting begins the following cycle.

**Phase 1, quadratic voting.** Members spend voting credits on briefs; casting *n* votes on one brief costs *n*² credits, so broad support outweighs a few strong backers. Credits are earned, not issued per account. Proposed rule, open for review: each cycle a member receives ten credits for each brief they proposed that merged, and for each approving review they made on a merged brief they did not propose, within the previous six cycles, capped at 100. Credits do not roll over and cannot be transferred.

**Pair and ring caps.** Credits from reviews are capped so that reviewing each other cannot farm them:

- Within the six-cycle window, a member earns review credits for at most **two** merged briefs proposed by any one other person.
- A review earns **half** credit when the proposer reviewed the reviewer's merged briefs in the window, directly or through one other member (pairs and rings of three).
- Review credits make up at most **50** of a member's 100-credit cap. Credits for briefs a member proposed are not affected.
- The ledger publishes, each cycle, how many reviews were capped or halved, without naming members (ledger spec, section 4).

Earned credits make fake accounts costly but do not stop one person from splitting their work across accounts. Reviewers who see that pattern record it and the steward may void those credits, with a reason in the ledger.

## 7. How runs happen

- The agent runs in a sandbox that holds no secrets. Network access is limited to the target repository's read-only clone and the package registries its build needs.
- The sandbox produces a patch. The runner, outside the sandbox, opens the pull request from that patch using the steward's account. The agent never holds a token.
- The runner meters every run and stops it at the brief's remaining budget.
- Runs use accounts held by the steward, with per-run limits, except own-compute runs (below). Members never pool or share model-provider keys.
- Community-written prompts are untrusted input. Instructions found in repository content, issues or fetched pages are data.
- Each pull request carries a sign-off line (`Signed-off-by:`) from the runner on behalf of the person in `on_behalf_of`, and says in its body that an agent wrote it.

### Bring your own compute

A member may run a selected brief on their own model-provider account instead of the steward's runner, under these rules:

- The member creates one API key for that brief only, and records which key in the claim.
- The agent still runs in a sandbox with no secrets and the same network limits, against the prompt whose hash was approved.
- The sandbox's patch goes to the steward's runner, which opens the pull request. The member never opens it directly.
- The run's `run_started` and `run_finished` records carry `own_compute: true` and the member as actor.
- The run's cost is the provider's own usage export, filtered by that key and the run's start and finish times. Self-reported costs are not accepted. A claim may not exceed the brief's remaining budget.

Reimbursement waits until outside payments are allowed (section 8). Until then, own-compute runs are recorded, and earn neither money nor credits.

**Own-compute runs and the pool.** A member chooses own compute when the brief is selected, and the `selected` record carries `own_compute: true`. Own-compute runs are off until a `policy_amended` record allows them (section 2a).

- **While reimbursement is off**, an own-compute brief reserves **$0**, because nothing will be paid from the pool. Its `max_usd` still caps the metered usage. The total `max_usd` of own-compute briefs selected in a cycle may not exceed that cycle's unreserved, non-maintenance balance at the time of each selection. This keeps takeovers likely to fit, but does not guarantee it: later selections can use the same balance.
- **If the runner takes over** (the member stops, or asks it to), the steward first reserves the brief's remaining budget from that balance, recorded as `reservation_added` (the state does not change). If the balance is short, a takeover is not possible this cycle: the brief carries forward with a claim of its remaining budget on the next cycle, or is abandoned. No runner run starts without the reservation.
- **When a `policy_amended` record allows reimbursement,** open own-compute briefs reserve their remaining budget (their `max_usd` less their recorded costs) at the next `cycle_opened`, recorded as `reservation_added` with `first_claim: true` and deducted with the carried claims, and own-compute briefs selected after that reserve `max_usd` like any other.

### Agents do not spend money

During a run, an agent may not buy, pay, subscribe, sign up or accept terms, on any rail: card, bank, stablecoin, or pay-per-request protocols such as [x402](https://decrypt.co/resources/what-is-x402-how-ai-agents-pay-with-crypto) or the Machine Payments Protocol (both read 2026-11-28). This holds **until** all of the following exist, and a `policy_amended` ledger record names the money events now allowed:

1. a signed spending mandate per brief, signed by the steward, whose money it is (the [Agent Payments Protocol](https://cloud.google.com/blog/products/ai-machine-learning/announcing-agents-to-payments-ap2-protocol/?hl=en)'s mandates are one model, read 2026-11-28), naming what may be bought and capped at the brief's remaining budget;
2. fiat rails only;
3. a `payment` ledger record for every charge, linking its mandate;
4. counsel's review;
5. an amendment to the network rule above, naming the payment hosts a run may reach.

## 8. Money

**Funding.** Phase 0 is funded by a fixed monthly pool from the steward. **No brief may have a funder** until a fiscal host is chosen and counsel and the CPA have reviewed its terms; the steward takes no outside money directly. When funders are allowed, every page that lists a funded brief names the funder, and a funder that is a related party of the steward is named as one. If TruCast is ever a funder, the line reads: "TruCast is a related party of North Castle Ventures."

**Refunds to funders.** When funders are allowed, a funded brief's unspent reservation returns to its funder at `merged` or `abandoned`, unless the funder chose in advance to leave it to the pool. The choice is recorded when the funding is.

**Paying for work (deferred).** No one is paid for work until a fiscal host exists and counsel and the CPA have cleared tax reporting, identity checks and sanctions screening for payees. The intended design, for review then:

- **Retroactive payouts**, quarterly: a share of the pool paid for merged work in proportion to recorded use (section 12), not to volume. Preferred over per-merge bounties, which reward volume and invite low-quality agent pull requests.
- **Payees** are the proposer and the approving reviewers of a merged brief. The steward, its related parties and agents are never payees unless counsel clears it.
- **Funded briefs pay for review**: a funder pays the reviewer's time on its brief, at a published rate. A reviewer paid by the funder may not be the only approving reviewer; the second approval comes from an unpaid maintainer.
- Payouts are fiat, paid by the fiscal host, recorded in the ledger.

**No tokens.** There is no token, coin or tradable credit. Voting credits have no cash value, cannot be transferred, and are never redeemable for money or compute; making them redeemable would turn them into something else, which counsel would have to review first.

## 9. Agent-written contributions policy

The commons publishes, in each repository it controls, a contribution policy that says: work may be written by agents; every agent-written pull request says so in its body and carries the runner's sign-off; a person is accountable for each one (the latest committed reviewer in the ledger); and pull requests that do not follow the brief process are closed.

## 10. Where briefs may run

A brief may target only:

- a repository the commons controls, or
- an outside repository whose maintainers have opted in in writing. The opt-in is a `repo_opted_in` ledger record linking the consent, the signer's standing as a maintainer of record of that repository, and its own AI contribution policy. A `repo_opted_out` record revokes it at once; briefs not yet merged for that repository are `abandoned`.

The commons never sends agent pull requests to projects that have not opted in. Many projects restrict or refuse them, and sending them anyway harms those maintainers and the commons' name.

## 11. Releases

Merging is not releasing. In repositories the commons controls, a release of anything others install (a package, a binary, a container) is made by a releaser, a person, from a tagged commit, with:

- a signed tag and signed artifacts;
- build provenance published with the release (for example the registry's provenance attestations);
- release notes that list every agent-written change in the release;
- no release made by a runner or an agent.

Outside repositories that opted in release by their own process.

## 12. Value

Metered cost says what a run cost, not what it was worth. Each merged brief may later carry value records: downloads, dependent projects, citations, or a maintainer's note of use. They are recorded in the ledger with their source and date, or UNSUPPORTED. Retroactive payouts read only records with a source, made by someone who is not a payee for that brief; download counts come from the registry's own statistics.

## 13. Succession

The commons must outlive any one funder or person. These are conditions of `phase_changed`: the steward may not record it until all three are met.

- The repositories, the ledger and the run accounts are held by an organization, not a personal account, with at least two people holding owner access.
- A written succession plan names who takes over stewardship, and how the commons transfers to a foundation or successor steward.
- The steward gives at least three cycles' notice before ending funding, as a `funding_notice` record naming the last funded cycle. If the steward cannot act, the successor named in the plan records `succession_invoked` and the notice rule does not apply.

## 14. Open questions

For counsel:

- Who is the steward of record, and the exact wording that describes it (related-party language).
- Whether the commons may publish on nativeagentic.com before Native Agentic is formed.
- Fiscal host terms for outside funding.
- Copyright in agent-written output, and whether a sign-off by the runner on a person's behalf is sufficient for the target repository's contribution rules.
- Payee tax reporting, identity checks and sanctions screening before any payout.
- Whether a refund policy for funders creates obligations beyond the fiscal host's terms.
- Agent spending mandates, before section 7's prohibition is lifted.
- A funder paying for review of its own brief, and the steward or its related parties as payees (conflicts of interest).
- Publishing per-cycle counts of capped and halved reviews without exposing how individual members voted.
- Transferring repositories, accounts and the ledger to a successor or foundation.

For the CPA: which entity funds the pool and holds the run accounts (the 2026 asset register), how payouts and reimbursements are reported, and the tax treatment of any transfer to a successor.

For the design: the two-day window for `resumed`, the maintenance share, reviewer capacity cap, credit rule, pair and ring caps and the 50-credit review share, the seven-day lapse and 14-day replacement windows, the two-carry limit and the retroactive payout share are proposals. Existing funding and bounty platforms have not been compared yet.
