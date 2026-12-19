import { test } from "node:test";
import assert from "node:assert/strict";
import { isDemoModeSession, selectDemoSeed } from "../src/lib/demo-mode.ts";

test("shows seeded multisig proposals only in demo mode (#404)", () => {
  assert.equal(isDemoModeSession(null, undefined, ""), true);
  assert.equal(isDemoModeSession("merchant-123", undefined, ""), false);
  assert.equal(isDemoModeSession("merchant-123", "true", ""), true);
  assert.equal(isDemoModeSession("merchant-123", "true", "?demo=false"), false);

  const seed = [{ id: "prop_1", title: "Demo Proposal" }];
  assert.deepEqual(selectDemoSeed(true, seed), seed);
  assert.deepEqual(selectDemoSeed(false, seed), []);
});
