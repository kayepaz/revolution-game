// Chat and messages (RULES.md §13.1): the Messages drawer on every page, and the
// game chat beside the board. Both read from one store and get new messages
// instantly over WebSockets.

import { api, esc } from "/js/common.js";
import { ask, askText, tell } from "/js/dialog.js";
import { play } from "/js/sound.js";
import { notify } from "/js/notify.js";

// ---------------------------------------------------------------- store

const msgs = new Map();      // message id → message
const chans = new Map();     // channel id → { id, kind, label, gameId, canPost, unread }
const mine = new Set();      // channels I'm part of (shown in the drawer)
const listeners = new Set(); // re-render callbacks
let me = null;
let gameChannel = null;      // the game chat shown beside the board, on the game page

if (!document.querySelector('link[href="/css/chat.css"]')) {
  document.head.insertAdjacentHTML("beforeend", '<link rel="stylesheet" href="/css/chat.css">');
}

const changed = () => listeners.forEach((f) => f());
function addChannels(list) { for (const c of list ?? []) chans.set(c.id, { unread: 0, ...chans.get(c.id), ...c }); }
function addMessages(list) { for (const m of list ?? []) msgs.set(m.id, m); }

function fmtTime(iso) {
  const d = new Date(iso), now = new Date();
  const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === now.toDateString() ? time : `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${time}`;
}

/** Text with links made clickable and line breaks kept. */
const textHtml = (s) => esc(s).replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)"']/g, (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`).replace(/\n/g, "<br>");
// FR-28: System messages can end with a page on this site, like "/tournament.html?id=…": show it as a link.
const SITE_PAGES = { "/tournament.html": "Open the tournament", "/tournaments.html": "Tournaments", "/changes.html": "Changes", "/leaderboard.html": "Leaderboard" };
const systemHtml = (s) => textHtml(s).replace(/(^|\s)(\/[a-z-]+\.html)(\?[\w=&%.;-]*)?(?=[\s.,;!?)]|$)/g, (all, pre, page, query = "") =>
  `${pre}<a href="${page}${query}">${SITE_PAGES[page] ?? `${page}${query}`}</a>`);

/** One line: [Channel] time  Name: text. Own messages get Edit / Delete, admins can delete any. */
function lineHtml(m, { showChannel }) {
  const c = chans.get(m.channelId);
  const tag = showChannel ? `<button type="button" class="ch-tag ch-${c?.kind ?? "game"}" data-filter="${m.channelId}" title="Show only this chat">${esc(c?.label ?? "Chat")}</button>` : "";
  const who = m.author === null ? "" : m.author.me
    ? `<b class="who me">You</b>: `
    : `<button type="button" class="who" data-dm='${esc(JSON.stringify(m.author.id ? { player: m.author.id } : { game: c?.gameId, slot: m.author.slot }))}' title="Message ${esc(m.author.name)}">${esc(m.author.name)}</button>: `;
  const body = m.deleted
    ? `<i class="muted">${m.deleted === "admin" ? "Message removed by an admin." : "Message deleted."}</i>`
    : `${(m.author === null ? systemHtml : textHtml)(m.body)}${m.editedAt ? ` <span class="muted small">(edited)</span>` : ""}${m.gameId && m.author === null ? ` <a href="/game.html?id=${esc(m.gameId)}">Open game</a>` : ""}`;
  const acts = m.deleted ? "" : [
    m.author?.me ? `<button type="button" data-edit="${m.id}">Edit</button>` : "",
    m.author?.me || me?.isAdmin ? `<button type="button" data-delete="${m.id}">Delete</button>` : "",
  ].join("");
  return `<li data-id="${m.id}" class="${m.author === null ? "sys" : ""}">
    <div class="meta">${tag}<time datetime="${esc(m.at)}">${fmtTime(m.at)}</time>${acts ? `<span class="acts">${acts}</span>` : ""}</div>
    <div class="text">${who}<span class="body">${body}</span></div></li>`;
}

// ---------------------------------------------------------------- live sockets

