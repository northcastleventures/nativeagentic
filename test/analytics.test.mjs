import assert from "node:assert/strict";
import test from "node:test";
import { analyticsSnippet } from "../src/layout.mjs";

test("the versioned GA4 notice supports withdrawal and anonymous NCV receipts", () => {
  const snippet = analyticsSnippet("G-TEST");
  assert.match(snippet, /data-cookie-settings/);
  assert.match(snippet, /ga-disable-G-TEST/);
  assert.match(snippet, /withdrawn/);
  assert.match(snippet, /credentials: "omit"/);
  assert.match(snippet, /eventId, site, decision, version: "ga4-v1"/);
  assert.match(snippet, /if \(value === "granted"\) load\(\)/);
  assert.doesNotMatch(snippet, /<script src|document\.referrer|location\.href/);
});
