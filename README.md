# nativeagentic

nativeagentic.com: the definition and test for the public phrase "native agentic", the commons' brief and ledger specifications, and the public ledger.

Native Agentic is a planned company, not yet formed. Inquiries route to North Castle Ventures, 355 Main Street, Armonk, NY 10504, info@northcastleventures.com.

## Where things live

- **`specs/`**: the brief and ledger specifications (`native-agentic-brief.md`, `native-agentic-ledger.md`), moved here verbatim from ncv-ecosystem, and `HISTORY.md` (their history and blob hashes). The site renders its specification pages from these files at build time, so the pages cannot drift from them. A change to a specification needs an independent review by a separate agent session before it is merged (AGENTS.md).
- **`ledger/`**: one JSON Lines file per cycle, named `YYYY-MM.jsonl` (ledger spec, section 1). It is empty until the first cycle opens; the Ledger page then says "No cycle has opened yet". Each file added here is rendered on the next build.
- **`src/`**: page copy (`content.mjs`, from the Figma page designs), templates and styles.
- **`tokens/`**: design tokens read from the Figma file "Native Agentic: design system" (`tokens.json`, provenance in `SOURCE`), plus the contrast pairs (`site.json`). `src/styles/tokens.css` is generated from them.
- **`scripts/`**: the build, the checks and a local server.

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
| `check:dist` | a page lacks noindex, a title, Open Graph tags or the footer facts; `robots.txt` is not disallow-all; a link or fragment does not resolve; a script, style or font comes from another site; fonts lack their licence |
| `check:copy` | a banned word, "LLC" after Native Agentic, a page naming Native Agentic without the planned-company line, TruCast without its related-party line, the one-word lockup spelling outside the lockup, or placeholder text |
| `test:ledger` | the Ledger page does not render an empty ledger or a cycle file (synthetic fixture in `scripts/fixtures/ledger`) |

After changing `tokens/tokens.json` or `tokens/site.json`, run `pnpm tokens`.

## Deploy

The Vercel project `nativeagentic` builds `main` with `vercel.json`: `pnpm install --frozen-lockfile`, `pnpm build`, output `dist/`, clean URLs, no environment variables. Every response carries `X-Robots-Tag: noindex` and every page `<meta name="robots" content="noindex">` until Parham lifts it. Merging and deploying are Parham's decisions.

## Licence

Copyright 2026 North Castle Ventures LLC.

- **Code:** Apache License 2.0 ([LICENSE](LICENSE)).
- **Specifications, documentation and other prose:** Creative Commons Attribution 4.0 International ([LICENSE-docs](LICENSE-docs)). Attribute as: "© 2026 North Castle Ventures LLC, CC BY 4.0".
- **Fonts:** Source Serif 4, IBM Plex Sans and IBM Plex Mono, SIL Open Font License 1.1, served from this site with their licence files (`/fonts/OFL-*.txt`).

See [NOTICE](NOTICE).
