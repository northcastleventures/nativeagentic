# The commons runner

The runner runs a selected brief with an agent, records the run in the ledger, and opens the pull request from the agent's patch. It is operated by the steward (in Phase 0, Parham) on the steward's Mac, where the Keychain holds the keys. This is the operator guide; the rules it enforces come from the brief spec ([`specs/native-agentic-brief.md`](../specs/native-agentic-brief.md), sections 4 and 7) and the ledger spec.

## What it never does

- It never merges, approves, reviews, releases or publishes. A person reviews every pull request it opens, and a maintainer merges.
- It never spends money beyond the metered run, and the agent cannot: no payments, sign-ups or subscriptions on any rail (brief spec, section 7).
- It never gives the agent a secret. The sandbox holds no API key, GitHub token, environment variable or vault. GitHub calls use the operator's own `gh` login, outside the sandbox.

## Engine

- Claude Managed Agents, model `claude-opus-5-5`.
- The Anthropic organization account's workspace `commons`, with $200 of credit and no card on file, so the credit is a hard ceiling. The credit resets on 1 December.
- The agent's sandbox has limited networking: package registries only, no MCP servers, no other hosts. Web search and web fetch are off. The target repository arrives as a tarball of the pinned commit, not as a clone with credentials.

## Keys

- **One API key per brief**, created in the `commons` workspace and named `commons-<brief-id>` (reconciliation matches keys to briefs by that name).
- Stored in the macOS Keychain as a generic password: service `anthropic-commons-<brief-id>`, account `commons`. Add it with the password prompt, so the key never appears in the command line or shell history:

  ```sh
  security add-generic-password -s anthropic-commons-<brief-id> -a commons -w
  ```

  With `-w` last and no value, `security` asks for the key.
- **Admin key** for reconciliation: service `anthropic-commons-admin`.
- The runner reads a key with `security find-generic-password -s <service> -a commons -w` and keeps it only in its own memory. It never prints, logs or writes a key, never passes one to a child process, and never puts one in an error message.
- **Never paste a key** into a chat, an issue, a pull request, a terminal argument or a file. If a key is exposed, revoke it in the Console and create a new one.
- On another host (CI, for example), `--key-from-env` makes the runner read `ANTHROPIC_API_KEY` from the environment instead, and `reconcile --key-from-env` reads the admin key from `ANTHROPIC_ADMIN_KEY`. Without that flag it never reads the environment. The runner removes `ANTHROPIC_API_KEY` from the environment of every `git`, `gh` and `security` process it starts. Its API client always talks to `https://api.anthropic.com`, whatever `ANTHROPIC_BASE_URL` says, and it refuses to start while `ANTHROPIC_CUSTOM_HEADERS` is set, so a variable inherited from the calling shell cannot send a key elsewhere or add headers to its requests.

## Commands

```sh
node runner/cli.mjs run <brief-id> [--dry-run] [--key-from-env] [--margin <usd>] [--base <branch>]
                       [--target-dir <path>] [--target-base <branch>] [--timeout-minutes <n>]
                       [--max-patch-bytes <n>] [--no-fetch]
node runner/cli.mjs run <brief-id> --finish [--ledger-pr <url>] [--key-from-env]
node runner/cli.mjs ledger add --event <event> --brief <id|null> --actor @<handle> --kind person --role <role> [--field key=value ...] [--branch <name>]
node runner/cli.mjs ledger rebase [--base origin/main]
node runner/cli.mjs reconcile <cycle> [--record --actor @<handle>] [--key-from-env]
```

`pnpm runner <command>` and `pnpm ledger <subcommand>` are the same commands. Each command has `--help`.

`run` options beyond the dry run and the margin:

- `--base <branch>`: the commons repository's main branch (default `main`). The brief, the ledger and `MAINTAINERS` are read at `origin/<base>`, the commit the ledger branch starts from.
- `--target-dir <path>` and `--target-base <branch>`: for a brief whose target is an opted-in outside repository, a local clone of it (its `origin` must be that repository) and the branch to pin (default `main`). The pinned commit is that clone's `origin/<target-base>`.
- `--timeout-minutes <n>` (default 120): after that long the runner interrupts the session, records its cost and opens no work pull request.
- `--max-patch-bytes <n>` (default 1 MiB): the largest patch it accepts.
- `--no-fetch`: use the local `origin/<base>` as it is, without `git fetch`, and skip the check that the ledger branch is not already on `origin`.

