// Players' own ntfy servers, with an optional access token kept encrypted (RULES.md §13).
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeWorld } from "./support/fakes.mjs";

const ok = (c, msg) => assert.ok(c, msg);
const KEY = "test-ntfy-key-0123456789abcdefghijklmnop";

test("own ntfy server: address checks, encrypted token, where alerts go", async (t) => {
  const w = await fakeWorld();
  t.after(w.restore);
  w.env.NTFY_KEY = KEY;
  const { call, pushes, sql, settle } = w;
  const kaye = await w.player("Kaye", { ntfy_topic: "kaye-alerts" });
  await w.player("Mark");
  const save = (body) => call("Kaye", "POST", "/api/me/preferences", body);

  // Addresses
  let r = await call("Kaye", "GET", "/api/me");
  ok(r[1].player.ntfyServer === "" && r[1].player.ntfyHasToken === false, "default: ntfy.sh, no token");
  for (const bad of ["http://ntfy.example.com", "https://localhost", "https://192.168.1.5", "https://10.0.0.2:8080", "https://ntfy.home",
    "https://me:pw@ntfy.example.com", "https://ntfy.example.com/?x=1", "not a url at all"]) {
    r = await save({ ntfyServer: bad });
    ok(r[0] === 400, `rejected: ${bad} (${r[1].error})`);
  }
  r = await save({ ntfyServer: "ntfy.example.com/" });
  ok(r[0] === 200 && r[1].player.ntfyServer === "https://ntfy.example.com", "https:// added, trailing slash dropped");
  r = await save({ ntfyServer: "https://example.com/ntfy" });
  ok(r[1].player.ntfyServer === "https://example.com/ntfy", "a server under a path");
  r = await save({ ntfyServer: "https://ntfy.sh" });
  ok(r[1].player.ntfyServer === "", "ntfy.sh is the default");

  // Token: saved encrypted, never sent back
  r = await save({ ntfyServer: "https://ntfy.example.com", ntfyToken: "tk_secret123" });
  ok(r[0] === 200 && r[1].player.ntfyHasToken === true && !JSON.stringify(r[1]).includes("tk_secret123"), "token saved; not in the response");
  const stored = sql.prepare("SELECT ntfy_token_enc FROM players WHERE id = ?").get(kaye).ntfy_token_enc;
  ok(stored.startsWith("v1.") && !stored.includes("tk_secret"), "stored encrypted");
  r = await save({ ntfyToken: "has a space" });
  ok(r[0] === 400, "bad token rejected");

  // The test push and real alerts go to the own server, with the token
  pushes.length = 0;
  r = await call("Kaye", "POST", "/api/me/ntfy/test", {});
  ok(r[0] === 200 && pushes[0].url === "https://ntfy.example.com/kaye-alerts" && pushes[0].headers.Authorization === "Bearer tk_secret123", "test push: own server, Bearer token");
  r = await call("Kaye", "POST", "/api/games", { name: "Server Game", map: 3, minPlayers: 2, maxPlayers: 3 });
  pushes.length = 0;
  await call("Mark", "POST", `/api/games/${r[1].game.id}/join`); await settle();
  ok(pushes.some((p) => p.url === "https://ntfy.example.com/kaye-alerts" && p.headers.Authorization === "Bearer tk_secret123" && /Mark joined/.test(p.body)), "join alert: own server, Bearer token");
  ok(!pushes.some((p) => p.url.startsWith("https://ntfy.sh/")), "nothing to ntfy.sh");

  // Saving the same server keeps the token; a new server forgets it; null removes it
  r = await save({ ntfyServer: "https://ntfy.example.com/" });
  ok(r[1].player.ntfyHasToken === true, "same server: token kept");
  r = await save({ ntfyServer: "https://push.example.org" });
  ok(r[1].player.ntfyHasToken === false, "new server: the old server's token is forgotten");
  r = await save({ ntfyServer: "https://push.example.org", ntfyToken: "tk_two" });
  ok(r[1].player.ntfyHasToken === true, "new token with the new server");
  r = await save({ ntfyToken: null });
  ok(r[1].player.ntfyHasToken === false, "token removed");

  // Without the NTFY_KEY secret: no tokens saved, and a saved one isn't used
  await save({ ntfyToken: "tk_three" });
  delete w.env.NTFY_KEY;
  r = await save({ ntfyToken: "tk_four" });
  ok(r[0] === 503, "no NTFY_KEY: can't save a token");
  sql.prepare("UPDATE players SET ntfy_test_at = NULL WHERE id = ?").run(kaye);
  pushes.length = 0;
  r = await call("Kaye", "POST", "/api/me/ntfy/test", {});
  ok(r[0] === 502 && /access token can't be used/.test(r[1].error) && pushes.length === 0, "no NTFY_KEY: the saved token isn't sent anywhere");
});

test("ntfy failures are noticed, retried once, and shown to the player", async (t) => {
  const w = await fakeWorld();
  t.after(w.restore);
  const { call, pushes, ntfyReplies, settle, sql } = w;
  const kaye = await w.player("Kaye", { ntfy_topic: "kaye-alerts" });
  await w.player("Mark", { ntfy_topic: "mark-alerts" });
  const g = (await call("Kaye", "POST", "/api/games", { name: "Busy Day", map: 3, minPlayers: 2, maxPlayers: 2 }))[1].game.id;
  const me = async () => (await call("Kaye", "GET", "/api/me"))[1].player;
  const row = () => sql.prepare("SELECT ntfy_last_ok_at, ntfy_last_error, ntfy_last_error_at FROM players WHERE id = ?").get(kaye);

  // A 429 then success: retried once, delivered, no problem shown.
  ntfyReplies.push(429);
  pushes.length = 0;
  await call("Mark", "POST", `/api/games/${g}/join`); await settle();
  const toKaye = () => pushes.filter((p) => p.url.endsWith("/kaye-alerts"));
  // (Mark filling the second seat also starts the game, so Kaye gets the join alert, then the start alert.)
  ok(toKaye().length === 3 && /Mark joined/.test(toKaye()[0].body) && toKaye()[0].body === toKaye()[1].body, "429 → the same alert retried once");
  ok(row().ntfy_last_ok_at && !row().ntfy_last_error, "delivered");
  ok((await me()).ntfyProblem === null, "nothing to show");

  // Refused twice: recorded, shown on the preferences page, not counted as delivered.
  ntfyReplies.push(429, 429);
  pushes.length = 0;
  let r = await call("Kaye", "POST", "/api/me/ntfy/test", {});
  ok(r[0] === 502 && /didn't go through: ntfy\.sh is limiting messages.*\(HTTP 429\)/.test(r[1].error), `test reports it: ${r[1].error}`);
  ok(toKaye().length === 2, "tried twice");
  let p = await me();
  ok(p.ntfyProblem && /\(HTTP 429\)/.test(p.ntfyProblem.reason) && p.ntfyProblem.at, "the problem is on the player");

  // 403 isn't retried; no answer at all is.
  ntfyReplies.push(403);
  pushes.length = 0;
  sql.prepare("UPDATE players SET ntfy_test_at = NULL WHERE id = ?").run(kaye);
  r = await call("Kaye", "POST", "/api/me/ntfy/test", {});
  ok(r[0] === 502 && /needs an access token/.test(r[1].error) && toKaye().length === 1, "403: not retried, says a token is needed");
  ntfyReplies.push(0, 0);
  pushes.length = 0;
  sql.prepare("UPDATE players SET ntfy_test_at = NULL WHERE id = ?").run(kaye);
  r = await call("Kaye", "POST", "/api/me/ntfy/test", {});
  ok(r[0] === 502 && /couldn't reach ntfy\.sh/.test(r[1].error) && toKaye().length === 2, "no answer: retried, then reported");

  // A later success clears it; so does changing the ntfy settings.
  sql.prepare("UPDATE players SET ntfy_test_at = NULL WHERE id = ?").run(kaye);
  r = await call("Kaye", "POST", "/api/me/ntfy/test", {});
  ok(r[0] === 200 && (await me()).ntfyProblem === null, "a working test clears the note");
  ntfyReplies.push(500, 500);
  sql.prepare("UPDATE players SET ntfy_test_at = NULL WHERE id = ?").run(kaye);
  await call("Kaye", "POST", "/api/me/ntfy/test", {});
  ok((await me()).ntfyProblem !== null, "failing again");
  r = await call("Kaye", "POST", "/api/me/preferences", { ntfyTopic: "kaye-new-topic" });
  ok(r[1].player.ntfyProblem === null, "a new topic starts with a clean slate");
});
