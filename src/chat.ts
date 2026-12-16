// Chat and messages (RULES.md §13.1): one system, split into channels.
//
//   game    one per game. Anyone who can open the game page can read and post.
//   system  one per player: turn, game and round notices, and admin announcements.
//   direct  one per pair of players, made the first time either messages the other.
//           A chat started from an anonymous game is its own channel, and stays
//           "Player 3 (Game name)" until that game ends.
//
// Messages live in D1. Delivery is instant over WebSockets: each player's open
// tabs connect to their ChatHub Durable Object, and the game page also connects
// to the game's GameRoom (which sends board changes on the same socket).

import { currentPlayer, HttpError, json, readBody, str, type AuthEnv, type Player } from "./auth";
import { isLimitError, limitResponse } from "./limits";
import { activeSince, touch } from "./activity";
import { SITE_URL } from "./alerts";
import type { GameConfig } from "./config";
import { sendEmail } from "./email";
import { ntfySend } from "./ntfy";
import { loadGame, seatsFor } from "./lobby";

export interface ChatEnv extends AuthEnv {
  GAME: DurableObjectNamespace;
  HUB: DurableObjectNamespace;
}

export const MAX_MESSAGE = 1000;
const PAGE = 50;
const RATE_PER_MINUTE = 20;

type Kind = "game" | "system" | "direct";
const nowIso = () => new Date(Date.now()).toISOString();
const hidesNames = (configJson: string | null, status: string | null) =>
  !!configJson && (JSON.parse(configJson) as GameConfig).anonymous && status !== "finished";
const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// ---------------------------------------------------------------- channels

interface ChannelRow {
  id: number;
  kind: Kind;
  game_id: string | null;
  game_name: string | null;
  game_status: string | null;
  config_json: string | null;
  other_id: number | null;
  other_name: string | null;
  other_slot: number | null;
  blocked: number;
}

