# @nativeagentic/wording-check

The controlled-wording check for nativeagentic.com. It holds the copy rules in AGENTS.md as code, so that the site's own check (`scripts/check-copy.mjs`, run by `pnpm check:copy`) and anyone checking other text use the same rules. It was moved out of `scripts/check-copy.mjs` without changing a rule.

## The rules

The rule data is in `src/rules.mjs`; the checking functions are in `src/check.mjs`.

Banned words and names (one finding per rule):

- "certified", "turnkey", "zero risk", "always available", "data center" (or centre, and plurals), "guaranteed", "immutable", "tamper-proof" (say "append-only"), "SOC 2" and "ISO 27001";
- "LLC", "L.L.C." or "Inc." after Native Agentic: it is a planned company, not yet formed;
- three names AGENTS.md keeps off the site (listed in `src/rules.mjs`).

Disclosure lines (whole pages only):

- a page that names Native Agentic must carry, verbatim: "Native Agentic is a planned company, not yet formed. Inquiries route to North Castle Ventures."
- a page that names TruCast must carry: "TruCast is a related party of North Castle Ventures."

Spelling:

- "NativeAgentic" (one word) is allowed only as the lockup wordmark. In HTML that is the `<span class="lockup-word">` element; in other text, a line that mentions "lockup". Everywhere else write "Native Agentic".

Placeholder text:

- "lorem", "ipsum", "TODO", "TBD", "FIXME", "XXX", "example.com", any @nativeagentic.com address, and bracketed capitals such as [PRICE] (a Markdown link such as [PRICE](#price) is allowed).
- On HTML pages, placeholders inside a `data-verbatim="spec"` region are not reported: the specification text is moved verbatim and uses [HASH]-style stand-ins on purpose. Banned words and the disclosure lines still apply there.

On HTML pages the check reads the visible text and the alt, title, aria-label and content attributes, and ignores scripts and styles.

## Command line

```sh
node packages/wording-check/bin/wording-check.mjs <file or folder>...
```

HTML files (.html, .htm) are checked as whole pages; every other file line by line, so the disclosure lines are only required on pages. Folders are searched recursively for .html, .htm, .md, .mjs, .js, .cjs, .css and .txt files, skipping node_modules and .git. It prints one line per finding as `path:line: message` and exits 0 when clean, 1 on any finding and 2 on a usage error. `--help` prints the usage. On a page, the line is where the match first appears, or 1 when it cannot be placed.

### Worked example

With `site/index.html`:

```html
<p>A turnkey ledger.</p>
<p>Contact: info@nativeagentic.com</p>
```

and `site/notes.md`:

```md
# Notes
Price: TBD
```

running the command on the folder prints:

```console
$ node packages/wording-check/bin/wording-check.mjs site
site/index.html:1: banned word or name /\bturnkey\b/i: "turnkey"
site/index.html:2: placeholder /@nativeagentic\.com/i: "@nativeagentic.com"
site/notes.md:2: placeholder /\bTBD\b/: "TBD"
$ echo $?
1
```

## In code

```js
import { checkHtml, checkText, describe } from "./packages/wording-check/src/check.mjs";

checkText("Price: TBD");
// [{ rule: "placeholder", match: "TBD", line: 1, pattern: "/\\bTBD\\b/" }]
```

`checkHtml(html)` checks a built page as a whole; `checkText(text)` checks text line by line. Both return findings `{ rule, match, line }` (plus `pattern` for the banned and placeholder rules) and never print or exit. `rule` is one of `banned`, `placeholder`, `planned-company-line`, `related-party-line` or `one-word-spelling`. `describe(finding)` gives the message the command prints.

## Tests

```sh
node --test packages/wording-check/test/*.test.mjs
```

The root `pnpm test` runs them too.

## Licence

Copyright 2026 North Castle Ventures LLC. Apache License 2.0.
