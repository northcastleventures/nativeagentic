# Briefs

A brief is one unit of work, small enough to finish in one pull request. Each brief is one Markdown file here, `briefs/<id>.md`. The full rules are in the brief spec ([`specs/native-agentic-brief.md`](../specs/native-agentic-brief.md)), sections 3 and 4. How to propose one: [`CONTRIBUTING.md`](../CONTRIBUTING.md).

## File format

The file starts with front matter between two `---` lines, then a body with exactly two level-2 sections, `## Scope` and `## Prompt`:

```markdown
---
id: <id>
title: <one line>
repo: <owner>/<name>
kind: <maintenance | feature | docs | research>
proposer: "@<handle>"
reviewer: "@<handle>"
funder: null
budget:
  max_usd: <dollars>
  max_runs: <whole number>
licence: <the target repository's licence>
done_when: >
  <what must be true for the pull request to be merged>
---

## Scope

<what is in and what is out, in plain sentences>

## Prompt

<the exact text the agent receives>
```

- **All ten keys are required.** `reviewer` may be `null` while the brief waits for one; `funder` stays `null` until a `policy_amended` record allows funders. No other key is allowed, and no `status`, `state`, `phase` or `selected` key at any level: the ledger, not the file, records a brief's state.
- **`id`** is `YYYY-MM-NNN`: the cycle's year and month, then a three-digit sequence. The file name must equal the id, and ids are unique.
- **`repo`** is `owner/name`. It must be this repository, another repository the commons controls, or an outside repository with a `repo_opted_in` record in the ledger (brief spec, section 10).
- **`kind`:** `maintenance` covers dependencies, security fixes and corrections to existing documentation; `docs` is new documentation.
- **`proposer` and `reviewer`** are `@handle`s and may not be the same person.
- **`budget`** holds only `max_usd` (a positive number, at most two decimals) and `max_runs` (a positive whole number).

## The prompt hash

The reviewer approves the prompt by recording its SHA-256 in a `prompt_approved` record. The runner refuses to start when the brief file's hash differs from that record, or from the brief's first approval.

The hash is taken over the Prompt section only:

- everything after the line `## Prompt` up to the next line starting with `## `, or the end of the file;
- line endings normalized to LF;
- leading and trailing blank lines removed (a line of only spaces counts as blank);
- the text in between kept exactly, including inner blank lines and indentation;
- hashed as UTF-8, written as lowercase hex.

To print it:

```sh
node --input-type=module -e 'import { readFileSync } from "node:fs"; import { promptSha256 } from "./lib/brief.mjs"; console.log(promptSha256(readFileSync(process.argv[1], "utf8")))' briefs/<id>.md
```

## Lifecycle

A brief moves through `proposed`, `reviewer_committed`, `eligible`, `selected`, `running`, `run_finished`, `pr_opened` and `returned`, and ends `merged`, `rejected` or `abandoned`. A brief whose reviewer drops out after selection waits in `awaiting_reviewer`. The table of states and the events that move between them is in the brief spec, section 4; the records themselves are in [`ledger/`](../ledger/README.md).

The budget the runner and the checks use comes from the ledger (the `max_usd` and `max_runs` snapshot at `prompt_approved`, and the reservation records), never from this file.

## When a brief may change

`check:briefs` runs on every pull request and fails when a brief file:

- breaks any of the format rules above;
- changes while the brief is `eligible`, in any state from `selected` to `returned`, or `awaiting_reviewer`, unless the same pull request adds a `prompt_reopened` record, which is allowed only while the brief is `eligible` and returns it to `reviewer_committed`;
- changes at all after `merged`, `rejected` or `abandoned`.

After `selected`, a brief that needs a change is abandoned and proposed again under a new id.
