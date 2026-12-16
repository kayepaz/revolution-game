// Deleting your account (RULES.md §2.6): confirmed by an emailed code; the player leaves everything,
// their messages and personal data go, and they become "Deleted player <id>" everywhere, freeing the name.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeWorld } from "./support/fakes.mjs";

test("deleting an account", async (t) => {
  const w = await fakeWorld();
  t.after(w.restore);
  const { call, sql, settle, emails } = w;
  const ok = (c, msg) => assert.ok(c, msg);
  await w.player("Kaye", { is_admin: 1 }); await w.player("Mark");
  const ann = await w.player("Ann", { ntfy_topic: "ann-topic" });
  await w.player("Bob");

  // A game in progress (Kaye, Mark, Ann), a lobby Ann made, and a lobby Ann joined.
  let r = await call("Kaye", "POST", "/api/games", { name: "Three way", map: 3, minPlayers: 3, maxPlayers: 3 });
  const g = r[1].game.id;
  await call("Mark", "POST", `/api/games/${g}/join`); await call("Ann", "POST", `/api/games/${g}/join`); await settle();
  ok((await call("Kaye", "GET", `/api/games/${g}/board`))[1].stage, "game started");
  r = await call("Ann", "POST", "/api/games", { name: "Ann's lobby", map: 3, minPlayers: 3, maxPlayers: 4 }); const annLobby = r[1].game.id;
  await call("Bob", "POST", `/api/games/${annLobby}/join`);
  r = await call("Bob", "POST", "/api/games", { name: "Bob's lobby", map: 3, minPlayers: 3, maxPlayers: 4 }); const bobLobby = r[1].game.id;
  await call("Ann", "POST", `/api/games/${bobLobby}/join`);
  r = await call("Ann", "POST", "/api/chat/messages", { game: g, body: "hello from Ann" }); ok(r[0] < 300, "Ann chats: " + JSON.stringify(r));

  // The code goes to Ann's email; a wrong code does nothing.
  emails.length = 0;
  r = await call("Ann", "POST", "/api/me/delete", {}); ok(r[0] === 200 && emails.at(-1).to === "ann@example.com" && /DELETE/.test(emails.at(-1).text), "code emailed");
  const code = emails.at(-1).subject.match(/(\d{6})/)[1];
  r = await call("Ann", "POST", "/api/me/delete/verify", { code: code === "000000" ? "111111" : "000000" }); ok(r[0] === 400, "wrong code refused");
  ok(sql.prepare("SELECT deleted_at FROM players WHERE id = ?").get(ann).deleted_at === null, "nothing deleted yet");
  r = await call("Mark", "POST", "/api/me/delete/verify", { code }); ok(r[0] === 400, "someone else can't use Ann's code");
  r = await call("Ann", "POST", "/api/me/delete/verify", { code }); await settle();
  ok(r[0] === 200, "account deleted");

  const row = sql.prepare("SELECT * FROM players WHERE id = ?").get(ann);
  ok(row.name === `Deleted player ${ann}` && row.deleted_at && !row.email.includes("example.com") && row.ntfy_topic === null && row.alert_email_turn === 0, "personal data erased, renamed");
  r = await call("Ann", "GET", "/api/me"); ok(r[0] === 401, "logged out everywhere");
  ok(sql.prepare("SELECT COUNT(*) n FROM sessions WHERE player_id = ?").get(ann).n === 0, "sessions gone");

  const b = (await call("Kaye", "GET", `/api/games/${g}/board`))[1];
  const seat = b.players.find((p) => p.id === ann);
  ok(seat.name === `Deleted player ${ann}` && seat.status === "passive", `resigned and renamed in the game (${seat.name}, ${seat.status})`);
  ok(!sql.prepare("SELECT 1 FROM games WHERE id = ?").get(annLobby), "her lobby is cancelled");
  ok(!sql.prepare("SELECT 1 FROM game_players WHERE game_id = ? AND player_id = ?").get(bobLobby, ann), "she left Bob's lobby");
  const msg = sql.prepare("SELECT body, deleted_at FROM chat_messages WHERE author_id = ?").get(ann);
  ok(msg.body === "" && msg.deleted_at, "her messages are removed");
  r = await call("Kaye", "GET", "/api/players"); ok(!r[1].players.some((p) => p.id === ann), "not in the players list");

  // The name is free again, and "Deleted player" names can't be taken.
  r = await call(null, "POST", "/api/auth/signup", { name: "Ann", email: "ann2@example.com" }); ok(r[0] === 200, "name reusable");
  r = await call("Kaye", "POST", `/api/admin/players/${ann}/rename`, { name: "Ann again" });
  ok(r[0] === 404, "a deleted account can't be renamed back: " + r[0]);
});
