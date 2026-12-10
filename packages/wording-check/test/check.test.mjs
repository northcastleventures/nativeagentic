import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { BANNED, PLACEHOLDERS, PLANNED_LINE, TRUCAST_LINE, checkHtml, checkText } from "../src/check.mjs";

const rulesOf = (findings) => findings.map((f) => `${f.rule} ${f.pattern ?? ""}`.trim());

// One failing and one passing input per pattern rule, in the order of src/rules.mjs.
const bannedCases = [
  ["A certified process.", "A certification process."],
  ["A turnkey setup.", "A ready setup."],
  ["A zero-risk plan.", "A low-risk plan."],
  ["The service is always available.", "The service is available on weekdays."],
  ["Our data centres.", "Our data store."],
  ["A guaranteed result.", "A guarantee is not offered."],
  ["An immutable record.", "An append-only record."],
  ["A tamperproof log.", "A tamper-evident log."],
  ["SOC2 report.", "SOC 3 report."],
  ["ISO 27001 audit.", "ISO 8601 dates."],
  ["Native Agentic, LLC", "North Castle Ventures LLC"],
  ["TendSquare", "a square"],
  ["Nate", "an innate sense"],
  ["Verdocs", "verbs and docs"],
];
const placeholderCases = [
  ["Lorem dolor.", "Lore of the sea."],
  ["dolor ipsum", "dolor sit"],
  ["TODO: fill in", "to do: fill in"],
  ["Price: TBD", "Price: to be decided"],
  ["FIXME later", "fix me later"],
  ["XXX marks", "XX marks"],
  ["see example.com", "see northcastleventures.com"],
  ["mail info@nativeagentic.com", "mail info@northcastleventures.com"],
  ["Costs [PRICE] a month", "See [PRICE](#price)"],
];

test("there is one case per pattern rule", () => {
  assert.equal(bannedCases.length, BANNED.length);
  assert.equal(placeholderCases.length, PLACEHOLDERS.length);
});

describe("banned rules", () => {
  BANNED.forEach((pattern, i) => {
    const [fail, pass] = bannedCases[i];
    test(`${pattern}`, () => {
      assert.deepEqual(rulesOf(checkText(fail)), [`banned ${pattern}`]);
      assert.deepEqual(checkText(pass), []);
    });
  });
});

describe("placeholder rules", () => {
  PLACEHOLDERS.forEach((pattern, i) => {
    const [fail, pass] = placeholderCases[i];
    test(`${pattern}`, () => {
      assert.deepEqual(rulesOf(checkText(fail)), [`placeholder ${pattern}`]);
      assert.deepEqual(checkText(pass), []);
    });
  });
});

describe("findings", () => {
  test("carry rule, match and line", () => {
    assert.deepEqual(checkText("fine\nA certified process."), [
      { rule: "banned", match: "certified", line: 2, pattern: String(BANNED[0]) },
    ]);
  });
  test("pages report banned words once per rule, with the line", () => {
    const findings = checkHtml(`<html>\n<body>\n<p>certified, certified</p>\n</body></html>`);
    assert.deepEqual(findings, [{ rule: "banned", match: "certified", line: 3, pattern: String(BANNED[0]) }]);
  });
});

describe("planned-company line", () => {
  test("a page naming Native Agentic without the line fails", () => {
    const findings = checkHtml("<p>Native Agentic writes specifications.</p>");
    assert.deepEqual(findings, [{ rule: "planned-company-line", match: "Native Agentic", line: 1 }]);
  });
  test("a page carrying the line passes", () => {
    assert.deepEqual(checkHtml(`<p>Native Agentic writes specifications.</p><footer><p>${PLANNED_LINE}</p></footer>`), []);
  });
});

describe("related-party line", () => {
  test("a page naming TruCast without the line fails", () => {
    assert.deepEqual(rulesOf(checkHtml("<p>TruCast</p>")), ["related-party-line"]);
  });
  test("a page carrying the line passes", () => {
    assert.deepEqual(checkHtml(`<p>${TRUCAST_LINE}</p>`), []);
  });
});

