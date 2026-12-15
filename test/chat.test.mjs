// Chat and messages (RULES.md §13.1): game, system and direct channels, the
// all-in-one feed and filter, live pushes, anonymous games, edits and deletes,
// blocks, direct-message alerts and admin announcements.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeWorld } from "./support/fakes.mjs";

const ok = (c, msg) => assert.ok(c, msg);

test("chat through the API", async (t) => {
  const w = await fakeWorld();
  t.after(w.restore);
  const { call, sql, settle, emails, pushes, hubPushes } = w;
  const kaye = await w.player("Kaye", { is_admin: 1 });
  const mark = await w.player("Mark", { ntfy_topic: "mark-topic" });
  const ann = await w.player("Ann");
  await w.player("Bob");
  const post = (who, where, body) => call(who, "POST", "/api/chat/messages", { ...where, body });
  const feed = async (who, q = "") => (await call(who, "GET", `/api/chat/messages${q}`))[1];
  const channels = async (who) => (await call(who, "GET", "/api/chat/channels"))[1];

  // ---------------------------------------------------------------- game chat in a lobby
  let r = await call("Kaye", "POST", "/api/games", { name: "Chatty war", map: 3, minPlayers: 2, maxPlayers: 3 });
  const g = r[1].game.id;
  await call("Mark", "POST", `/api/games/${g}/join`);
  const page = w.watch(g, ann); // Ann has the game page open, but isn't in the game
  hubPushes.splice(0);
  r = await post("Kaye", { game: g }, "  Hello   everyone  ");
  ok(r[0] === 201 && r[1].message.body === "Hello   everyone" && r[1].message.author.me, "post in a lobby's chat (trimmed)");
  ok(r[1].channel.kind === "game" && r[1].channel.label === "Chatty war", "game channel is labelled with the game name");
  const gc = r[1].channel.id;
  ok(hubPushes.some((p) => p.player === mark && p.message.body === "Hello   everyone" && p.channel.id === gc && !p.message.author.me), "pushed live to Mark's tabs");
  ok(page.some((p) => p.type === "message" && p.message.author.name === "Kaye" && !p.message.author.me), "pushed to the game page (Ann, a viewer)");
  r = await post("Ann", { game: g }, "Can I watch?");
  ok(r[0] === 201, "a viewer can post in the game chat");
  ok((await channels("Ann")).channels.some((c) => c.id === gc), "posting puts the game chat in Ann's filter");
  ok((await channels("Mark")).unread === 2, "Mark has 2 unread");
  const all = await feed("Mark");
  ok(all.messages.length === 2 && all.channels.some((c) => c.id === gc && c.label === "Chatty war"), "all-in-one feed shows both, with channel labels");
  r = await call("Mark", "POST", "/api/chat/read", { channel: gc });
  ok((await channels("Mark")).unread === 0, "mark read");
  r = await post("Kaye", { channel: gc }, "x".repeat(1001));
  ok(r[0] === 400, "1000-character limit");
  r = await post("Kaye", { channel: gc }, "   ");
  ok(r[0] === 400, "empty message refused");

  // ---------------------------------------------------------------- system messages
  r = await call("Kaye", "POST", `/api/games/${g}/start`); await settle();
  const sys = await feed("Mark");
  const sysMsgs = sys.messages.filter((m) => sys.channels.find((c) => c.id === m.channelId)?.kind === "system");
  ok(sysMsgs.some((m) => /Chatty war has started/.test(m.body) && m.gameId === g && m.author === null), "game start notice in Mark's system channel, linked to the game");
  ok(hubPushes.some((p) => p.message.author === null && /It's your turn in Chatty war/.test(p.message.body) && p.notice === "turn"), "your-turn notice is tagged for the turn sound");
  ok(hubPushes.some((p) => p.message.author === null && /Chatty war has started/.test(p.message.body) && p.notice === "gameStart"), "other notices carry their kind");
  const sysChan = (await channels("Mark")).channels.find((c) => c.kind === "system");
  ok(sysChan && sysChan.canPost === false && sysChan.label === "System", "system channel: read-only");
  r = await post("Mark", { channel: sysChan.id }, "hi");
  ok(r[0] === 400, "can't post to system");
  r = await feed("Ann", `?channel=${sysChan.id}`);
  ok(r.error, "someone else's system channel is private");

  // Playing reads that game's "your turn" notices, and only those (§13.1).
  {
    const b0 = (await call("Kaye", "GET", `/api/games/${g}/board`))[1];
    const first = b0.turn.player === kaye ? "Kaye" : "Mark";
    const sysUnread = async () => (await channels(first)).channels.find((c) => c.kind === "system").unread;
    const before = await sysUnread();
    const turnNotices = (await feed(first)).messages.filter((m) => m.author === null && m.gameId === g && /^It's your turn in/.test(m.body)).length;
    const pushesBefore = hubPushes.length;
    await call(first, "POST", `/api/games/${g}/action`, { type: "endCards" });
    await settle();
    ok(turnNotices === 1 && await sysUnread() === before - 1, `playing reads the turn notice (${before} → ${await sysUnread()}), not the "has started" one`);
    ok(hubPushes.slice(pushesBefore).some((p) => p.type === "unread"), "open pages are told to recount");
    await call(first, "POST", `/api/games/${g}/action`, { type: "endCards" }).catch(() => {});
    ok(await sysUnread() === before - 1, "nothing more to read");
    const sysId = (await channels(first)).channels.find((c) => c.kind === "system").id;
    await call(first, "POST", "/api/chat/read", { channel: sysId });
    ok(sql.prepare("SELECT COUNT(*) AS n FROM chat_reads").get().n === 0, "reading the chat tidies the out-of-order reads away");
  }

  // No new-round notice in sequential games: play both turns through.
  for (let i = 0; i < 2; i++) {
    let b = (await call("Kaye", "GET", `/api/games/${g}/board`))[1];
    const who = b.turn.player === kaye ? "Kaye" : "Mark";
    await call(who, "POST", `/api/games/${g}/action`, { type: "endCards" }); // (refused if already past cards)
    b = (await call("Kaye", "GET", `/api/games/${g}/board`))[1];
    const mine = Number(Object.entries(b.countries).find(([, c]) => c.owner === b.turn.player)[0]);
    await call(who, "POST", `/api/games/${g}/action`, { type: "place", country: mine, count: b.turn.pool });
    await call(who, "POST", `/api/games/${g}/action`, { type: "endTurn" });
    await settle();
  }
  ok(!(await feed("Kaye")).messages.some((m) => /Round 2 of Chatty war has started/.test(m.body)), "no new round notice in sequential games");
  ok(!emails.some((e) => /Round 2/.test(e.subject)), "nor an email");
  const live = w.watch(g, mark);
  let b = (await call("Kaye", "GET", `/api/games/${g}/board`))[1];
  const who = b.turn.player === kaye ? "Kaye" : "Mark";
  await call(who, "POST", `/api/games/${g}/action`, { type: "endCards" });
  b = (await call("Kaye", "GET", `/api/games/${g}/board`))[1];
  const mine = Number(Object.entries(b.countries).find(([, c]) => c.owner === b.turn.player)[0]);
  await call(who, "POST", `/api/games/${g}/action`, { type: "place", country: mine, count: b.turn.pool });
  ok(live.some((p) => p.type === "board" && p.seq > b.seq), "board changes are pushed to the game page");

  // ---------------------------------------------------------------- direct messages
  emails.splice(0); pushes.splice(0);
  r = await call("Kaye", "POST", "/api/chat/direct", { player: mark });
  const dm = r[1].channel;
  ok(dm.kind === "direct" && dm.label === "Mark", "direct chat with Mark");
  r = await call("Mark", "POST", "/api/chat/direct", { player: kaye });
  ok(r[1].channel.id === dm.id && r[1].channel.label === "Kaye", "same channel from the other side, labelled with the other person");
  r = await call("Kaye", "POST", "/api/chat/direct", { player: kaye });
  ok(r[0] === 400, "can't message yourself");
  r = await post("Kaye", { channel: dm.id }, "Want to team up?");
  ok(r[0] === 201, "DM sent");
  ok(emails.length === 1 && emails[0].to === "mark@example.com" && /New message from Kaye/.test(emails[0].subject), "Mark emailed about it");
  ok(pushes.some((p) => p.url.endsWith("/mark-topic")), "and an ntfy push");
  await post("Kaye", { channel: dm.id }, "Hello?");
  ok(emails.length === 1, "only one alert until it's read");
  await call("Mark", "POST", "/api/chat/read", { channel: dm.id });
  await post("Kaye", { channel: dm.id }, "Third");
  ok(emails.length === 2, "read → the next message alerts again");
  r = await call("Mark", "POST", "/api/me/preferences", { dmAlerts: false });
  ok(r[1].player.dmAlerts === false, "DM alerts can be turned off");
  await call("Mark", "POST", "/api/chat/read", {});
  await post("Kaye", { channel: dm.id }, "Fourth");
  ok(emails.length === 2, "no alert when turned off");
  r = await post("Ann", { channel: dm.id }, "Butting in");
  ok(r[0] === 404, "outsiders can't post in a direct chat");
  ok((await feed("Ann", `?channel=${dm.id}`)).error, "or read it");

  r = await call("Kaye", "GET", "/api/chat/players?q=ar");
  ok(r[1].players.some((p) => p.name === "Mark") && !r[1].players.some((p) => p.name === "Kaye"), "find players to message");

  // ---------------------------------------------------------------- edit and delete
  const msg = (await post("Kaye", { channel: dm.id }, "Typo hre"))[1].message;
  r = await call("Kaye", "POST", `/api/chat/messages/${msg.id}/edit`, { body: "Typo here" });
  ok(r[0] === 200 && r[1].message.body === "Typo here" && r[1].message.editedAt, "edit own message, marked edited");
  ok(hubPushes.some((p) => p.type === "update" && p.player === mark && p.message.id === msg.id), "edit pushed live");
  r = await call("Mark", "POST", `/api/chat/messages/${msg.id}/edit`, { body: "Hacked" });
  ok(r[0] === 404, "can't edit someone else's");
  r = await call("Mark", "POST", `/api/chat/messages/${msg.id}/delete`);
  ok(r[0] === 404, "can't delete someone else's");
  r = await call("Kaye", "POST", `/api/chat/messages/${msg.id}/delete`);
  let m = (await feed("Mark", `?channel=${dm.id}`)).messages.find((x) => x.id === msg.id);
  ok(m.deleted === "author" && m.body === "", "deleted by its author: text gone");
  const annMsg = (await post("Ann", { game: g }, "rude words"))[1].message;
  r = await call("Kaye", "POST", `/api/chat/messages/${annMsg.id}/delete`);
  m = (await feed("Ann", `?game=${g}`)).messages.find((x) => x.id === annMsg.id);
  ok(r[0] === 200 && m.deleted === "admin", "admins can delete any message");

  // ---------------------------------------------------------------- blocks
  r = await call("Mark", "POST", "/api/chat/block", { channel: dm.id });
  ok(r[0] === 200, "Mark blocks Kaye");
  r = await post("Kaye", { channel: dm.id }, "Why?");
  ok(r[0] === 403 && /isn't taking messages/.test(r[1].error), "Kaye can't message Mark");
  r = await post("Mark", { channel: dm.id }, "Bye");
  ok(r[0] === 403 && /Unblock/.test(r[1].error), "and Mark has to unblock to write");
  const page2 = w.watch(g, mark);
  hubPushes.splice(0);
  await post("Kaye", { game: g }, "In the game chat");
  ok(!(await feed("Mark", `?game=${g}`)).messages.some((x) => x.body === "In the game chat"), "Mark doesn't see Kaye's game chat messages");
  ok(!hubPushes.some((p) => p.player === mark) && !page2.some((p) => p.message?.body === "In the game chat"), "or get them live");
  ok(page.some((p) => p.message?.body === "In the game chat"), "others still do");
  r = await call("Mark", "GET", "/api/chat/blocks");
  ok(r[1].blocks.length === 1 && r[1].blocks[0].label === "Kaye", "blocks list");
  await call("Mark", "POST", "/api/chat/unblock", { channel: dm.id });
  ok((await post("Kaye", { channel: dm.id }, "Friends again?"))[0] === 201, "unblocked");

  // ---------------------------------------------------------------- anonymous games
  r = await call("Ann", "POST", "/api/games", { name: "Secret war", map: 3, minPlayers: 2, maxPlayers: 2, anonymous: true });
  const a = r[1].game.id;
  await call("Bob", "POST", `/api/games/${a}/join`); await settle();
  r = await post("Bob", { game: a }, "Who are you?");
  ok(r[1].message.author.name === "Player 2", "anonymous game: author shows as Player N");
  r = await feed("Kaye", `?game=${a}`);
  const anonMsg = r.messages[0];
  ok(anonMsg.author.name === "Player 2" && anonMsg.author.id === undefined && anonMsg.author.slot === 2, "no id leaks, only the seat");
  r = await call("Ann", "POST", "/api/chat/direct", { game: a, slot: 2 });
  const anonDm = r[1].channel;
  ok(anonDm.label === "Player 2 (Secret war)", "DM from an anonymous game stays anonymous");
  const plainDm = (await call("Ann", "POST", "/api/chat/direct", { player: (await w.sql.prepare("SELECT id FROM players WHERE name='Bob'").get()).id }))[1].channel;
  ok(plainDm.id !== anonDm.id && plainDm.label === "Bob", "separate from their normal direct chat");
  await post("Ann", { channel: anonDm.id }, "Truce?");
  r = (await call("Bob", "GET", "/api/chat/channels"))[1].channels.find((c) => c.id === anonDm.id);
  ok(r.label === "Player 1 (Secret war)" && r.unread === 1, "Bob sees Player 1, not Ann");
  ok(emails.at(-1).to === "bob@example.com" && /Player 1 \(Secret war\)/.test(emails.at(-1).subject) && !/Ann/.test(emails.at(-1).text), "the alert stays anonymous too");
  sql.prepare("UPDATE games SET status = 'finished' WHERE id = ?").run(a);
  r = (await call("Bob", "GET", "/api/chat/channels"))[1].channels.find((c) => c.id === anonDm.id);
  ok(r.label === "Ann (Secret war)", "names revealed when the game ends");

  // ---------------------------------------------------------------- spectators not allowed
  r = await call("Kaye", "POST", "/api/games", { name: "Private war", map: 3, minPlayers: 2, maxPlayers: 2, noSpectatorsUntilFinished: true });
  const p = r[1].game.id;
  await call("Mark", "POST", `/api/games/${p}/join`); await settle();
  ok((await post("Ann", { game: p }, "hi"))[0] === 403, "no spectators: outsiders can't post");
  ok((await call("Ann", "GET", `/api/chat/messages?game=${p}`))[0] === 403, "or read");
  ok((await post("Mark", { game: p }, "hi"))[0] === 201, "players can");

  // ---------------------------------------------------------------- announcements
  r = await call("Mark", "POST", "/api/chat/announce", { body: "I'm in charge" });
  ok(r[0] === 403, "only admins announce");
  hubPushes.splice(0);
  r = await call("Kaye", "POST", "/api/chat/announce", { body: "Maintenance tonight" });
  ok(r[0] === 200 && r[1].sent === 4, "announcement to all 4 players");
  ok((await feed("Bob")).messages.some((x) => x.body === "Announcement: Maintenance tonight" && x.author === null), "lands in each system channel");
  ok(new Set(hubPushes.map((x) => x.player)).size === 4, "pushed live to everyone");

  // ---------------------------------------------------------------- live endpoints and CSRF
  ok((await call("Kaye", "GET", "/api/chat/live"))[0] === 426, "live endpoint needs a WebSocket");
  ok((await call("Kaye", "POST", "/api/chat/messages", { channel: dm.id, body: "x" }, { origin: "https://evil.example" }))[0] === 403, "cross-site posts blocked");
  ok((await call(null, "GET", "/api/chat/channels"))[0] === 401, "logged out: 401");

  // ---------------------------------------------------------------- rate limit
  let last, sent = 0;
  for (let i = 0; i < 25; i++) { last = await post("Bob", { channel: plainDm.id }, `spam ${i}`); if (last[0] === 201) sent++; }
  ok(last[0] === 429, "rate limited after 20 a minute");
  w.now += 61_000;
  ok((await post("Bob", { channel: plainDm.id }, "later"))[0] === 201, "and fine a minute later");

  // Older pages
  r = await feed("Bob", `?channel=${plainDm.id}`);
  ok(r.messages.length === sent + 1 && r.more === false, "one page");
  const oldest = r.messages[0].id;
  r = await feed("Bob", `?channel=${plainDm.id}&before=${oldest}`);
  ok(r.messages.length === 0, "nothing before the oldest");
});
