// The player-facing change log (public/changes.json) and the version (AGENTS.md → Versions).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const log = JSON.parse(readFileSync(new URL("public/changes.json", root), "utf8"));
const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const parse = (v) => v.split(".").map(Number);
const cmp = (a, b) => { const x = parse(a), y = parse(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; };
// Words that mean a technical detail slipped in. Players don't need these.
const TECHNICAL = /\b(api|endpoint|migration|d1|durable object|worker|sql|websocket|refactor|typescript|npm|ci|pull request|commit|json)\b/i;

test("change log is well formed", () => {
  const vs = log.versions;
  assert.ok(Array.isArray(vs) && vs.length > 0, "has versions");
  vs.forEach((v, i) => {
    assert.match(v.version, SEMVER, `${v.version}: MAJOR.MINOR.PATCH`);
    assert.match(v.date, /^\d{4}-\d{2}-\d{2}$/, `${v.version}: date YYYY-MM-DD`);
    assert.ok(Array.isArray(v.changes) && v.changes.length > 0, `${v.version}: at least one change`);
    for (const c of v.changes) {
      assert.ok(["new", "improved", "fixed"].includes(c.type), `${v.version}: type is new, improved or fixed (${c.type})`);
      assert.ok(typeof c.text === "string" && c.text.length >= 10 && c.text.length <= 300, `${v.version}: 10–300 characters`);
      assert.doesNotMatch(c.text, TECHNICAL, `${v.version}: no technical details ("${c.text}")`);
    }
    if (i > 0) {
      assert.ok(cmp(vs[i - 1].version, v.version) > 0, `newest first: ${vs[i - 1].version} > ${v.version}`);
      assert.ok(vs[i - 1].date >= v.date, `dates newest first: ${vs[i - 1].version} ${vs[i - 1].date} ≥ ${v.version} ${v.date}`);
    }
  });
  assert.equal(new Set(vs.map((v) => v.version)).size, vs.length, "no version twice");
});

test("package.json has the site's version", () => {
  assert.equal(pkg.version, log.versions[0].version, "package.json version = newest change log entry");
});