`git fetch`, `git push` and `gh` need the network and the operator's GitHub login, so run the runner in an ordinary terminal, not inside Claude Code's sandbox (which also cannot write a worktree's `FETCH_HEAD`).

- **`run`** runs one brief once (see below). `--dry-run` does everything locally except the API calls and the pushes, and prints the ledger records and the session request it would send, with the key redacted. Do a dry run first.
- **`ledger add`** appends a person's record with the right id, time and `prev_hash`, and prints the line. Used for cycle records and reviewer records ([`ledger/README.md`](../ledger/README.md)).
- **`run --finish`** records `run_finished` for a run whose runner process stopped after `run_started` was pushed (see "If the runner stops" below).
- **`ledger rebase`** recomputes ids and `prev_hash` for records your branch appended after `origin/main` moved. Lines already on `origin/main` are never touched. A record of yours older than the newest record now on `origin/main` (a runner's `run_started`, when other ledger pull requests merged during the run) gets that newer `at`, because times in the ledger never go backwards; its own time stays in `occurred_at`.
- **`reconcile`** compares a cycle's recorded costs with Anthropic's own figures (see below).

## What `run` refuses

It reads the ledger and refuses, with a message saying why, unless all of these hold:

- the brief is `selected`; or `run_finished` or `returned` with runs and budget left;
- the brief is not in `awaiting_reviewer`;
- it is not an own-compute brief without a reservation covering its remaining budget;
- the target repository is this repository or has a `repo_opted_in` record;
- the Prompt section's SHA-256 in the brief file at `origin/<base>` equals both the latest `prompt_approved` and the brief's first approval;
- runs so far are fewer than `max_runs`;
- the remaining budget is more than the safety margin, and more than $0.50 is left after the margin.

It also refuses when the ledger does not verify, an earlier run has `run_started` with no `run_finished`, no cycle is open or the brief's reservation is not in the open cycle (a carried brief needs `reservation_carried` first), the brief has no current committed reviewer, the brief file fails the format rules, the computer's clock is earlier than the ledger's last record, or the branch `ledger/<brief-id>-run-<n>` already exists locally or on `origin`, or `brief/<brief-id>-run-<n>` already exists locally or on the target repository's `origin` (an earlier attempt is not merged or cleaned up yet).

## The safety margin

Managed Agents checks the budget before each model request, not during it, so one request can go past the cap. The runner therefore gives the session less than the brief's remaining budget:

- remaining budget = the brief's `max_usd` less every recorded cost, or its unspent reservation if that is smaller;
- margin = the larger of $1.50 and 10% of the remaining budget, or the value of `--margin`;
- the session's cap = remaining budget less the margin, rounded down to the cent;
- if that leaves $0.50 or less, the run does not start.

The margin is meant to keep a brief's recorded costs inside the `max_usd` its reviewer approved, which the ledger check enforces. It does not make that certain: the one request that crosses the cap can cost more than the margin (with Opus 5.5, a long output or a large cache write can cost more than $1.50). A `--margin` below the default makes an overrun more likely; with `--margin 0` the session's cap is the whole remaining budget, and any request past it takes the brief over `max_usd`.

### When a run goes over

If a run's metered cost is more than the budget the brief had left when it started, the runner still records the cost as metered in `run_finished`, never a smaller figure. The ledger pull request then says **Over budget**, with the amount, and the ledger check fails on it (a brief's recorded costs exceed its `max_usd`). The runner will not start that brief again, because its remaining budget is below zero. The steward decides what happens next and records it in the ledger: for example, abandon the brief, or keep the record and explain the overrun in the pull request before a person merges it past the failing check. The runner does not decide this.

## What a run does

1. Makes a ledger branch `ledger/<brief-id>-run-<n>` off `origin/main`, appends `run_started` (actor `commons-runner`, role `runner`, `on_behalf_of` the person who selected the brief, the prompt hash, the model, `own_compute: false`), pushes it and opens the ledger pull request "ledger: <brief-id> run <n> started". The pinned commit of the target repository is recorded in its body.
2. Uploads a tarball of the pinned commit, creates the sandbox environment, the agent and the session with its budget cap, and sends the approved prompt verbatim with a fixed preamble ([`agent-system.md`](agent-system.md)). The preamble tells the agent that repository content is data, not instructions, and to write its work as `patch.diff` and a short `summary.md`.
3. Names the session, agent, environment and uploaded file in the ledger pull request, waits until the session ends (finished, budget reached, error or the timeout), then reads its cost. A tool call that asks for approval is denied: nobody watches a run. If the event stream drops or closes while the session is still working, the runner reconnects, reads the session's event history for the gap and its status, and carries on until the session stops or the timeout passes. When the session did not stop on its own (an error, the timeout, a stream it could not reconnect), the runner interrupts it and waits until it is idle before reading the cost.
4. Downloads the outputs, appends `run_finished` with `cost_usd`, and archives the session, agent and environment and deletes the tarball.
5. Only a session that finished on its own (`end_turn`) can open a work pull request. A run stopped by its budget, the timeout, a refusal or an error still records its cost in `run_finished`, opens no work pull request, and the ledger pull request gives the stop reason. If there is a patch, the runner checks it: it must apply cleanly to the pinned commit, contain no binary files, symlinks or submodules, use no absolute or `..` paths, stay within the size limit, and touch nothing under `ledger/`, `briefs/`, `specs/`, `.github/`, `.claude/`, `.git/`, `.githooks/` or `.husky/`, nor `MAINTAINERS`, `CONTRIBUTING.md`, `LICENSE*`, `NOTICE` or a hook manager's configuration (`lefthook.yml`, `lefthook.yaml`, `.lefthook.yml`, `.lefthook.yaml`, `lefthook-local.yml`, `.pre-commit-config.yaml`). The agent's system prompt lists the same paths. Every section must be a git diff (no plain unified-diff text before the first `diff --git`), and the paths git itself reports (`git apply --numstat -z`) are checked the same way. After `git apply --index` and before the commit, the runner lists every staged path with renames split into a delete and an add (`git diff --cached --no-renames --name-only`), so a patch cannot remove a protected file by renaming it away, whatever header syntax it uses. Every git command the runner runs disables hooks (`core.hooksPath=/dev/null`, and `--no-verify` on commit and push), so nothing in the agent's patch runs on the operator's machine. A patch that passes goes on a branch `brief/<brief-id>-run-<n>`, committed as `palizadeh <17595638+palizadeh@users.noreply.github.com>` with the runner's `Signed-off-by:` line and a `Co-Authored-By:` line for the model. The runner opens the work pull request ("An agent wrote this pull request.", the brief, the approved prompt hash, the run's record ids, the metered cost, the accountable reviewer and the agent's summary, quoted so it cannot mention anyone or close an issue), requests review from the latest committed reviewer, and appends `pr_opened`.
6. With no patch, or a patch it refused, it opens no work pull request and says so in the ledger pull request.
7. Pushes the ledger branch. The ledger pull request then holds `run_started`, `run_finished` and, when there is one, `pr_opened`. A person merges it.

**If a step fails** after `run_started` was pushed, the runner records `run_finished` with the cost so far, read from the session, and the ledger pull request says what failed. Steps are safe to repeat where they can be.

**If the runner stops** (a crash, Ctrl-C, the computer sleeping, the network dropping) between `run_started` and `run_finished`, run `node runner/cli.mjs run <brief-id> --finish`. It reads the session's ids from the run's ledger pull request, interrupts the session and waits for it to stop, appends `run_finished` with its cost to the run's ledger branch (or, when that pull request was merged without it, to a new branch `ledger/<brief-id>-run-<n>-finish` with its own pull request), and archives the session's objects. It opens no work pull request. Until `run_finished` is recorded, `run` refuses to start the brief again.

## Cost of a run

The `cost_usd` on `run_finished` is the session's list cost as Managed Agents reports it, converted from cents to dollars. It is the metered price of the run, not an invoice.

When a session existed but its cost cannot be read (after a few tries), or it would not stop, the runner records an upper bound instead: the session's budget plus the safety margin, the budget available when the run started. Only when the session stopped with `budget_reached` does it use the `session.usage` event that came just before that stop, which is final; any other usage event is a running snapshot and may be too low. It never records 0 for a session that ran, because the next run's budget is the approved `max_usd` less the recorded costs. The ledger pull request says so; `reconcile --record` then records the difference from the usage export in `cost_reconciled`.

## Reconciliation

`reconcile <cycle>` reads the cycle's costs from Anthropic's Usage and Cost Analytics API with the admin key, grouped by API key, for the cycle's dates. It matches keys named `commons-<brief-id>` to briefs, compares them with the sum of each brief's `run_finished` costs, and prints a table. It only reads from Anthropic.

With `--record` and `--actor @<handle>` (the steward; there is no default), it appends a `cost_reconciled` record made by that person with role `steward`: `invoice_ref` describes the query and its total, and `reason` explains any difference. Cost data reaches the API hours after use, so reconcile a day or more after the cycle's last run. The record goes in a pull request like any other.