/** Channels as one viewer sees them. For direct chats, "other" is the person they're talking to. */
async function channelRows(env: ChatEnv, viewer: number, ids: number[]): Promise<ChannelRow[]> {
  if (ids.length === 0) return [];
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.kind, c.game_id, g.name AS game_name, g.status AS game_status, g.config_json,
            o.player_id AS other_id, op.name AS other_name, gp.slot AS other_slot,
            EXISTS (SELECT 1 FROM chat_blocks b WHERE b.player_id = ?1 AND b.blocked_id = o.player_id) AS blocked
     FROM chat_channels c
     LEFT JOIN games g ON g.id = c.game_id
     LEFT JOIN chat_members o ON c.kind = 'direct' AND o.channel_id = c.id AND o.player_id != ?1
     LEFT JOIN players op ON op.id = o.player_id
     LEFT JOIN game_players gp ON gp.game_id = c.game_id AND gp.player_id = o.player_id
     WHERE c.id IN (SELECT value FROM json_each(?2))`,
  )
    .bind(viewer, JSON.stringify(ids))
    .all<ChannelRow>();
  return results;
}

function channelInfo(c: ChannelRow) {
  const anon = c.kind === "direct" && c.game_id !== null && hidesNames(c.config_json, c.game_status) && c.other_slot !== null;
  const label =
    c.kind === "system" ? "System"
    : c.kind === "game" ? c.game_name ?? "Game"
    : anon ? `Player ${c.other_slot} (${c.game_name})`
    : c.game_id ? `${c.other_name ?? "Someone"} (${c.game_name ?? "game"})`
    : c.other_name ?? "Someone";
  return { id: c.id, kind: c.kind, label, gameId: c.game_id, canPost: c.kind !== "system", ...(c.kind === "direct" ? { blocked: c.blocked === 1 } : {}) };
}

/** The game's channel, made on first use. Everyone seated in the game is a member. */
async function gameChannel(env: ChatEnv, gameId: string): Promise<number> {
  const at = nowIso();
  await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO chat_channels (kind, game_id, created_at) VALUES ('game', ?, ?)").bind(gameId, at),
    env.DB.prepare(
      `INSERT OR IGNORE INTO chat_members (channel_id, player_id, joined_at, last_read_id)
       SELECT c.id, gp.player_id, ?2, 0 FROM chat_channels c JOIN game_players gp ON gp.game_id = c.game_id
       WHERE c.kind = 'game' AND c.game_id = ?1`,
    ).bind(gameId, at),
  ]);
  const row = await env.DB.prepare("SELECT id FROM chat_channels WHERE kind = 'game' AND game_id = ?").bind(gameId).first<{ id: number }>();
  return row!.id;
}

/** Makes sure a player has their system channel and a channel for each game they're in. */
async function ensureMine(env: ChatEnv, playerId: number) {
  const at = nowIso();
  await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO chat_channels (kind, owner_id, created_at) VALUES ('system', ?, ?)").bind(playerId, at),
    env.DB.prepare(
      `INSERT OR IGNORE INTO chat_members (channel_id, player_id, joined_at, last_read_id)
       SELECT id, owner_id, ?2, 0 FROM chat_channels WHERE kind = 'system' AND owner_id = ?1`,
    ).bind(playerId, at),
    env.DB.prepare(
      `INSERT OR IGNORE INTO chat_channels (kind, game_id, created_at)
       SELECT 'game', gp.game_id, ?2 FROM game_players gp JOIN games g ON g.id = gp.game_id
       WHERE gp.player_id = ?1 AND g.status != 'cancelled'`,
    ).bind(playerId, at),
    env.DB.prepare(
      `INSERT OR IGNORE INTO chat_members (channel_id, player_id, joined_at, last_read_id)
       SELECT c.id, gp.player_id, ?2, 0 FROM game_players gp JOIN chat_channels c ON c.kind = 'game' AND c.game_id = gp.game_id
       WHERE gp.player_id = ?1`,
    ).bind(playerId, at),
  ]);
}

/** §13.1: the game chat is open to anyone who can open the game page. */
async function gameAccess(env: ChatEnv, gameId: string, me: Player) {
  const g = await loadGame(env, gameId);
  const seats = (await seatsFor(env, [gameId])).get(gameId)!;
  const config = JSON.parse(g.config_json) as GameConfig;
  const seated = seats.some((s) => s.player_id === me.id);
  const ok = seated || g.status === "lobby" || g.status === "finished" || !config.noSpectatorsUntilFinished;
  if (!ok) throw new HttpError(403, "This game doesn't allow spectators until it's finished.");
  return g;
}

const isMember = async (env: ChatEnv, channel: number, player: number) =>
  !!(await env.DB.prepare("SELECT 1 AS x FROM chat_members WHERE channel_id = ? AND player_id = ?").bind(channel, player).first());

/** A channel the player may read: one they're in, or the chat of a game they can open. */
async function readable(env: ChatEnv, channelId: number, me: Player) {
  const c = await env.DB.prepare("SELECT id, kind, game_id FROM chat_channels WHERE id = ?").bind(channelId).first<{ id: number; kind: Kind; game_id: string | null }>();
  if (!c) throw new HttpError(404, "No such chat.");
  if (await isMember(env, c.id, me.id)) return c;
  if (c.kind === "game" && c.game_id) { await gameAccess(env, c.game_id, me); return c; }
  throw new HttpError(404, "No such chat.");
}

// ---------------------------------------------------------------- messages

interface MessageRow {
  id: number;
  channel_id: number;
  author_id: number | null;
  body: string;
  game_id: string | null;
  created_at: string;
  edited_at: string | null;
  deleted_at: string | null;
  deleted_by: number | null;
  author_name: string | null;
  author_slot: number | null;
  config_json: string | null;
  game_status: string | null;
}

const MESSAGE_SQL = `
  SELECT m.id, m.channel_id, m.author_id, m.body, m.game_id, m.created_at, m.edited_at, m.deleted_at, m.deleted_by,
         a.name AS author_name, ag.slot AS author_slot, g.config_json, g.status AS game_status
  FROM chat_messages m
  JOIN chat_channels c ON c.id = m.channel_id
  LEFT JOIN games g ON g.id = c.game_id
  LEFT JOIN players a ON a.id = m.author_id
  LEFT JOIN game_players ag ON ag.game_id = c.game_id AND ag.player_id = m.author_id`;

const notBlockedBy = (viewer: string) =>
  `(m.author_id IS NULL OR m.author_id NOT IN (SELECT blocked_id FROM chat_blocks WHERE player_id = ${viewer}))`;

/** A message as one viewer sees it. In anonymous games, seated players show as "Player N". */
function shape(m: MessageRow, viewer: number | null) {
  const anon = m.author_slot !== null && hidesNames(m.config_json, m.game_status);
  return {
    id: m.id,
    channelId: m.channel_id,
    author: m.author_id === null ? null : {
      name: anon ? `Player ${m.author_slot}` : m.author_name ?? "Someone",
      me: m.author_id === viewer,
      // Used to start a direct chat. Anonymous players are reached by seat, never by id.
      ...(anon ? { slot: m.author_slot } : { id: m.author_id }),
    },
    body: m.deleted_at ? "" : m.body,
    at: m.created_at,
    editedAt: m.edited_at,
    deleted: m.deleted_at ? (m.deleted_by === m.author_id ? "author" : "admin") : null,
    gameId: m.game_id,
  };
}
export type ChatMessage = ReturnType<typeof shape>;

async function messagesById(env: ChatEnv, ids: number[]) {
  if (ids.length === 0) return [];
  const { results } = await env.DB.prepare(`${MESSAGE_SQL} WHERE m.id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids)).all<MessageRow>();
  return results;
}

