// Page shell and shared components, as HTML strings.
import { nav, site } from "./content.mjs";

export const esc = (value) =>
  String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

// Glyphs are aria-hidden and drawn in currentColor; the word beside each carries the meaning.
export const icons = {
  external:
    '<svg class="icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M6 3h7v7M13 3 4 12" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>',
  chevron:
    '<svg class="icon chevron" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="m6 3 5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>',
  person:
    '<svg class="glyph" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" focusable="false"><circle cx="6" cy="6" r="4.5" fill="currentColor"/></svg>',
  personMark:
    '<svg class="glyph glyph-8" viewBox="0 0 8 8" width="8" height="8" aria-hidden="true" focusable="false"><circle cx="4" cy="4" r="3.5" fill="currentColor"/></svg>',
  agent:
    '<svg class="glyph" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" focusable="false"><rect x="1.5" y="1.5" width="9" height="9" fill="none" stroke="currentColor" stroke-width="1.5"/><circle cx="6" cy="6" r="1.5" fill="currentColor"/></svg>',
  hatch:
    '<svg class="glyph" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" focusable="false"><rect x="0.5" y="0.5" width="11" height="11" fill="none" stroke="currentColor"/><path d="M0 9 9 0M3 12 12 3M0 4 4 0M8 12l4-4" stroke="currentColor"/></svg>',
  copy:
    '<svg class="glyph" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" focusable="false"><rect x="3.5" y="3.5" width="7" height="7" fill="none" stroke="currentColor"/><path d="M1.5 8.5v-7h7" fill="none" stroke="currentColor"/></svg>',
};

export const lockup = (variant = "brand") =>
  `<span class="lockup lockup-${variant}"><span class="lockup-bar" aria-hidden="true"></span><span class="lockup-word" aria-hidden="true">${esc(site.lockup)}</span><span class="sr-only">${esc(site.name)}</span></span>`;

export const externalLink = (href, label, className = "link") =>
  `<a class="${className}" href="${esc(href)}" rel="noopener">${esc(label)}${icons.external}<span class="sr-only"> (external site)</span></a>`;

export const sampleChip = (surface = "page") =>
  `<span class="chip chip-sample chip-${surface}">${icons.hatch}<span>Sample data</span></span>`;

// `accent: false` drops the orange bar where a page keeps orange for the record alone (brief page).
export const sectionHeading = (number, title, id, { tag = "h2", margin = "", accent = true } = {}) => `
<div class="section-heading">
  <div class="margin-col"><span class="section-number">${esc(number)}</span>${margin}</div>
  <div class="heading-row">${accent ? '<span class="accent-bar" aria-hidden="true"></span>' : ""}<${tag} id="${esc(id)}">${esc(title)}</${tag}></div>
</div>`;

const header = (active, path) => `
<a class="skip-link" href="#main">Skip to content</a>
<header class="site-header">
  <div class="bar">
    <a class="home-link" href="/">${lockup("brand")}</a>
    <button class="menu-button" type="button" aria-expanded="false" aria-controls="site-nav" hidden>Menu</button>
    <nav id="site-nav" class="site-nav" aria-label="Site">
      <ul>
        ${nav
          .map(
            (item) =>
              `<li><a class="nav-item${item.key === active ? " is-active" : ""}" href="${esc(path === "/" && item.key === "ledger" ? "#public-ledger" : item.href)}"${item.key === active ? ' aria-current="page"' : ""}>${esc(item.label)}</a></li>`,
          )
          .join("\n        ")}
      </ul>
    </nav>
  </div>