/** A WebSocket that reconnects (with back-off) and keeps itself alive with pings. */
function liveSocket(path, { onMessage, onOpen, onClose }) {
  let ws, wait = 1000, ping;
  const open = () => {
    ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${path}`);
    ws.onopen = () => { wait = 1000; ping = setInterval(() => ws.readyState === 1 && ws.send("ping"), 25000); onOpen?.(); };
    ws.onmessage = (e) => { if (e.data === "pong") return; try { onMessage(JSON.parse(e.data)); } catch { /* ignore */ } };
    ws.onclose = () => { clearInterval(ping); onClose?.(); setTimeout(open, wait); wait = Math.min(wait * 2, 30000); };
  };
  open();
}

function onLive(data) {
  // Some messages were marked read elsewhere (e.g. "your turn" notices once you play that game): recount.
  if (data.type === "unread") { refreshChannels().catch(() => {}); return; }
  if (!data.message) return;
  const isNew = !msgs.has(data.message.id);
  if (data.channel) { addChannels([data.channel]); mine.add(data.channel.id); }
  addMessages([data.message]);
  if (isNew && data.type === "message" && !data.message.author?.me && mine.has(data.message.channelId)) {
    const c = chans.get(data.message.channelId);
    if (drawer.isReading(c.id)) markRead(c.id); else { c.unread = (c.unread ?? 0) + 1; }
    messageSound(data.message, c, data.notice);
    browserAlert(data.message, c, data.notice);
    // A notice about a game (your turn, started, ended, someone joined…): pages that list games refresh them.
    if (data.message.author === null && data.message.gameId) {
      dispatchEvent(new CustomEvent("rg:game-notice", { detail: { gameId: data.message.gameId, notice: data.notice } }));
    }
  }
  changed();
}

// ---------------------------------------------------------------- sounds (§13.2)

const pendingNotice = new Map(); // game id → sound, for notices that arrive together

/**
 * A new message: "turn" for your-turn notices, otherwise "message". Notices for one game
 * that arrive together (game started + your turn) make one sound, the turn if there is one.
 * No sound for a chat you're looking at right now.
 */
function messageSound(m, c, notice) {
  if (m.author === null) {
    const key = m.gameId ?? `m${m.id}`, sound = notice === "turn" ? "turn" : "message";
    if (pendingNotice.has(key)) { if (sound === "turn") pendingNotice.set(key, sound); return; }
    pendingNotice.set(key, sound);
    setTimeout(() => {
      const s = pendingNotice.get(key);
      pendingNotice.delete(key);
      // The game page plays the turn sound from the board too; `once` keeps it to one.
      play(s, s === "turn" && m.gameId ? { once: `turn:${m.gameId}`, within: 10000 } : { once: `msg:${m.id}` });
    }, 300);
    return;
  }
  if (!document.hidden && (drawer.isReading(c.id) || gameChannel === c.id)) return;
  play("message", { once: `msg:${m.id}` });
}

// ---------------------------------------------------------------- browser notifications (§13)

/** The alerts-grid row a System notice belongs to. */
const NOTICE_ROW = { turn: "turn", round: "turn", gameStart: "gameStart", gameEnd: "gameEnd", inactivity: "inactivity", join: "join" };

/** A new message: a browser notification if the player turned that alert on for "Browser". */
function browserAlert(m, c, notice) {
  const on = (row) => !!me?.alerts?.[row]?.browser;
  if (m.author === null) {
    const row = NOTICE_ROW[notice];
    if (!row || !on(row)) return;
    const href = m.gameId ? `/game.html?id=${encodeURIComponent(m.gameId)}` : undefined;
    if (row === "inactivity") {
      // Same key and tag as the game page's own countdown alert (play.js), so it shows once.
      return notify({ key: `timeout:${m.gameId}`, tag: `rg-timeout-${m.gameId}`, body: m.body, href, within: 10 * 60_000 });
    }
    // One per game at a time: "your turn" replaces "game started" when they come together.
    return notify({ key: `msg:${m.id}`, tag: m.gameId ? `rg-game-${m.gameId}` : `rg-msg-${m.id}`, body: m.body, href });
  }
  if (c.kind !== "direct" || !on("dm")) return;
  notify({
    key: `msg:${m.id}`, tag: `rg-chat-${c.id}`, title: `Message from ${c.label}`,
    body: m.body.length > 200 ? `${m.body.slice(0, 200)}…` : m.body,
    onClick: () => drawer.open(c.id),
  });
}

async function markRead(channel) {
  const c = channel === null ? null : chans.get(channel);
  if (channel === null) for (const x of chans.values()) x.unread = 0; else if (c) c.unread = 0;
  changed();
  await api("/api/chat/read", { channel }).catch(() => {});
}

async function refreshChannels() {
  const r = await api("/api/chat/channels");
  mine.clear();
  for (const c of r.channels) { chans.set(c.id, { ...chans.get(c.id), ...c }); mine.add(c.id); }
  changed();
}

export async function openDirect(target) {
  const r = await api("/api/chat/direct", target);
  addChannels([r.channel]); mine.add(r.channel.id);
  drawer.open(r.channel.id);
}

async function editMessage(id) {
  const m = msgs.get(id);
  const body = await askText("Edit your message", { label: "Message", value: m.body, maxLength: 1000 });
  if (body === null || !body.trim() || body.trim() === m.body) return;
  try { addMessages([(await api(`/api/chat/messages/${id}/edit`, { body })).message]); changed(); } catch (e) { tell("Couldn't edit the message", e.message); }
}

async function deleteMessage(id) {
  if (!(await ask("Delete this message?", "", { ok: "Delete", danger: true }))) return;
  try { await api(`/api/chat/messages/${id}/delete`, {}); msgs.set(id, { ...msgs.get(id), body: "", deleted: msgs.get(id).author?.me ? "author" : "admin" }); changed(); }
  catch (e) { tell("Couldn't delete the message", e.message); }
}

/** Clicks shared by the drawer and the game panel. Returns true if handled. */
function commonClick(e) {
  const t = e.target.closest("button[data-edit],button[data-delete],button[data-dm]");
  if (!t) return false;
  if (t.dataset.edit) editMessage(Number(t.dataset.edit));
  else if (t.dataset.delete) deleteMessage(Number(t.dataset.delete));
  else openDirect(JSON.parse(t.dataset.dm)).catch((err) => tell("Couldn't open the chat", err.message));
  return true;
}

/**
 * Enter sends, Shift+Enter is a new line. While an input method (Japanese, Chinese, Korean…)
 * is composing, Enter confirms the characters instead, so it must not send. Safari reports the
 * confirming Enter with isComposing already false, but always with keyCode 229.
 */
function composer(form, send) {
  const box = form.querySelector("textarea"), msg = form.querySelector(".chat-err");
  box.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.shiftKey) return;
    e.preventDefault();
    if (e.isComposing || e.keyCode === 229) return;
    form.requestSubmit();
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = box.value.trim();
    if (!body) return;
    const btn = form.querySelector("button[type=submit]");
    btn.disabled = true; msg.textContent = "";
    try {
      const r = await send(body);
      addChannels([r.channel]); mine.add(r.channel.id); addMessages([r.message]);
      box.value = ""; changed();
    } catch (err) { msg.textContent = err.message; }
    btn.disabled = false; box.focus();
  });
}

// ---------------------------------------------------------------- drawer (every page)

const drawer = {
  el: null, filter: null, loaded: new Set(), more: new Map(),
  isOpen() { return this.el && !this.el.hidden; },
  isReading(channel) { return this.isOpen() && !document.hidden && (this.filter === null || this.filter === channel); },

  mount() {
    // Pages with the shared nav get the button first in it; the older pages beside their Log out button.
    // The button is part of the shared top bar (renderNav in common.js).
    const btn = document.getElementById("chat-btn");
    if (!btn) return;
    btn.onclick = () => (this.isOpen() ? this.close() : this.open(this.filter));

    this.el = document.createElement("aside");
    this.el.className = "chat-drawer"; this.el.hidden = true;
    this.el.setAttribute("aria-label", "Messages");
    this.el.innerHTML = `
      <div class="chat-head">
        <h2>Messages</h2>
        <button type="button" class="chat-x" aria-label="Close">×</button>
      </div>
      <div class="chat-tools">
        <select class="chat-filter" aria-label="Show"></select>
        <button type="button" class="btn chat-new">New chat</button>
      </div>
      <div class="chat-find" hidden>
        <input type="text" placeholder="Player name" aria-label="Find a player" autocomplete="off">
        <ul class="chat-found"></ul>
      </div>
      <div class="chat-bar" hidden></div>
      <div class="chat-scroll"><button type="button" class="chat-older" hidden>Show older messages</button><ol class="chat-list"></ol></div>
      <form class="chat-compose" hidden>
        <textarea rows="2" maxlength="1000" placeholder="Write a message…" aria-label="Message"></textarea>
        <button type="submit" class="btn primary">Send</button>
        <p class="chat-err" role="status"></p>
      </form>
      <p class="chat-hint muted small">Choose a chat in the list above to reply.</p>`;
    document.body.append(this.el);

    const $$ = (s) => this.el.querySelector(s);
    $$(".chat-x").onclick = () => this.close();
    $$(".chat-filter").onchange = (e) => this.show(e.target.value === "" ? null : Number(e.target.value));
    $$(".chat-older").onclick = () => this.load(this.filter, true);
    $$(".chat-new").onclick = () => { const f = $$(".chat-find"); f.hidden = !f.hidden; if (!f.hidden) f.querySelector("input").focus(); };
    let findTimer;
    $$(".chat-find input").oninput = (e) => {
      clearTimeout(findTimer);
      findTimer = setTimeout(async () => {
        const { players } = await api(`/api/chat/players?q=${encodeURIComponent(e.target.value)}`).catch(() => ({ players: [] }));
        $$(".chat-found").innerHTML = players.map((p) => `<li><button type="button" data-dm='${esc(JSON.stringify({ player: p.id }))}'>${esc(p.name)}</button></li>`).join("");
      }, 250);
    };
    $$(".chat-found").onclick = (e) => { if (commonClick(e)) $$(".chat-find").hidden = true; };
    $$(".chat-list").onclick = (e) => {
      const f = e.target.closest("[data-filter]");
      if (f) return this.show(Number(f.dataset.filter));
      commonClick(e);
    };
    $$(".chat-bar").onclick = async (e) => {
      const b = e.target.closest("[data-block]");
      if (!b) return;
      const blocking = b.dataset.block === "1";
      if (blocking && !(await ask("Block this player?", "They won't be able to message you, and you won't see their messages anywhere.", { ok: "Block", danger: true }))) return;
      try { await api(blocking ? "/api/chat/block" : "/api/chat/unblock", { channel: this.filter }); chans.get(this.filter).blocked = blocking; changed(); }
      catch (err) { tell(blocking ? "Couldn't block" : "Couldn't unblock", err.message); }
    };
    composer($$(".chat-compose"), (body) => api("/api/chat/messages", { channel: this.filter, body }));
    // Esc closes the drawer, but not when it was pressed to close a dialog opened on top of it.
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && this.isOpen() && !e.target.closest?.("dialog")) this.close(); });
    document.addEventListener("visibilitychange", () => { if (this.isOpen() && !document.hidden) this.readVisible(); });
    listeners.add(() => this.render());
  },

  async open(filter = null) {
    this.el.hidden = false;
    document.body.classList.add("chat-open");
    await this.show(filter);
  },
  close() { this.el.hidden = true; document.body.classList.remove("chat-open"); },

  async show(filter) {
    this.filter = filter;
    if (!this.loaded.has(filter ?? "all")) await this.load(filter);
    this.render(true);
    this.readVisible();
  },

  readVisible() {
    const unread = this.filter === null ? [...mine].some((id) => chans.get(id)?.unread) : chans.get(this.filter)?.unread;
    if (unread) markRead(this.filter);
  },

  async load(filter, older = false) {
    const key = filter ?? "all";
    const shown = this.visible();
    const before = older && shown.length ? `before=${shown[0].id}` : "";
    const q = [filter === null ? "" : `channel=${filter}`, before].filter(Boolean).join("&");
    try {
      const r = await api(`/api/chat/messages${q ? `?${q}` : ""}`);
      addChannels(r.channels); if (r.channel) { addChannels([r.channel]); }
      addMessages(r.messages);
      this.loaded.add(key); this.more.set(key, r.more);
      this.render(!older);
    } catch (err) { this.el.querySelector(".chat-err").textContent = err.message; }
  },

  visible() {
    return [...msgs.values()]
      .filter((m) => (this.filter === null ? mine.has(m.channelId) : m.channelId === this.filter))
      .sort((a, b) => a.id - b.id);
  },

  render(scrollDown = false) {
    if (!this.el) return;
    const $$ = (s) => this.el.querySelector(s);
    // Unread badge on the nav button.
    const unread = [...mine].reduce((n, id) => n + (chans.get(id)?.unread ?? 0), 0);
    const count = document.querySelector("#chat-btn .chat-count");
    count.hidden = unread === 0; count.textContent = unread > 99 ? "99+" : unread;
    if (this.el.hidden) return;

    const list = [...mine].map((id) => chans.get(id)).filter(Boolean)
      .sort((a, b) => (a.kind === "system" ? -1 : b.kind === "system" ? 1 : a.label.localeCompare(b.label)));
    const opt = (v, label, n) => `<option value="${v}"${(this.filter ?? "") === v ? " selected" : ""}>${esc(label)}${n ? ` (${n})` : ""}</option>`;
    const kinds = { system: "", game: "Game: ", direct: "" };
    $$(".chat-filter").innerHTML = opt("", "All messages", unread) + list.map((c) => opt(c.id, `${kinds[c.kind]}${c.label}`, c.unread)).join("");

    const c = this.filter === null ? null : chans.get(this.filter);
    const bar = $$(".chat-bar");
    bar.hidden = !c || c.kind === "system";
    if (c && c.kind === "direct") {
      bar.innerHTML = `<span>Direct chat with <b>${esc(c.label)}</b></span> <button type="button" class="linkish" data-block="${c.blocked ? 0 : 1}">${c.blocked ? "Unblock" : "Block"}</button>`;
    } else if (c && c.kind === "game") {
      bar.innerHTML = `<span>Game chat · <a href="/game.html?id=${esc(c.gameId)}">open the game</a></span>`;
    }
    $$(".chat-compose").hidden = !c || !c.canPost;
    $$(".chat-hint").hidden = !!c;
    if (c?.kind === "system") $$(".chat-hint").hidden = true;

    const scroller = $$(".chat-scroll");
    const atBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 40;
    const shown = this.visible();
    $$(".chat-list").innerHTML = shown.length
      ? shown.map((m) => lineHtml(m, { showChannel: this.filter === null })).join("")
      : `<li class="muted empty">${this.filter === null ? "No messages yet. Start a chat with “New chat”, or say hello in a game." : "No messages yet."}</li>`;
    $$(".chat-older").hidden = !this.more.get(this.filter ?? "all");
    if (scrollDown || atBottom) scroller.scrollTop = scroller.scrollHeight;
  },
};

// ---------------------------------------------------------------- game chat (game page)

/**
 * The game's chat beside the board. The same socket tells the board to update
 * (onBoard), so moves show up straight away.
 */
export function mountGameChat(container, gameId, { onBoard, onLive } = {}) {
  let channelId = null, more = false;
  container.classList.add("game-chat-panel");
  container.innerHTML = `
    <h3>Game chat</h3>
    <div class="chat-scroll game-chat"><button type="button" class="chat-older" hidden>Show older messages</button><ol class="chat-list"></ol></div>
    <form class="chat-compose">
      <textarea rows="2" maxlength="1000" placeholder="Say something to the table…" aria-label="Message"></textarea>
      <button type="submit" class="btn primary">Send</button>
      <p class="chat-err" role="status"></p>
    </form>`;
  const $$ = (s) => container.querySelector(s);

  const visible = () => [...msgs.values()].filter((m) => m.channelId === channelId).sort((a, b) => a.id - b.id);
  const render = (scrollDown = false) => {
    const scroller = $$(".chat-scroll");
    const atBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 40;
    const shown = visible();
    $$(".chat-list").innerHTML = shown.length ? shown.map((m) => lineHtml(m, { showChannel: false })).join("") : `<li class="muted empty">No messages yet.</li>`;
    $$(".chat-older").hidden = !more;
    if (scrollDown || atBottom) scroller.scrollTop = scroller.scrollHeight;
  };
  const readIfSeen = () => { if (channelId && !document.hidden && mine.has(channelId) && chans.get(channelId)?.unread) markRead(channelId); };

  async function load(older = false) {
    const shown = visible();
    const r = await api(`/api/chat/messages?game=${encodeURIComponent(gameId)}${older && shown.length ? `&before=${shown[0].id}` : ""}`);
    channelId = gameChannel = r.channel.id; more = r.more;
    addChannels([r.channel]); addMessages(r.messages);
    render(!older); readIfSeen();
  }
  $$(".chat-older").onclick = () => load(true);
  $$(".chat-list").onclick = (e) => commonClick(e);
  composer($$(".chat-compose"), (body) => api("/api/chat/messages", { game: gameId, body }));
  listeners.add(() => { render(); readIfSeen(); });
  document.addEventListener("visibilitychange", readIfSeen);

  load().catch((err) => { $$(".chat-err").textContent = err.message; });
  liveSocket(`/api/chat/games/${encodeURIComponent(gameId)}/live`, {
    onMessage: (data) => {
      if (data.type === "board") return onBoard?.(data.seq);
      if (data.type === "deleted") { location.replace("/menu.html"); return; } // an admin deleted this game
      if (data.message) { addMessages([data.message]); changed(); }
    },
    onOpen: () => { onLive?.(true); if (channelId) load().catch(() => {}); },
    onClose: () => onLive?.(false),
  });
}

// ---------------------------------------------------------------- start

/** Called by initPage on every logged-in page. */
export async function startChat(player) {
  me = player;
  drawer.mount();
  await refreshChannels().catch(() => {});
  let first = true;
  liveSocket("/api/chat/live", {
    onMessage: onLive,
    // After a reconnect, catch up on anything missed while offline.
    onOpen: () => {
      if (first) { first = false; return; }
      drawer.loaded.clear();
      refreshChannels().then(() => drawer.isOpen() && drawer.show(drawer.filter)).catch(() => {});
    },
  });
  // Links from alert emails: /menu.html?chat=<channel id>
  const want = new URLSearchParams(location.search).get("chat");
  if (want) drawer.open(Number(want));
}
