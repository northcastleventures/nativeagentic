import assert from "node:assert/strict";
import { test } from "node:test";
import { home } from "../src/content.mjs";
import { homeBody, ledgerExcerpt, testScript } from "../src/pages.mjs";

test("the definition and all seven questions remain available without a script", () => {
  const html = homeBody();
  assert.ok(html.includes(home.definition.text));
  assert.equal((html.match(/<fieldset>/g) || []).length, 7);
  for (const [i, question] of home.test.questions.entries()) {
    assert.ok(html.includes(question));
    for (const answer of ["Yes", "No", "Unsure"]) {
      assert.ok(html.includes(`name="question-${i}" value="${answer}"`));
    }
  }
  assert.doesNotMatch(html, /<form|type="submit"/);
  assert.doesNotMatch(testScript, /localStorage|sessionStorage|fetch\(|XMLHttpRequest|gtag\(/);
  assert.match(html, /href="\/ledger">Read the ledger/);
  assert.doesNotMatch(html, /Last entry|\d+ events/);
});

test("the excerpt counts every event but links only the most recent action for each published brief", () => {
  // Synthetic cycles, deliberately given out of sequence. The newest one has no records.
  const entry = (brief, event) => ({ record: { brief, event, at: "2027-06-02T00:20:00Z" } });
  const cycles = [
    { cycle: "2027-05", records: [entry("2027-05-001", "pr_opened"), entry("2027-05-001", "merged"),
      entry("2027-05-002", "pr_opened"), entry("2027-05-003", "proposed")] },
    { cycle: "2027-06", records: [] },
    { cycle: "2027-04", records: [entry("2027-04-001", "merged")] },
  ];
  const html = ledgerExcerpt(cycles, ["2027-05-001", "2027-05-002"]);
  assert.match(html, /4 events/);
  assert.match(html, /2 Jun 2027/);
  assert.match(html, /Merged/);
  assert.equal(html.match(/Pull request opened/g)?.length, 1);
  assert.match(html, /href="\/ledger\/briefs\/2027-05-002"/);
  assert.doesNotMatch(html, /2027-05-003|2027-04-001/);
});
