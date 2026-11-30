## What this changes

<!-- One or two plain sentences. -->

## Brief and ledger

<!-- Delete what does not apply. -->

- Brief: <!-- briefs/<id>.md, or "none" -->
- Ledger records added: <!-- event and brief for each line, or "none" -->
- Agent-written: <!-- If an agent wrote this pull request, say so here: "An agent wrote this pull request." It must carry the runner's Signed-off-by line. -->
- Accountable reviewer: <!-- the latest reviewer_committed for the brief, or "not a brief" -->

Pull requests that do not follow the brief process are closed (CONTRIBUTING.md).

## Checks run

<!-- Paste the commands and whether they passed. -->

- [ ] `pnpm check`
- [ ] `node --test`
- [ ] `node scripts/check-ledger.mjs --base origin/main`
- [ ] `node scripts/check-briefs.mjs --base origin/main`

## Changed public sentences

<!-- Every sentence a visitor or a reader of the specs will see that this pull request adds or changes, or "none". -->

## Needs Parham

<!-- Decisions only he can make (merging, deploying, anything for counsel), or "nothing". -->