</header>`;

const footer = ({ specVersion, lastChanged }) => `
<footer class="site-footer">
  <div class="footer-content">
    <a class="home-link" href="/">${lockup("mono")}</a>
    <div class="footer-text">
      <p class="t-ui planned-line">${esc(site.plannedCompanyLine)}</p>
      <p class="t-ui contact-line">
        <a class="link-quiet" href="${esc(site.contact.web)}">${esc(site.contact.org)}</a><span aria-hidden="true">·</span>
        <span>${esc(site.contact.address)}</span><span aria-hidden="true">·</span>
        <a class="link-quiet" href="mailto:${esc(site.contact.email)}">${esc(site.contact.email)}</a>
      </p>
      <p class="t-ui"><a class="link" href="${esc(site.contact.inquiry)}">Ask about the method or a ledger entry${icons.external}</a></p>
      <p class="t-ui social-line"><span>${esc(site.name)}:</span>${site.social.map((s) => externalLink(s.href, s.label, "link link-ui")).join("")}</p>
      <p class="t-mono-small meta-line"><span>${esc(site.legal)}</span><span>Specification <span class="version">${esc(specVersion)}</span></span><span>Last changed ${esc(lastChanged)}</span></p>
    </div>
  </div>
</footer>`;

// The menu button only appears when this script runs; without it the nav stays open.
const menuScript = `<script>
(() => {
  const button = document.querySelector(".menu-button");
  const nav = document.getElementById("site-nav");
  if (!button || !nav) return;
  button.hidden = false;
  document.documentElement.classList.add("has-menu");
  const setMenu = (open) => {
    button.setAttribute("aria-expanded", String(open));
    button.textContent = open ? "Close" : "Menu";
    nav.classList.toggle("is-open", open);
  };
  button.addEventListener("click", () => setMenu(button.getAttribute("aria-expanded") !== "true"));
  nav.addEventListener("click", (event) => {
    if (event.target.closest("a")) setMenu(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && button.getAttribute("aria-expanded") === "true") {
      setMenu(false);
      button.focus();
    }
  });
})();
</script>`;

// Google Analytics 4 behind a consent banner, on production builds only (VERCEL_ENV is Vercel's own; a local or CI build leaves it unset and
// carries neither). Nothing loads and no cookie is set until the visitor accepts; Decline loads nothing; the choice is stored locally and recorded separately from inquiries.
// The loader is added by the inline script, not by a <script src> tag, and scripts/check-dist.mjs allows this exact snippet and nothing else.
export const consentKey = "nativeagentic-analytics-consent-v1";
export const analyticsSnippet = (id) => `<section class="consent-banner" data-consent-banner aria-labelledby="consent-title" hidden>
  <p class="t-ui consent-text" id="consent-title">May we use Google Analytics cookies to see which pages people read? We save your choice separately from inquiries. You can change it anytime.</p>
  <div class="consent-actions">
    <button type="button" class="button button-primary" data-consent="granted">Accept</button>
    <button type="button" class="button button-primary" data-consent="denied">Decline</button>
  </div>
