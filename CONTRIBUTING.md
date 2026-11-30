# Contributing

This repository holds the commons' brief and ledger specifications (`specs/`), the briefs (`briefs/`), the public ledger (`ledger/`), the runner that runs selected briefs (`runner/`) and the site that renders them. The commons is a working name for the community the specifications describe.

## Agent-written contributions

This is the policy in section 9 of the brief spec, in plain words:

- Work may be written by agents.
- Every pull request an agent wrote says so in its body ("An agent wrote this pull request.") and carries the runner's sign-off line (`Signed-off-by: commons-runner on behalf of @<handle> ...`).
- A person is accountable for each one: the reviewer named in the latest `reviewer_committed` record for the brief in the ledger, not the `reviewer` key in the brief file.
- Pull requests that do not follow the brief process are closed.

Agents never review, approve, merge, release, publish or send. Those are done by people.

## Proposing a brief

Anyone may propose a brief. A brief is one unit of work, small enough to finish in one pull request. Format and rules: [`briefs/README.md`](briefs/README.md) and the brief spec, section 3.

Open **one pull request** with two things in it:

1. **The brief file**, `briefs/<id>.md`. The id is the cycle's year and month, then a three-digit sequence (`YYYY-MM-NNN`); take the next free number in the current cycle. The file name must equal the id.
2. **The `proposed` record**, appended to the last file in `ledger/` (the current cycle's file; before the first cycle opens, the command starts the ledger with a file named by the current month):

   ```sh
   node runner/cli.mjs ledger add --event proposed --brief <id> --actor @<your-handle> --kind person --role proposer
   ```

   The command fills in the record id, the time and `prev_hash`, and prints the line it wrote. Commit the ledger file with the brief.

The pull request runs `check:briefs` and `check:ledger`. A brief that fails them, or that targets a repository not on the opt-in list (brief spec, section 10), asks a person to decide something (a merge, a release, a payment, a message to someone outside the project), needs personal data, credentials or private systems, or asks for a figure without a source, is rejected.

## How records land

Every ledger record arrives in a pull request. Nobody pushes to `main` directly, and nobody edits or removes a line that is already there; a mistake is fixed by a new `correction` record. See [`ledger/README.md`](ledger/README.md).

Who adds which record (the full table of states and who enters each is in section 4 of the brief spec):

- **Proposer:** `proposed`, with the brief file.
- **Reviewer:** `capacity_declared`, `reviewer_committed` (a replacement adds `replaces`), `prompt_approved` (with the prompt's hash and the budget), `prompt_reopened`, `review`, `returned`, `rejected`, and `reviewer_released` to withdraw (with `prior_state` and a reason).
- **Steward:** `cycle_opened`, `selected` (with a reason), `rejected`, `reservation_carried`, `reservation_added` (a takeover or first claim, with a reason), `reviewer_released` after a lapse, `resumed`, `abandoned`, `repo_opted_in` and `repo_opted_out`, `cost_reconciled` (with `node runner/cli.mjs reconcile <cycle> --record`), `cycle_closed`.
- **Runner:** `run_started`, `run_finished`, `pr_opened`, in a ledger pull request it opens for each run.
- **Maintainer:** `merged`, after the approving review.

Once a brief is `eligible`, its file is frozen: a change needs a `prompt_reopened` record in the same pull request, and is allowed only while the brief is still `eligible`. After `selected`, a brief that needs a change is abandoned and proposed again under a new id.

## Other changes

- **Site and code:** a normal pull request. Run `pnpm check` and `node --test` first.
- **Specifications:** a change to `specs/` needs an independent review by a separate agent session before it is merged (`AGENTS.md`).
- Merging is a maintainer's decision. Commit authors, copy rules and the rest of the house rules are in [`AGENTS.md`](AGENTS.md).

## Licence

Code is Apache License 2.0 ([LICENSE](LICENSE)); specifications, documentation and other prose are CC BY 4.0 ([LICENSE-docs](LICENSE-docs)).
