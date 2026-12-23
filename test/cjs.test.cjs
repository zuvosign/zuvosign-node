// The CommonJS build works with require().
const { test } = require("node:test");
const assert = require("node:assert/strict");
const sdk = require("../dist/cjs/index.js");

test("require() gives the same client and helpers", () => {
  assert.equal(typeof sdk.ZuvoSign, "function");
  assert.equal(typeof sdk.verifyWebhook, "function");
  assert.equal(sdk.default, sdk.ZuvoSign);
  assert.throws(() => new sdk.ZuvoSign({ apiKey: "nope" }), sdk.ConfigurationError);
  assert.ok(sdk.OPERATIONS.postEnvelopes);
});
