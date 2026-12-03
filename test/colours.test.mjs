// FR-24: map colour palettes, saved with the account (RULES.md §13.3).
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeWorld } from "./support/fakes.mjs";

const ok = (c, msg) => assert.ok(c, msg);

test("map colours: palette and patterns are saved with the account", async (t) => {
  const w = await fakeWorld();
  t.after(w.restore);
  await w.player("Kaye"); await w.player("Mark");
  let r = await w.call("Kaye", "GET", "/api/me");
  ok(r[1].player.palette === "default" && r[1].player.patterns === false, "everyone starts with Default, no patterns");
  r = await w.call("Kaye", "POST", "/api/me/preferences", { palette: "deuteranopia" });
  ok(r[0] === 200 && r[1].player.palette === "deuteranopia" && r[1].player.patterns === false, "palette saved");
  r = await w.call("Kaye", "POST", "/api/me/preferences", { patterns: true });
  ok(r[1].player.palette === "deuteranopia" && r[1].player.patterns === true, "patterns saved, palette kept");
  r = await w.call("Kaye", "GET", "/api/me");
  ok(r[1].player.palette === "deuteranopia" && r[1].player.patterns === true, "both persist");
  for (const bad of ["rainbow", 3, null]) {
    r = await w.call("Kaye", "POST", "/api/me/preferences", { palette: bad });
    ok(r[0] === 400, `rejected: ${JSON.stringify(bad)}`);
  }
  for (const p of ["protanopia", "tritanopia", "mono", "default"]) {
    r = await w.call("Kaye", "POST", "/api/me/preferences", { palette: p });
    ok(r[0] === 200 && r[1].player.palette === p, `${p} accepted`);
  }
  r = await w.call("Mark", "GET", "/api/me");
  ok(r[1].player.palette === "default" && r[1].player.patterns === false, "only changes the player who chose it");
});