</section>
<button type="button" class="t-ui cookie-settings" data-cookie-settings hidden>Cookie settings</button>
<script>
(() => {
  const banner = document.querySelector("[data-consent-banner]");
  const settings = document.querySelector("[data-cookie-settings]");
  const decline = banner.querySelector('[data-consent="denied"]');
  const key = "${consentKey}";
  const prefix = key + ":event:";
  const read = () => { try { return localStorage.getItem(key); } catch { return null; } };

  async function deliver(name, body) {
    // Preview and local traffic never goes to the production collector.
    const endpoint = location.protocol === "https:" && location.hostname.startsWith("www.")
      ? "https://www.northcastleventures.com/api/analytics-consent" : "/api/analytics-consent";
    try {
      const response = await fetch(endpoint, {
        method: "POST", credentials: "omit", referrerPolicy: "strict-origin", redirect: "error",
        headers: { "content-type": "application/json" }, body, keepalive: true,
      });
      if (response.status === 204) localStorage.removeItem(name);
    } catch { /* Leave the event for the next visit or reconnect. */ }
  }

  function retry() {
    try {
      for (const name of Object.keys(localStorage).filter(k => k.startsWith(prefix))) {
        const body = localStorage.getItem(name);
        if (body) void deliver(name, body);
      }
    } catch { /* Storage is optional. */ }
  }

  function record(site, decision) {
    const eventId = crypto.randomUUID();
    const body = JSON.stringify({ eventId, site, decision, version: "ga4-v1" });
    try { localStorage.setItem(prefix + eventId, body); } catch { /* Still attempt delivery. */ }
    void deliver(prefix + eventId, body);
  }

  function clearGoogleCookies() {
    for (const cookie of document.cookie.split(";")) {
      const name = cookie.trim().split("=")[0];
      if (!/^_ga(?:_[a-zA-Z0-9_-]+)?$/.test(name)) continue;
      for (const domain of ["", location.hostname, location.hostname.replace(/^www\./, "")]) {
        document.cookie = name + "=; Max-Age=0; Path=/" + (domain ? "; Domain=" + domain : "");
      }
    }
  }

  const load = () => {
    if (document.getElementById("ga4-loader")) return;
    window.dataLayer = window.dataLayer || [];
    window.gtag = function gtag() { window.dataLayer.push(arguments); };
    window.gtag("js", new Date());
    window.gtag("config", "${esc(id)}");
    const loader = document.createElement("script");
    loader.id = "ga4-loader";
    loader.async = true;
    loader.src = "https://www.googletagmanager.com/gtag/js?id=${esc(id)}";
    document.head.append(loader);
  };
  let current;
  const apply = value => {
    current = value;
    banner.hidden = value === "granted" || value === "denied";
    settings.hidden = !banner.hidden;
    decline.textContent = value === "granted" ? "Withdraw" : "Decline";
    window["ga-disable-${esc(id)}"] = value !== "granted";
    if (value === "granted") load();
    else {
      try { clearGoogleCookies(); } catch { /* Cookie access may be blocked. */ }
    }
  };
  apply(read());
  retry();
  window.addEventListener("online", retry);
  window.addEventListener("storage", event => {
    if (!event.key || event.key === key) apply(read());
  });
  window.addEventListener("pageshow", event => {
    if (event.persisted) apply(read());
  });
  settings.addEventListener("click", () => {
    settings.hidden = true;
    banner.hidden = false;
    banner.querySelector("button").focus();
  });
  banner.addEventListener("click", event => {
    const button = event.target.closest("[data-consent]");
    if (!button) return;
    const value = button.dataset.consent === "granted" ? "granted" : "denied";
    const decision = current === "granted" && value === "denied" ? "withdrawn" : value;
    try { localStorage.setItem(key, value); } catch {}
    apply(value);
    record("native-agentic", decision);
  });
})();
</script>`;

const analytics = () => (process.env.VERCEL_ENV === "production" && site.gaMeasurementId ? analyticsSnippet(site.gaMeasurementId) : "");

const card = `${site.origin}/share.png`;
const imageDescription = "Native Agentic. A person and an agent work under the same rules. The record shows who acted.";

const discovery = (path, title, description) => {
  const data = {
    "@context": "https://schema.org",
    "@type": path === "/ledger/briefs" ? "CollectionPage" : "WebPage",
    url: site.origin + path, name: title, description, image: card, inLanguage: "en",
    isPartOf: { "@type": "WebSite", name: site.name, url: `${site.origin}/` },
  };
  return `<script type="application/ld+json">${JSON.stringify(data).replaceAll("<", "\\u003c")}</script>`;
};

export const page = ({ path, title, description, active, body, scripts = "", meta, noindex = false }) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${noindex ? '<meta name="robots" content="noindex">\n' : `<link rel="canonical" href="${esc(site.origin + path)}">\n`}<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:type" content="website">
<meta property="og:url" content="${esc(site.origin + path)}">
<meta property="og:site_name" content="${esc(site.name)}">
<meta property="og:image" content="${card}">
<meta property="og:image:alt" content="${esc(imageDescription)}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:type" content="image/png">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(description)}">
<meta name="twitter:image" content="${card}">
<meta name="twitter:image:alt" content="${esc(imageDescription)}">
${noindex ? "" : discovery(path, title, description)}
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="preload" href="/fonts/source-serif-4-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/styles/site.css">
</head>
<body>
${header(active, path)}
<main id="main" tabindex="-1">
${body}
</main>
${footer(meta)}
${menuScript}
${scripts}
${analytics()}
</body>
</html>
`;
