# nativeagentic

nativeagentic.com: the definition and test for the public phrase "native agentic", the commons' brief and ledger specifications, and the public ledger.

Native Agentic is a planned company, not yet formed. Inquiries route to North Castle Ventures, 355 Main Street, Armonk, NY 10504, info@northcastleventures.com.

## Where things live

- **`specs/`**: the brief and ledger specifications (`native-agentic-brief.md`, `native-agentic-ledger.md`), moved here verbatim from ncv-ecosystem, and `HISTORY.md` (their history and blob hashes). The site renders its specification pages from these files at build time, so the pages cannot drift from them. A change to a specification needs an independent review by a separate agent session before it is merged (AGENTS.md).
- **`briefs/`**: one Markdown file per brief, `briefs/<id>.md` (brief spec, section 3; format in `briefs/README.md`).
- **`ledger/`**: one JSON Lines file per cycle, named `YYYY-MM.jsonl` (ledger spec, section 1; format and how to add a record in `ledger/README.md`). It is empty until the first cycle opens; the Ledger page then says "No cycle has opened yet". Each file added here is rendered on the next build.
- **Brief pages**: the build writes `/ledger/briefs/<id>` for each file in `briefs/` (`src/brief-page.mjs`, from `design/pages/brief`): title, scope and prompt from the brief file; state, reviewer, budget, runs, costs and pull requests from the ledger.
- **Cycle reports**: the build writes `/ledger/cycles/<cycle>` for each cycle whose file holds a `cycle_closed` record (ledger spec, section 7; `lib/cycle-report.mjs` computes the figures, `src/cycle-report.mjs` renders them, from `design/pages/cycle-report`), and the Ledger page links that cycle's summary to it. Reports are indexed and listed in the sitemap, like the other pages.
- **`lib/`**: the shared code for briefs and the ledger: reading cycle files, the hash chain, replaying records into each brief's state (`ledger.mjs`), parsing brief files and the prompt hash (`brief.mjs`), and reading `MAINTAINERS` (`maintainers.mjs`).
- **`runner/`**: the commons runner, which runs a selected brief and opens the pull request from the agent's patch, and the `ledger` and `reconcile` commands. Operator guide in `runner/README.md`.
- **`MAINTAINERS`**: who may review and merge briefs here, and the Phase 0 roles.
- **`CONTRIBUTING.md`**: the agent-written contributions policy and how to propose a brief.
- **`src/`**: page copy (`content.mjs`, from the Figma page designs), templates and styles.
- **`tokens/`**: design tokens read from the Figma file "Native Agentic: design system" (`tokens.json`, provenance in `SOURCE`), plus the contrast pairs (`site.json`). `src/styles/tokens.css` is generated from them.
- **`packages/wording-check/`**: the controlled-wording rules and check that `check:copy` uses, with a command line (`bin/wording-check.mjs`), tests and a README.
- **`scripts/`**: the build, the site and commons checks, the daily ledger check and a local server.
- **`test/`**: `node:test` tests for `lib/`, the checks and the runner, with fixtures. They make no network calls.

## Build and check

Node 24 and pnpm 10 (`.mise.toml`).

```sh
pnpm install --frozen-lockfile
pnpm build          # writes dist/
pnpm serve          # http://localhost:4321, clean URLs as on Vercel
pnpm check          # everything CI runs
```

`pnpm check` runs, in order:

| Script | Fails when |
| --- | --- |
| `tokens:check` | `tokens.css` is stale, a colour is typed outside it, a CSS variable is undefined, or a text pair is below 4.5:1 |
| `check:specs` | a specification no longer matches the blob hash in `specs/HISTORY.md` |
| `build` | a page cannot be rendered |
| `check:dist` | a page lacks a title, Open Graph tags, its canonical link or the footer facts; a page but the 404 carries noindex, or the 404 lacks it; a closed cycle has no report, or an open one has one; `robots.txt` disallows anything or does not name the sitemap; `sitemap.xml` does not list exactly the canonical URLs; a link or fragment does not resolve; a script, style or font comes from another site; fonts lack their licence |
| `check:copy` | a banned word, "LLC" after Native Agentic, a page naming Native Agentic without the planned-company line, TruCast without its related-party line, the one-word lockup spelling outside the lockup, or placeholder text |
| `test:ledger` | the Ledger page does not render an empty ledger or a cycle file (synthetic fixture in `scripts/fixtures/ledger`) |
| `test:brief` | a brief page (`/ledger/briefs/<id>`) does not render a brief with no ledger records, or one with records, its runs and costs, its approved prompt hash and its carried reservation (synthetic fixture in `scripts/fixtures/brief`) |
| `test:cycle-report` | a closed cycle's report (`/ledger/cycles/<cycle>`) does not show every figure, links a brief id with no brief page, or an open cycle gets a report (synthetic fixture in `scripts/fixtures/cycle-report`) |
| `test` (`node --test test/*.test.mjs packages/wording-check/test/*.test.mjs`) | a test in `test/` or `packages/wording-check/test/` fails |
| `check:ledger` (`node scripts/check-ledger.mjs`) | a ledger line is malformed or out of place, the hash chain or a record id does not fit, or a rule in ledger spec section 6 or the Phase 0 refusals (section 3) is broken |
| `check:briefs` (`node scripts/check-briefs.mjs`) | a brief file breaks the format rules in brief spec section 3, or its file name is not its id |

On a pull request, CI also runs `check:ledger` and `check:briefs` with `--base origin/<base branch>`: the ledger check then fails when a line already on the base branch changed, moved or was removed, and the brief check when a brief changed while its ledger state forbids it.

Two more are not pull-request checks:

- **Daily check** (`pnpm daily`, `node scripts/daily-check.mjs`, `.github/workflows/daily.yml`, 13:00 UTC): the time limits a pull request cannot catch (ledger spec, section 6). It opens an issue labelled `steward` for each finding.
- **Runner** (`pnpm runner`, `node runner/cli.mjs`): run by the steward, not on pull requests. See `runner/README.md`.

After changing `tokens/tokens.json` or `tokens/site.json`, run `pnpm tokens`.

## Deploy

The Vercel project `nativeagentic` builds `main` with `vercel.json`: `pnpm install --frozen-lockfile`, `pnpm build`, output `dist/`, clean URLs, no environment variables. Parham opened the site to search engines on 2026-12-10: each page but the 404 carries a canonical link at `https://www.nativeagentic.com`, `robots.txt` allows crawling and names `sitemap.xml`, and only the 404 page carries noindex. The cycle reports (`/ledger/cycles/<cycle>`) are indexed the same way (Parham, 2026-12-10), though their brief asked for noindex. Merging and deploying are Parham's decisions.

## Licence

Copyright 2026 North Castle Ventures LLC.

- **Code:** Apache License 2.0 ([LICENSE](LICENSE)).
- **Specifications, documentation and other prose:** Creative Commons Attribution 4.0 International ([LICENSE-docs](LICENSE-docs)). Attribute as: "© 2026 North Castle Ventures LLC, CC BY 4.0".
- **Fonts:** Source Serif 4, IBM Plex Sans and IBM Plex Mono, SIL Open Font License 1.1, served from this site with their licence files (`/fonts/OFL-*.txt`).

See [NOTICE](NOTICE).
