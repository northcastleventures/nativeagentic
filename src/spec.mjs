// Renders a specification file to page HTML at build time. The text is the file's
// text: headings, paragraphs, tables and code are rendered as they are written.
// Presentation only:
// - the "(draft vX)" suffix of the title becomes the Draft and Version chips;
// - the "Status:" line becomes the status line (chips, date, status) and the
//   companion line;
// - links to the companion .md file point at its page;
// - "section N" (and "brief spec, section N" / "ledger spec, section N") becomes a
//   link when that section exists.
import { Marked } from "marked";
import { esc, sectionHeading } from "./layout.mjs";

export const specPages = {
  "native-agentic-brief.md": { route: "/specification/brief", short: "brief" },
  "native-agentic-ledger.md": { route: "/specification/ledger", short: "ledger" },
};

const sectionId = (number) => `section-${number}`;

export function parseSpec(markdown) {
  const marked = new Marked({ gfm: true });
  const tokens = marked.lexer(markdown);
  const titleToken = tokens.find((t) => t.type === "heading" && t.depth === 1);
  const titleMatch = /^(.*?)\s*\((draft)\s+(v[\d.]+)\)\s*$/i.exec(titleToken?.text ?? "");
  const sections = [];
  const intro = [];
  let current = null;
  for (const token of tokens) {
    if (token === titleToken) continue;
    if (token.type === "heading" && token.depth === 2) {
      const m = /^(\d+[a-z]?)\.\s+(.*)$/.exec(token.text);
      current = { number: m ? m[1] : "", title: m ? m[2] : token.text, tokens: [] };
      sections.push(current);
      continue;
    }
    (current ? current.tokens : intro).push(token);
  }
  return {
    title: titleMatch ? titleMatch[1] : (titleToken?.text ?? ""),
    status: titleMatch ? titleMatch[2] : null,
    version: titleMatch ? titleMatch[3] : null,
    intro,
    sections,
    links: tokens.links ?? {},
  };
}

// Replace text outside tags and outside <a>, <code> and <pre>.
function linkSections(html, { here, others }) {
  let skip = 0;
  return html
    .split(/(<[^>]+>)/)
    .map((part) => {
      if (part.startsWith("<")) {
        if (/^<(a|code|pre)\b/i.test(part)) skip += 1;
        else if (/^<\/(a|code|pre)>/i.test(part)) skip = Math.max(0, skip - 1);
        return part;
      }
      if (skip) return part;
      return part.replace(/\b(?:(brief|ledger) spec, )?([Ss]ection) (\d+[a-z]?)\b/g, (match, which, word, number) => {
        const target = which ? others[which] : here;
        if (!target || !target.sections.has(number)) return match;
        const href = `${target.route === here.route ? "" : target.route}#${sectionId(number)}`;
        if (which) return `${which} spec, <a class="link" href="${href}">${word} ${number}</a>`;
        return `<a class="link" href="${href}">${word} ${number}</a>`;
      });
    })
    .join("");
}

export function renderSpec({ file, spec, all }) {
  const self = specPages[file];
  const marked = new Marked({ gfm: true });
  let tableCount = 0;
  let currentSectionTitle = "";
  const renderer = {
    link({ href, title, tokens }) {
      const text = this.parser.parseInline(tokens);
      let target = href;
      const local = specPages[href?.replace(/^\.\//, "")];
      if (local) target = local.route;
      const external = /^https?:\/\//.test(target);
      return `<a class="link" href="${esc(target)}"${title ? ` title="${esc(title)}"` : ""}${external ? ' rel="noopener"' : ""}>${text}</a>`;
    },
    heading({ tokens, depth }) {
      const text = this.parser.parseInline(tokens);
      const tag = `h${Math.min(depth + 0, 6)}`;
      return `<${tag} class="spec-h${depth}">${text}</${tag}>\n`;
    },
    table(token) {
      tableCount += 1;
      const head = token.header.map((cell) => this.parser.parseInline(cell.tokens));
      const rows = token.rows
        .map(
          (row) =>
            `<tr>${row
              .map((cell, i) => `<td data-label="${esc(head[i].replace(/<[^>]+>/g, ""))}">${this.parser.parseInline(cell.tokens)}</td>`)
              .join("")}</tr>`,
        )
        .join("\n");
      return `<figure class="spec-table">
<figcaption><span class="t-mono-small table-number">Table ${tableCount}</span> <span class="t-ui-strong">${esc(currentSectionTitle)}</span></figcaption>
<div class="table-scroll"><table>
<thead><tr>${head.map((h) => `<th scope="col">${h}</th>`).join("")}</tr></thead>
<tbody>
${rows}
</tbody>
</table></div>
</figure>\n`;
    },
    code({ text, lang }) {
      return `<pre class="code-block" tabindex="0"${lang ? ` data-lang="${esc(lang)}"` : ""}><code>${esc(text)}</code></pre>\n`;
    },
  };
  marked.use({ renderer });

  const parse = (tokens) => {
    const list = Object.assign([...tokens], { links: spec.links });
    return marked.parser(list);
  };
  const ctx = {
    here: { route: self.route, sections: new Set(spec.sections.map((s) => s.number)) },
    others: Object.fromEntries(
      Object.entries(all).map(([f, s]) => [specPages[f].short, { route: specPages[f].route, sections: new Set(s.sections.map((x) => x.number)) }]),
    ),
  };

  // Status line: "Status: draft, 2026-11-30. Not published. Companion ..."
  let statusHtml = "";
  let companionHtml = "";
  const introTokens = spec.intro.filter((t) => t.type !== "space");
  const first = introTokens[0];
  const statusMatch = first?.type === "paragraph" ? /^Status: (\w+), (\d{4}-\d{2}-\d{2})\. (.*?\.) (Companion.*)$/s.exec(first.raw.trim()) : null;
  if (statusMatch) {
    introTokens.shift();
    const [, state, date, status, companion] = statusMatch;
    const companionInline = marked.parseInline(companion);
    statusHtml = `<div class="status-line">
  <span class="chip chip-draft">${esc(state[0].toUpperCase() + state.slice(1))}</span>
  ${spec.version ? `<span class="chip chip-version">${esc(spec.version)}</span>` : ""}
  <span class="t-mono-small">${esc(date)}</span>
  <span class="t-ui text-secondary">${esc(status)}</span>
</div>`;
    companionHtml = `<p class="t-ui text-secondary companion">${linkSections(companionInline, ctx)}</p>`;
  }

  currentSectionTitle = "";
  const introHtml = linkSections(parse(introTokens), ctx);
  const sectionsHtml = spec.sections
    .map((section) => {
      currentSectionTitle = section.title;
      const id = section.number ? sectionId(section.number) : `section-${section.title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
      return `<section class="spec-section" aria-labelledby="${id}">
${sectionHeading(section.number, section.title, id)}
<div class="section-body"><div class="margin-col"></div><div class="reading-col spec-prose">
${linkSections(parse(section.tokens), ctx)}
</div></div>
</section>`;
    })
    .join("\n");

  return `
<div class="title-block">
  <div class="margin-col">
    <p class="t-label text-secondary">Specification</p>
    <p class="t-mono-small text-secondary">${esc(file)}</p>
  </div>
  <div class="reading-col">
    <div class="title-status">
      ${statusHtml}
      <h1 class="t-h1">${esc(spec.title)}</h1>
      ${companionHtml}
    </div>
    <div class="spec-prose intro" data-verbatim="spec">
${introHtml}
    </div>
  </div>
</div>
<div class="spec-body" data-verbatim="spec">
${sectionsHtml}
</div>`;
}
