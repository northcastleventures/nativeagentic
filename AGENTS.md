# Native Agentic: instructions for agents

This repository will hold nativeagentic.com, the commons' brief and ledger specifications, and the public ledger. It is public, owned by North Castle Ventures LLC, and is read and changed by people and agents on more than one computer. Everything an agent needs to work here is in this file or linked from it; nothing depends on one machine's notes.

## What Native Agentic is

- **"native agentic" is a public, descriptive phrase.** An organization or system is native agentic when its records, permissions and audit trail let a person and an agent do the same work under the same rules, and the record shows which one acted.
- **Native Agentic is also a planned company, not yet formed.** Never call it formed, independent, a partnership or a joint venture, and never write "LLC" after it. Wherever the company is named, carry this line verbatim:
  > Native Agentic is a planned company, not yet formed. Inquiries route to North Castle Ventures.
- **The commons** (working name) is the community the specifications describe. Its **steward** of record is unresolved and is not Native Agentic.
- **Spelling:** "Native Agentic" (two words) in running text, headings, metadata and alt text. "NativeAgentic" (one word) only as the lockup wordmark. Handles, URLs and identifiers keep their own form (`nativeagentic.com`, `@nativeagentic`).
- If TruCast is ever named, carry: "TruCast is a related party of North Castle Ventures."
- Do not name TendSquare, Nate or Verdocs here unless Parham asks.

## Facts to use, never placeholders

- **Address:** North Castle Ventures, 355 Main Street, Armonk, NY 10504.
- **Email:** info@northcastleventures.com. Never publish an @nativeagentic.com address: North Castle Ventures receives no mail there.
- **Social:** LinkedIn https://www.linkedin.com/company/111295177 and X https://twitter.com/nativeagentic.
- **Copyright:** © 2026 North Castle Ventures LLC. Code is Apache-2.0 (`LICENSE`); specifications, documentation and prose are CC BY 4.0 (`LICENSE-docs`). See `NOTICE`.

Every figure, date, name and source on the site is real and sourced, or it is not there. Sample records are labelled "Sample data". Never invent people, organizations, quotes, prices or events.

**Banned words in copy:** certified, turnkey, zero risk, always available, data center, guaranteed, immutable, tamper-proof (say "append-only"), SOC 2, ISO 27001 unless earned.

## Design comes first

No page is built before it has a Figma design. The design record is the Figma file **Native Agentic: design system** (https://www.figma.com/design/Ja83afa7T8aErleEslAdHx): its variables and text styles, its component library, and the page designs on the "Pages: …" pages (home, specification, ledger; desktop 1440 and phone 390). Build from those frames; where code and Figma disagree, ask Parham.

Key rules from the system: Source Serif 4 for reading, IBM Plex Sans for controls, IBM Plex Mono for figures and code; orange means "the record", never status or who acted; Person and Agent are shown by label, shape and typeface, never colour alone; 4.5:1 text contrast, 44px touch targets on phone; no analytics and no third-party scripts unless Parham decides otherwise. He decided one (2026-12-10): Google Analytics 4 on the NCV Ventures property's shared stream, on production builds only and behind a consent banner (`site.gaMeasurementId`, `src/layout.mjs`): nothing loads and no cookie is set until the visitor accepts. Nothing else.

## The specifications

The brief and ledger specifications (v0.4) are moving here from `northcastleventures/ncv-ecosystem` (`docs/specs/`) under [ncv-ecosystem#929](https://github.com/northcastleventures/ncv-ecosystem/issues/929). Once here, the site renders its specification pages from these files so they cannot drift. Changes to a specification need an independent review by a separate agent session before Parham merges.

## How work happens

- Work on a branch and open a pull request. `main` is protected: pull requests only, no force-push. **Merging, deploying and promoting are Parham's decisions**; do them only when he asks.
- Commit as `palizadeh <17595638+palizadeh@users.noreply.github.com>` (Vercel refuses previews from unlinked authors). End agent commit messages with a `Co-Authored-By:` line for the model that wrote them.
- **Worktrees stay in this repository.** Create worktrees only under `.claude/worktrees/` (where Claude Code puts them by default), never in a sibling folder such as `../.worktrees/`, in `/tmp` or in a session scratchpad. A checkout outside the repository misses its settings and `.gitignore`, and one in `/tmp` or a scratchpad can be wiped with unpushed work in it. Remove a worktree once its pull request is merged.
- Draft, don't send: nothing goes to an outside system (email, social, DNS, registrars) without Parham seeing it first.
- Name legal or financial exposure plainly and say "get counsel"; do not argue the merits.
- Link every issue and pull request as a full GitHub URL, never a bare number.

## Running locally

- Node 24 and pnpm 10 (match the other NCV repositories).
- In Claude Code's sandbox, GitHub's TLS check fails and `gh` falsely reports an invalid token: run `gh`, `git push` and other GitHub calls outside the sandbox.
- The scheduled routines (planner, builder, reviewer) run on one Mac only. Do not set up copies on another computer; two builders would race on the same issues.

## The commons runner

- `runner/` runs selected briefs with an agent and opens pull requests from their patches; `lib/` holds the brief and ledger code it shares with the checks. Operator guide: `runner/README.md`. Brief and ledger formats: `briefs/README.md`, `ledger/README.md`.
- Never write an API key into a file, a command line, a log, an issue or a chat. Keys live in the steward's macOS Keychain (`anthropic-commons-<brief-id>`, `anthropic-commons-admin`).
- Tests never call the Anthropic API or GitHub; fake them. Run `node --test` and `pnpm check` before opening a pull request.
- Never edit or remove a line in `ledger/`; add records with `node runner/cli.mjs ledger add`, and fix mistakes with a `correction` record.
