// The controlled-wording rules, moved unchanged from scripts/check-copy.mjs.
// Their source is AGENTS.md ("What Native Agentic is", "Banned words in copy" and
// "Facts to use, never placeholders"). Do not add, remove or reword a rule here
// without changing AGENTS.md first.

// Carried verbatim wherever the company is named.
export const PLANNED_LINE = "Native Agentic is a planned company, not yet formed. Inquiries route to North Castle Ventures.";
// Carried wherever TruCast is named.
export const TRUCAST_LINE = "TruCast is a related party of North Castle Ventures.";

// Banned words, "LLC" after Native Agentic, and names AGENTS.md keeps off the site.
export const BANNED = [
  /\bcertified\b/i,
  /\bturnkey\b/i,
  /\bzero[- ]risk\b/i,
  /\balways[- ]available\b/i,
  /\bdata cent(er|re)s?\b/i,
  /\bguaranteed\b/i,
  /\bimmutable\b/i,
  /\btamper[- ]?proof\b/i,
  /\bSOC ?2\b/i,
  /\bISO ?27001\b/i,
  /Native Agentic,? (LLC|L\.L\.C\.|Inc\.?)/,
  /\bTendSquare\b/i,
  /\bNate\b/,
  /\bVerdocs\b/i,
];

// Placeholder text: lorem, TODO, TBD, example.com, an @nativeagentic.com address,
// bracketed capitals such as [PRICE] (but not a Markdown link such as [PRICE](#price)).
export const PLACEHOLDERS = [
  /\blorem\b/i,
  /\bipsum\b/i,
  /\bTODO\b/,
  /\bTBD\b/,
  /\bFIXME\b/,
  /\bXXX\b/,
  /example\.com/i,
  /@nativeagentic\.com/i,
  /\[[A-Z][A-Z0-9 _-]{2,}\](?!\()/,
];