// ---------------------------------------------------------------- live delivery

const hub = (env: ChatEnv, playerId: number) => env.HUB.get(env.HUB.idFromName(`p${playerId}`));

/**
 * Sends new or changed messages to everyone in their channel: to each member's
 * open tabs (ChatHub), and for game chats to everyone on the game page (GameRoom).
 */
async function deliver(env: ChatEnv, ids: number[], type: "message" | "update", notices?: Map<number, string>) {
  const rows = await messagesById(env, ids);
  const jobs: Promise<unknown>[] = [];
  for (const m of rows) {
    const { results: members } = await env.DB.prepare(
      `SELECT player_id FROM chat_members WHERE channel_id = ?1
       AND (?2 IS NULL OR player_id NOT IN (SELECT player_id FROM chat_blocks WHERE blocked_id = ?2))`,
    ).bind(m.channel_id, m.author_id).all<{ player_id: number }>();
    for (const { player_id } of members) {
      const [c] = await channelRows(env, player_id, [m.channel_id]);
      const notice = notices?.get(m.id);
      const body = JSON.stringify({ type, message: shape(m, player_id), channel: channelInfo(c), ...(notice ? { notice } : {}) });
      jobs.push(hub(env, player_id).fetch("https://hub/push", { method: "POST", body }));
    }
    const chan = await env.DB.prepare("SELECT kind, game_id FROM chat_channels WHERE id = ?").bind(m.channel_id).first<{ kind: Kind; game_id: string }>();
    if (chan?.kind === "game") {
      const { results: blockers } = m.author_id === null ? { results: [] } : await env.DB.prepare(
        "SELECT player_id FROM chat_blocks WHERE blocked_id = ?",
      ).bind(m.author_id).all<{ player_id: number }>();
      jobs.push(env.GAME.get(env.GAME.idFromName(chan.game_id)).fetch("https://game/chat", {
        method: "POST",
        body: JSON.stringify({ type, message: shape(m, null), authorId: m.author_id, hideFor: blockers.map((b) => b.player_id) }),
      }));
    }
  }
  const out = await Promise.allSettled(jobs);
  for (const o of out) if (o.status === "rejected") console.error("chat delivery failed", String(o.reason));
}

// ---------------------------------------------------------------- system messages

/**
 * Posts system notices (turns, game start and end, new rounds, announcements),
 * one message per player in their own system channel. `notice` (e.g. "turn") goes
 * with the live message only, so the page can pick a sound (§13.2); it isn't stored.
 */
export async function postSystem(env: ChatEnv, notices: { players: number[]; text: string; gameId?: string | null; notice?: string }[]) {
  const ids: number[] = [];
  const kinds = new Map<number, string>();
  const at = nowIso();
  for (const n of notices) {
    for (const pid of new Set(n.players)) {
      await ensureSystemChannel(env, pid, at);
      const row = await env.DB.prepare(
        `INSERT INTO chat_messages (channel_id, author_id, body, game_id, created_at)
         SELECT id, NULL, ?2, ?3, ?4 FROM chat_channels WHERE kind = 'system' AND owner_id = ?1 RETURNING id`,
      ).bind(pid, n.text, n.gameId ?? null, at).first<{ id: number }>();
      if (row) { ids.push(row.id); if (n.notice) kinds.set(row.id, n.notice); }
    }
  }
  await deliver(env, ids, "message", kinds);
}

async function ensureSystemChannel(env: ChatEnv, playerId: number, at: string) {
  await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO chat_channels (kind, owner_id, created_at) VALUES ('system', ?, ?)").bind(playerId, at),
    env.DB.prepare(
      `INSERT OR IGNORE INTO chat_members (channel_id, player_id, joined_at, last_read_id)
       SELECT id, owner_id, ?2, 0 FROM chat_channels WHERE kind = 'system' AND owner_id = ?1`,
    ).bind(playerId, at),
  ]);
}

/** Admin announcement to every player who isn't banned (§13.1). */
async function announce(env: ChatEnv, me: Player, request: Request) {
  if (me.is_admin !== 1) throw new HttpError(403, "Admins only.");
  const text = checkBody((await readBody(request)).body);
  return json({ ok: true, sent: await postToEveryone(env, `Announcement: ${text}`) });
}

