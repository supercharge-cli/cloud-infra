import assert from "node:assert/strict";
import test from "node:test";
import { migrationCanaryTemplate } from "../src/migration-canary.js";

const config = { sessionId: "owner-session-a", templateId: "abc1def2ghi3jkl4mno" };
test("only the exact configured Supercharge session can select a canary", () => {
  assert.equal(migrationCanaryTemplate("supercharge", "owner-session-a", true, config), config.templateId);
  assert.equal(migrationCanaryTemplate("supercharge", "owner-session-b", true, config), undefined);
  assert.equal(migrationCanaryTemplate("xibecode", "owner-session-a", true, config), undefined);
  assert.equal(migrationCanaryTemplate("supercharge", "owner-session-a", false, config), undefined);
});
test("absent or malformed values leave the default template unchanged", () => {
  for (const cfg of [{}, { sessionId: "owner-session-a" }, { ...config, templateId: "/tmp/untrusted" }]) {
    assert.equal(migrationCanaryTemplate("supercharge", "owner-session-a", true, cfg), undefined);
  }
});