describe("one-word spelling", () => {
  test("in text, the one-word spelling fails and the two-word spelling passes", () => {
    assert.deepEqual(checkText("Welcome to NativeAgentic."), [{ rule: "one-word-spelling", match: "NativeAgentic", line: 1 }]);
    assert.deepEqual(checkText("Welcome to Native Agentic."), []);
  });
  test("lockup exception in text: a line that mentions the lockup may use it", () => {
    assert.deepEqual(checkText('const lockup = "NativeAgentic";'), []);
  });
  test("on a page, the one-word spelling fails outside the lockup, once per occurrence", () => {
    const findings = checkHtml(`<h1>NativeAgentic</h1>\n<p>NativeAgentic</p><p>${PLANNED_LINE}</p>`);
    assert.deepEqual(findings, [
      { rule: "one-word-spelling", match: "NativeAgentic", line: 1 },
      { rule: "one-word-spelling", match: "NativeAgentic", line: 2 },
    ]);
  });
  test("lockup exception on a page: the lockup wordmark passes", () => {
    assert.deepEqual(checkHtml('<a class="lockup"><span class="lockup-word" aria-hidden="true">NativeAgentic</span></a>'), []);
  });
});

describe("verbatim-spec exception", () => {
  const spec = '<div class="spec" data-verbatim="spec"><div><p>prev_hash: [HASH]</p></div></div>';
  test("placeholders inside data-verbatim=\"spec\" are skipped", () => {
    assert.deepEqual(checkHtml(`<main>${spec}</main>`), []);
  });
  test("the same placeholder outside the region fails", () => {
    assert.deepEqual(rulesOf(checkHtml(`<main>${spec}<p>[HASH]</p></main>`)), [`placeholder ${PLACEHOLDERS[8]}`]);
  });
  test("banned words inside the region still fail", () => {
    assert.deepEqual(rulesOf(checkHtml('<div data-verbatim="spec"><p>immutable</p></div>')), [`banned ${BANNED[6]}`]);
  });
});

describe("attributes people read", () => {
  for (const attr of ["alt", "title", "aria-label", "content"]) {
    test(attr, () => {
      assert.deepEqual(rulesOf(checkHtml(`<x ${attr}="a turnkey setup"></x>`)), [`banned ${BANNED[1]}`]);
    });
  }
  test("other attributes and scripts are not read", () => {
    assert.deepEqual(checkHtml('<a href="/turnkey" data-x="certified">ok</a><script>"guaranteed"</script>'), []);
  });
});

describe("bin/wording-check.mjs", () => {
  const bin = fileURLToPath(new URL("../bin/wording-check.mjs", import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [bin, ...args], { encoding: "utf8" });
  const dir = mkdtempSync(join(tmpdir(), "wording-check-"));
  writeFileSync(join(dir, "clean.md"), "Native Agentic is a public phrase.\n");
  writeFileSync(join(dir, "page.html"), `<p>A turnkey setup.</p>\n<p>${PLANNED_LINE}</p>\n`);
  writeFileSync(join(dir, "notes.md"), "# Notes\nPrice: TBD\n");

  test("--help prints usage and exits 0", () => {
    const r = run("--help");
    assert.equal(r.status, 0);
    assert.match(r.stdout, /^Usage: wording-check/);
  });
  test("a clean file exits 0 and prints nothing", () => {
    const r = run(join(dir, "clean.md"));
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "");
  });
  test("a folder with findings prints path:line: message and exits 1", () => {
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.deepEqual(r.stdout.trim().split("\n"), [
      `${join(dir, "notes.md")}:2: placeholder /\\bTBD\\b/: "TBD"`,
      `${join(dir, "page.html")}:1: banned word or name /\\bturnkey\\b/i: "turnkey"`,
    ]);
  });
  test("no arguments or a missing path is a usage error", () => {
    assert.equal(run().status, 2);
    assert.equal(run(join(dir, "missing.md")).status, 2);
  });
});