/** A System message to every player who isn't banned: admin announcements, and new versions (FR-14). Returns how many. */
export async function postToEveryone(env: ChatEnv, body: string): Promise<number> {
  const at = nowIso();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT OR IGNORE INTO chat_channels (kind, owner_id, created_at) SELECT 'system', id, ? FROM players WHERE banned_at IS NULL AND deleted_at IS NULL`,
    ).bind(at),
    env.DB.prepare(
      `INSERT OR IGNORE INTO chat_members (channel_id, player_id, joined_at, last_read_id)
       SELECT id, owner_id, ?, 0 FROM chat_channels WHERE kind = 'system'`,
    ).bind(at),
    env.DB.prepare(
      `INSERT INTO chat_messages (channel_id, author_id, body, created_at)
       SELECT c.id, NULL, ?1, ?2 FROM chat_channels c JOIN players p ON p.id = c.owner_id
       WHERE c.kind = 'system' AND p.banned_at IS NULL AND p.deleted_at IS NULL`,
    ).bind(body, at),
  ]);
  const { results } = await env.DB.prepare(
    "SELECT id FROM chat_messages WHERE author_id IS NULL AND created_at = ? AND body = ? AND game_id IS NULL",
  ).bind(at, body).all<{ id: number }>();
  await deliver(env, results.map((r) => r.id), "message");
  return results.length;
}

// ---------------------------------------------------------------- reading

/** GET /api/chat/channels — the viewer's channels (for the filter), with unread counts. */
async function listChannels(env: ChatEnv, me: Player) {
  await ensureMine(env, me.id);
  const { results } = await env.DB.prepare(
    `SELECT cm.channel_id AS id,
       (SELECT COUNT(*) FROM chat_messages m WHERE m.channel_id = cm.channel_id AND m.id > cm.last_read_id
          AND m.deleted_at IS NULL AND (m.author_id IS NULL OR m.author_id != ?1) AND ${notBlockedBy("?1")}
          AND m.id NOT IN (SELECT message_id FROM chat_reads WHERE player_id = ?1)) AS unread,
       (SELECT MAX(id) FROM chat_messages m WHERE m.channel_id = cm.channel_id) AS last_id
     FROM chat_members cm WHERE cm.player_id = ?1`,
  ).bind(me.id).all<{ id: number; unread: number; last_id: number | null }>();
  const info = new Map((await channelRows(env, me.id, results.map((r) => r.id))).map((c) => [c.id, channelInfo(c)]));
  const channels = results
    .map((r) => ({ ...info.get(r.id)!, unread: r.unread, lastId: r.last_id ?? 0 }))
    // Game chats nobody has written in yet stay out of the list until they have a message.
    .filter((c) => c.kind !== "game" || c.lastId > 0)
    .sort((a, b) => (a.kind === "system" ? -1 : b.kind === "system" ? 1 : b.lastId - a.lastId));
  return json({ channels, unread: channels.reduce((n, c) => n + c.unread, 0) });
}

/**
 * GET /api/chat/messages — newest first, up to 50, older with ?before=<id>.
 * ?channel=<id> for one chat, ?game=<id> for a game's chat, or nothing for all of mine.
 */
async function listMessages(env: ChatEnv, me: Player, url: URL) {
  const before = Number(url.searchParams.get("before") ?? 0) || 2 ** 53;
  let where: string, bind: unknown, channel = null;
  if (url.searchParams.has("game")) {
    const gameId = url.searchParams.get("game")!;
    await gameAccess(env, gameId, me);
    const id = await gameChannel(env, gameId);
    channel = channelInfo((await channelRows(env, me.id, [id]))[0]);
    where = "m.channel_id = ?2"; bind = id;
  } else if (url.searchParams.has("channel")) {
    const c = await readable(env, Number(url.searchParams.get("channel")), me);
    channel = channelInfo((await channelRows(env, me.id, [c.id]))[0]);
    where = "m.channel_id = ?2"; bind = c.id;
  } else {
    await ensureMine(env, me.id);
    where = "m.channel_id IN (SELECT channel_id FROM chat_members WHERE player_id = ?1) AND ?2 = 0"; bind = 0;
  }
  const { results } = await env.DB.prepare(
    `${MESSAGE_SQL} WHERE ${where} AND m.id < ?3 AND ${notBlockedBy("?1")} ORDER BY m.id DESC LIMIT ${PAGE}`,
  ).bind(me.id, bind, before).all<MessageRow>();
  const ids = [...new Set(results.map((m) => m.channel_id))];
  const channels = (await channelRows(env, me.id, ids)).map(channelInfo);
  return json({ channel, channels, messages: results.reverse().map((m) => shape(m, me.id)), more: results.length === PAGE });
}

/** POST /api/chat/read {channel?, upTo?} — marks a chat (or all of mine) read. */
async function markRead(env: ChatEnv, me: Player, request: Request) {
  const body = await readBody(request);
  const channel = body.channel === undefined || body.channel === null ? null : Number(body.channel);
  const upTo = Number(body.upTo) || 2 ** 53;
  await env.DB.prepare(
    `UPDATE chat_members SET alerted = 0,
       last_read_id = MAX(last_read_id, COALESCE((SELECT MAX(id) FROM chat_messages m WHERE m.channel_id = chat_members.channel_id AND m.id <= ?3), 0))
     WHERE player_id = ?1 AND (?2 IS NULL OR channel_id = ?2)`,
  ).bind(me.id, channel, upTo).run();
  // Messages read out of order that the chat has now caught up with aren't needed any more.
  await env.DB.prepare(
    `DELETE FROM chat_reads WHERE player_id = ?1 AND message_id IN (
       SELECT m.id FROM chat_messages m JOIN chat_members cm ON cm.channel_id = m.channel_id AND cm.player_id = ?1
        WHERE m.id <= cm.last_read_id)`,
  ).bind(me.id).run();
  return json({ ok: true });
}

/**
 * Marks a player's unread "your turn" System notices for one game as read (RULES.md §13.1): "It's your turn…",
 * "Round N … has started", "It's your pick…", and the about-to-time-out ones. Called when they play in that game.
 * Their open pages are told to update their unread counts.
 */
export async function markTurnNoticesRead(env: ChatEnv, playerId: number, gameId: string) {
  const r = await env.DB.prepare(
    `INSERT OR IGNORE INTO chat_reads (player_id, message_id)
     SELECT ?1, m.id FROM chat_messages m
       JOIN chat_channels c ON c.id = m.channel_id AND c.kind = 'system' AND c.owner_id = ?1
       JOIN chat_members cm ON cm.channel_id = c.id AND cm.player_id = ?1
      WHERE m.game_id = ?2 AND m.id > cm.last_read_id AND m.author_id IS NULL AND m.deleted_at IS NULL
        AND (m.body LIKE 'It''s your turn in %' OR m.body LIKE 'It''s your pick in %' OR m.body LIKE 'Round % has started.%'
          OR m.body LIKE 'Your turn in % times out in %' OR m.body LIKE 'Your pick in % is made at random in %'
          OR m.body LIKE 'You''ve been idle in your turn in %')`,
  ).bind(playerId, gameId).run();
  if (r.meta.changes > 0) {
    await hub(env, playerId).fetch("https://hub/push", { method: "POST", body: JSON.stringify({ type: "unread" }) }).catch(() => {});
  }
}

// ---------------------------------------------------------------- writing

export function checkBody(raw: unknown): string {
  const body = str(raw).replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim();
  if (!body) throw new HttpError(400, "Write a message first.");
  if (body.length > MAX_MESSAGE) throw new HttpError(400, `Messages can be up to ${MAX_MESSAGE} characters.`);
  return body;
}

/** POST /api/chat/messages {channel | game, body} */
async function postMessage(env: ChatEnv, me: Player, request: Request) {
  const input = await readBody(request);
  await touch(env, me.id); // sending a message is a real action (§2.5)
  const body = checkBody(input.body);
  const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE author_id = ? AND created_at > ?")
    .bind(me.id, new Date(Date.now() - 60_000).toISOString()).first<{ n: number }>();
  if ((recent?.n ?? 0) >= RATE_PER_MINUTE) throw new HttpError(429, "That's a lot of messages. Wait a minute and try again.");

  let channelId: number;
  if (typeof input.game === "string") {
    await gameAccess(env, input.game, me);
    channelId = await gameChannel(env, input.game);
  } else {
    const c = await readable(env, Number(input.channel), me);
    if (c.kind === "system") throw new HttpError(400, "You can't reply to system messages.");
    if (c.kind === "game" && c.game_id) { await gameAccess(env, c.game_id, me); await gameChannel(env, c.game_id); }
    if (c.kind === "direct") await checkCanMessage(env, me, c.id);
    channelId = c.id;
  }
  const at = nowIso();
  const row = await env.DB.prepare(
    "INSERT INTO chat_messages (channel_id, author_id, body, created_at) VALUES (?, ?, ?, ?) RETURNING id",
  ).bind(channelId, me.id, body, at).first<{ id: number }>();
  // Posting in a game chat makes you part of it (it shows in your filter), and you've read your own message.
  await env.DB.prepare(
    `INSERT INTO chat_members (channel_id, player_id, joined_at, last_read_id) VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT(channel_id, player_id) DO UPDATE SET last_read_id = MAX(last_read_id, excluded.last_read_id), alerted = 0`,
  ).bind(channelId, me.id, at, row!.id).run();
  await deliver(env, [row!.id], "message");
  await alertDirect(env, me, channelId, body);
  const [m] = await messagesById(env, [row!.id]);
  return json({ ok: true, message: shape(m, me.id), channel: channelInfo((await channelRows(env, me.id, [channelId]))[0]) }, 201);
}

/** Direct chats: blocked either way means no new messages. */
async function checkCanMessage(env: ChatEnv, me: Player, channelId: number) {
  const other = await env.DB.prepare("SELECT player_id FROM chat_members WHERE channel_id = ? AND player_id != ?").bind(channelId, me.id).first<{ player_id: number }>();
  if (!other) throw new HttpError(404, "No such chat.");
  const b = await env.DB.prepare("SELECT player_id FROM chat_blocks WHERE (player_id = ?1 AND blocked_id = ?2) OR (player_id = ?2 AND blocked_id = ?1)")
    .bind(me.id, other.player_id).all<{ player_id: number }>();
  if (b.results.some((r) => r.player_id === me.id)) throw new HttpError(403, "You've blocked this player. Unblock them to send a message.");
  if (b.results.length) throw new HttpError(403, "This player isn't taking messages from you.");
}

/** §13.1: one email/ntfy alert per direct chat until the recipient reads it. */
async function alertDirect(env: ChatEnv, me: Player, channelId: number, body: string) {
  const r = await env.DB.prepare(
    `SELECT p.id, p.email, p.ntfy_topic, p.ntfy_server, p.ntfy_token_enc, p.alert_dm, p.alert_ntfy_dm, p.banned_at, p.alert_quiet_when_active, p.last_active_at FROM chat_members cm
     JOIN chat_channels c ON c.id = cm.channel_id AND c.kind = 'direct'
     JOIN players p ON p.id = cm.player_id
     WHERE cm.channel_id = ? AND cm.player_id != ? AND cm.alerted = 0`,
  ).bind(channelId, me.id).first<{
    id: number; email: string; ntfy_topic: string | null; ntfy_server: string | null; ntfy_token_enc: string | null; alert_dm: number; alert_ntfy_dm: number; banned_at: string | null;
    alert_quiet_when_active: number; last_active_at: string | null;
  }>();
  const byEmail = r?.alert_dm === 1, byNtfy = r?.alert_ntfy_dm === 1 && !!r?.ntfy_topic;
  if (!r || r.banned_at || (!byEmail && !byNtfy)) return;
  // "Quiet while active": they're on the site, so the message reaches them there (§13).
  if (r.alert_quiet_when_active === 1 && r.last_active_at && r.last_active_at > (await activeSince(env))) return;
  const claimed = await env.DB.prepare("UPDATE chat_members SET alerted = 1 WHERE channel_id = ? AND player_id = ? AND alerted = 0").bind(channelId, r.id).run();
  if (claimed.meta.changes !== 1) return;
  const [c] = await channelRows(env, r.id, [channelId]);
  const from = channelInfo(c).label;
  const link = `${SITE_URL}/menu.html?chat=${channelId}`;
  const preview = body.length > 300 ? `${body.slice(0, 300)}…` : body;
  const subject = `New message from ${from}`;
  const text = `${from} wrote:\n\n${preview}\n\nReply: ${link}\n\nYou won't get another alert for this chat until you've read it. Turn these alerts off on your preferences page: ${SITE_URL}/preferences.html`;
  const html = `<!doctype html><html><body style="font-family:Georgia,serif;color:#222;max-width:32rem">
<p><b>${escape(from)}</b> wrote:</p>
<blockquote style="border-left:3px solid #c8402e;margin:0;padding:.2rem .9rem;white-space:pre-wrap">${escape(preview)}</blockquote>
<p><a href="${link}" style="display:inline-block;background:#c8402e;color:#fff;padding:.6rem 1rem;border-radius:6px;text-decoration:none">Reply</a></p>
<p style="color:#777;font-size:.9em">You won't get another alert for this chat until you've read it. Turn these alerts off on your <a href="${SITE_URL}/preferences.html">preferences page</a>.</p>
</body></html>`;
  const jobs: Promise<unknown>[] = [];
  if (byEmail) jobs.push(sendEmail(env, r.email, subject, text, html));
  if (byNtfy) {
    jobs.push(ntfySend(env, r, { Title: subject, Tags: "speech_balloon", Click: link }, preview));
  }
  for (const o of await Promise.allSettled(jobs)) if (o.status === "rejected") console.error("dm alert failed", r.id, String(o.reason));
}

/** POST /api/chat/messages/:id/edit {body} — your own messages only. */
async function editMessage(env: ChatEnv, me: Player, id: number, request: Request) {
  const body = checkBody((await readBody(request)).body);
  const res = await env.DB.prepare(
    "UPDATE chat_messages SET body = ?, edited_at = ? WHERE id = ? AND author_id = ? AND deleted_at IS NULL",
  ).bind(body, nowIso(), id, me.id).run();
  if (res.meta.changes !== 1) throw new HttpError(404, "You can only edit your own messages.");
  await deliver(env, [id], "update");
  return json({ ok: true, message: shape((await messagesById(env, [id]))[0], me.id) });
}

/** POST /api/chat/messages/:id/delete — your own messages, or any message for admins. */
async function deleteMessage(env: ChatEnv, me: Player, id: number) {
  const res = await env.DB.prepare(
    "UPDATE chat_messages SET body = '', deleted_at = ?, deleted_by = ? WHERE id = ? AND deleted_at IS NULL AND (author_id = ? OR ? = 1)",
  ).bind(nowIso(), me.id, id, me.id, me.is_admin).run();
  if (res.meta.changes !== 1) throw new HttpError(404, "You can only delete your own messages.");
  await deliver(env, [id], "update");
  return json({ ok: true });
}

// ---------------------------------------------------------------- direct chats

/**
 * POST /api/chat/direct {player} or {game, slot} — the direct chat with someone, made if needed.
 * {game, slot} reaches a player in an anonymous game without learning who they are.
 */
async function openDirect(env: ChatEnv, me: Player, request: Request) {
  const input = await readBody(request);
  let other: number, anonGame: string | null = null;
  if (typeof input.game === "string") {
    const g = await gameAccess(env, input.game, me);
    const seat = (await seatsFor(env, [g.id])).get(g.id)!.find((s) => s.slot === Number(input.slot));
    if (!seat) throw new HttpError(404, "No one is in that seat.");
    other = seat.player_id;
    if (hidesNames(g.config_json, g.status)) anonGame = g.id;
  } else {
    other = Number(input.player);
    const p = await env.DB.prepare("SELECT id FROM players WHERE id = ? AND banned_at IS NULL AND deleted_at IS NULL").bind(other).first();
    if (!p) throw new HttpError(404, "No such player.");
  }
  if (other === me.id) throw new HttpError(400, "That's you.");
  const [lo, hi] = [me.id, other].sort((a, b) => a - b);
  const key = `${lo}:${hi}${anonGame ? `:${anonGame}` : ""}`;
  const at = nowIso();
  await env.DB.prepare("INSERT OR IGNORE INTO chat_channels (kind, game_id, pair_key, created_at) VALUES ('direct', ?, ?, ?)").bind(anonGame, key, at).run();
  const c = await env.DB.prepare("SELECT id FROM chat_channels WHERE kind = 'direct' AND pair_key = ?").bind(key).first<{ id: number }>();
  await env.DB.batch([me.id, other].map((pid) =>
    env.DB.prepare("INSERT OR IGNORE INTO chat_members (channel_id, player_id, joined_at, last_read_id) VALUES (?, ?, ?, 0)").bind(c!.id, pid, at),
  ));
  return json({ ok: true, channel: channelInfo((await channelRows(env, me.id, [c!.id]))[0]) });
}

/** GET /api/chat/players?q= — names to start a direct chat with. */
async function findPlayers(env: ChatEnv, me: Player, url: URL) {
  const q = (url.searchParams.get("q") ?? "").trim().replace(/[%_]/g, "");
  if (q.length < 2) return json({ players: [] });
  const { results } = await env.DB.prepare(
    "SELECT id, name FROM players WHERE name LIKE ? AND banned_at IS NULL AND deleted_at IS NULL AND id != ? ORDER BY name LIMIT 10",
  ).bind(`%${q}%`, me.id).all<{ id: number; name: string }>();
  return json({ players: results });
}

// ---------------------------------------------------------------- blocks

/** POST /api/chat/block {channel} — blocks the other person in a direct chat. */
async function block(env: ChatEnv, me: Player, request: Request) {
  const c = await readable(env, Number((await readBody(request)).channel), me);
  if (c.kind !== "direct") throw new HttpError(400, "You can block someone from your direct chat with them.");
  const other = await env.DB.prepare("SELECT player_id FROM chat_members WHERE channel_id = ? AND player_id != ?").bind(c.id, me.id).first<{ player_id: number }>();
  if (!other) throw new HttpError(404, "No such chat.");
  await env.DB.prepare("INSERT OR IGNORE INTO chat_blocks (player_id, blocked_id, channel_id, created_at) VALUES (?, ?, ?, ?)")
    .bind(me.id, other.player_id, c.id, nowIso()).run();
  return json({ ok: true });
}

/** GET /api/chat/blocks — who I've blocked, named as they were in the chat I blocked them from. */
async function listBlocks(env: ChatEnv, me: Player) {
  const { results } = await env.DB.prepare("SELECT blocked_id, channel_id, created_at FROM chat_blocks WHERE player_id = ? ORDER BY created_at DESC")
    .bind(me.id).all<{ blocked_id: number; channel_id: number | null; created_at: string }>();
  const chans = new Map((await channelRows(env, me.id, results.flatMap((r) => (r.channel_id ? [r.channel_id] : [])))).map((c) => [c.id, channelInfo(c)]));
  return json({
    blocks: results.map((r) => ({ channel: r.channel_id, label: (r.channel_id && chans.get(r.channel_id)?.label) || "A player", at: r.created_at })),
  });
}

/** POST /api/chat/unblock {channel} */
async function unblock(env: ChatEnv, me: Player, request: Request) {
  const channel = Number((await readBody(request)).channel);
  const other = await env.DB.prepare("SELECT player_id FROM chat_members WHERE channel_id = ? AND player_id != ?").bind(channel, me.id).first<{ player_id: number }>();
  if (!other || !(await isMember(env, channel, me.id))) throw new HttpError(404, "No such chat.");
  await env.DB.prepare("DELETE FROM chat_blocks WHERE player_id = ? AND blocked_id = ?").bind(me.id, other.player_id).run();
  return json({ ok: true });
}

// ---------------------------------------------------------------- router

/** Handles /api/chat/*. Returns null for other paths. */
export async function handleChat(request: Request, env: ChatEnv): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  if (!/^\/api\/chat(\/|$)/.test(path)) return null;

  try {
    // Cross-site requests are blocked, WebSocket handshakes included (they're GETs).
    const origin = request.headers.get("origin");
    if (origin && origin !== url.origin) throw new HttpError(403, "Cross-site request blocked.");
    const me = await currentPlayer(request, env);
    if (!me) throw new HttpError(401, "Log in first.");

    // Live delivery. The browser connects here; the socket is held by a Durable Object.
    if (method === "GET" && path === "/api/chat/live") {
      if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") throw new HttpError(426, "WebSocket only.");
      return hub(env, me.id).fetch(new Request("https://hub/connect", request));
    }
    const live = path.match(/^\/api\/chat\/games\/([a-z0-9]{6,16})\/live$/);
    if (method === "GET" && live) {
      if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") throw new HttpError(426, "WebSocket only.");
      await gameAccess(env, live[1], me);
      return env.GAME.get(env.GAME.idFromName(live[1])).fetch(new Request(`https://game/connect?player=${me.id}`, request));
    }

    if (method === "GET" && path === "/api/chat/channels") return await listChannels(env, me);
    if (method === "GET" && path === "/api/chat/messages") return await listMessages(env, me, url);
    if (method === "GET" && path === "/api/chat/players") return await findPlayers(env, me, url);
    if (method === "GET" && path === "/api/chat/blocks") return await listBlocks(env, me);
    if (method === "POST" && path === "/api/chat/messages") return await postMessage(env, me, request);
    if (method === "POST" && path === "/api/chat/read") return await markRead(env, me, request);
    if (method === "POST" && path === "/api/chat/direct") return await openDirect(env, me, request);
    if (method === "POST" && path === "/api/chat/block") return await block(env, me, request);
    if (method === "POST" && path === "/api/chat/unblock") return await unblock(env, me, request);
    if (method === "POST" && path === "/api/chat/announce") return await announce(env, me, request);
    const m = path.match(/^\/api\/chat\/messages\/(\d+)\/(edit|delete)$/);
    if (method === "POST" && m) {
      return m[2] === "edit" ? await editMessage(env, me, Number(m[1]), request) : await deleteMessage(env, me, Number(m[1]));
    }
    return json({ error: "not found" }, 404);
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status);
    if (isLimitError(err)) return limitResponse();
    console.error("chat error", err);
    return json({ error: "Something went wrong." }, 500);
  }
}
