import { test } from "node:test";
import assert from "node:assert/strict";
import { DEMO_PASSWORD, demoPassword, isBlockedDemoLogin, isLocalInstall } from "../src/lib/demo.js";

test("only addresses on this machine count as local", () => {
  assert.equal(isLocalInstall("http://localhost:3000", "http://127.0.0.1:3001"), true);
  assert.equal(isLocalInstall("http://[::1]:3000", "http://pay.localhost"), true);
  for (const url of ["https://pay.example.com", "http://192.168.1.5:3000", "http://localhost.example.com", "http://127.0.0.1.example.com", "not a url", ""]) {
    assert.equal(isLocalInstall("http://localhost:3000", url), false, url);
  }
});

test("a local copy may use the published demo password", () => {
  assert.equal(demoPassword(undefined, true), DEMO_PASSWORD);
  assert.equal(demoPassword("", true), DEMO_PASSWORD);
  assert.equal(isBlockedDemoLogin(DEMO_PASSWORD, true), false);
});

test("a public copy refuses the published password and short ones", () => {
  assert.throws(() => demoPassword(undefined, false), /DEMO_PASSWORD/);
  assert.throws(() => demoPassword(DEMO_PASSWORD, false), /DEMO_PASSWORD/);
  assert.throws(() => demoPassword("short", false), /DEMO_PASSWORD/);
  assert.equal(demoPassword("a-long-private-one", false), "a-long-private-one");
  assert.equal(isBlockedDemoLogin(DEMO_PASSWORD, false), true);
  assert.equal(isBlockedDemoLogin("a-long-private-one", false), false);
});
