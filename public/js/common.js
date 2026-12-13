// Shared helpers for the logged-in pages.

import { isDailyLimit, limitError } from "/js/limits.js";
import { getPack, isMuted, setMuted } from "/js/sound.js";

export const $ = (id) => document.getElementById(id);
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { /* not JSON, e.g. Cloudflare's own error page */ }
  if (res.status === 401) { location.href = "/login.html"; throw new Error("Log in first."); }
  if (!res.ok && isDailyLimit(res.status, text, data)) throw limitError(data.resetsAt);
  if (!res.ok) { const e = new Error(data.error || `Something went wrong (${res.status}).`); e.status = res.status; throw e; }
  return data;
}

export function say(el, text, kind = "") {
  el = typeof el === "string" ? $(el) : el;
  el.textContent = text; el.className = "msg " + kind;
}

/** FR-11: an envelope for the Messages button. It draws in the text colour, so it matches the other links. */
const MAIL_ICON = `<svg class="mail-icon" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false" fill="none"
  stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="3" y="5.5" width="18" height="13" rx="2"/><path d="m3.8 6.6 8.2 6.6 8.2-6.6"/></svg>`;

/** The speaker for the mute button (§13.2): sound waves, or a cross when muted. Text colour, like the envelope. */
const SPEAKER = (muted) => `<svg class="mail-icon" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false" fill="none"
  stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/>${muted
    ? '<path d="m15.5 9.5 5 5m0-5-5 5"/>'
    : '<path d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11"/>'}</svg>`;

/**
 * The mute button left of Messages. A toggle (aria-pressed = muted); it doesn't change the
 * sound pack. With the pack set to Off there's nothing to mute, so it links to Preferences.
 */
function renderMute() {
  const off = getPack() === "off", muted = isMuted();
  let el = document.getElementById("mute-btn");
  if (el && (el.tagName === "A") !== off) { el.remove(); el = null; } // button ↔ link
  if (!el) {
    document.getElementById("chat-btn")?.insertAdjacentHTML("beforebegin", off
      ? `<a id="mute-btn" class="chat-btn" href="/preferences.html#sounds"><span class="ico"></span><span class="visually-hidden">Sounds are off: choose a sound pack</span></a>`
      : `<button type="button" id="mute-btn" class="chat-btn"><span class="ico"></span><span class="visually-hidden">Mute sounds</span></button>`);
    el = $("mute-btn");
    if (!el) return;
    if (!off) el.addEventListener("click", () => setMuted(!isMuted()));
  }
  el.querySelector(".ico").innerHTML = SPEAKER(off || muted);
  if (off) { el.title = "Sounds are off: choose a sound pack"; return; }
  el.setAttribute("aria-pressed", String(muted));
  el.title = muted ? "Sounds muted: click to unmute" : "Mute sounds";
}

/**
 * FR-7: a rating as shown beside a name: "1520", or "1520?" while it's provisional (fewer than 5 rated games).
 * `change`, if given, adds the last game's change ("+18").
 */
export function ratingHtml(rating, provisional, change = null) {
  if (rating == null) return "";
  const title = provisional ? "Rating (provisional: fewer than 5 rated games)" : "Rating";
  const ch = change == null ? "" : ` <span class="rating-change ${change > 0 ? "up" : change < 0 ? "down" : ""}" title="Rating change in this game">${change > 0 ? "+" : change < 0 ? "−" : "±"}${Math.abs(change)}</span>`;
  return `<span class="rating" title="${title}">${rating}${provisional ? "?" : ""}</span>${ch}`;
}

/** FR-3: a trophy for each tournament a player has won, beside their name. */
export function trophyHtml(n) {
  if (!n) return "";
  const label = `Won ${n} ${n === 1 ? "tournament" : "tournaments"}`;
  return ` <span class="trophy" title="${label}" aria-label="${label}">🏆${n > 1 ? `×${n}` : ""}</span>`;
}

/** FR-3: the line on a tournament game saying which tournament and round it's part of. */
export function tournamentTag(t) {
  return t ? `<div class="tourney-tag">🏆 Tournament game: <a href="/tournament.html?id=${encodeURIComponent(t.id)}">${esc(t.name)}</a> · ${esc(t.label)}</div>` : "";
}

/**
 * The top bar, the same on every page. `current` underlines the page you're on:
 * "menu", "stats", "preferences" or "admin". Logged out (player null), it offers Log in.
 */
export function renderNav(player, current) {
  const nav = document.querySelector(".top nav");
  if (!nav) return;
  // Creating a game and the game page belong to Games, so Games is underlined there too.
  // aria-current="page" marks the page itself; "true" marks the section you're in.
  const section = { create: "menu", game: "menu" }[current] ?? current;
  const link = (href, key, text) =>
    `<a href="${href}"${current === key ? ' aria-current="page"' : section === key ? ' aria-current="true"' : ""}>${text}</a>`;
  nav.innerHTML = player
    ? `${link("/menu.html", "menu", "Games")}
      ${link("/players.html", "players", "Players")}
      ${link("/leaderboard.html", "leaderboard", "Leaderboard")}
      ${link("/tournaments.html", "tournaments", "Tournaments")}
      ${link("/stats.html", "stats", "Dice stats")}
      ${link("/changes.html", "changes", "Changes")}
      ${link("/preferences.html", "preferences", "Preferences")}
      ${player.isAdmin ? link("/admin.html", "admin", "Admin") : ""}
      <button type="button" id="logout">Log out</button>`
    : `${link("/stats.html", "stats", "Dice stats")} ${link("/changes.html", "changes", "Changes")} <a href="/login.html">Log in</a>`;
  if (!player) return;
  // FR-11: Messages sits after the links, at the far right of the bar (on phones, the far right of the title row).
  if (!document.getElementById("chat-btn")) {
    nav.insertAdjacentHTML("afterend", `<button type="button" id="chat-btn" class="chat-btn" title="Messages">${MAIL_ICON}<span class="visually-hidden">Messages</span><span class="chat-count" hidden></span></button>`);
  }
  // The mute button, just left of Messages; redrawn when the sound pack or mute changes, in any tab.
  renderMute();
  addEventListener("rg-sound", renderMute);
  $("logout").onclick = async () => { await api("/api/auth/logout", {}).catch(() => {}); location.href = "/login.html"; };
  // Who's active (RULES.md §2.5).
  import("/js/activity.js").then((m) => m.trackActivity()).catch(() => {});
  // The Messages drawer, on every logged-in page (RULES.md §13.1).
  import("/js/chat.js").then((m) => m.startChat(player)).catch((e) => console.error("chat", e));
}

/** Loads the logged-in player and fills in the top bar. Redirects to login if needed. */
export async function initPage(current) {
  const { player } = await api("/api/me");
  renderNav(player, current);
  return player;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function duration(days) {
  if (days < 1) return plural(Math.round(days * 24), "hour");
  if (Number.isInteger(days)) return plural(days, "day");
  const h = Math.round(days * 24);
  return h % 24 === 0 ? plural(h / 24, "day") : `${Math.floor(h / 24)} d ${h % 24} h`;
}

export const DICE = { d6: "1D6", d12: "1D12", d100: "1D100", random: "Random" };
export const FOG = { off: "Off", troops: "Troops hidden", full: "Full fog" };

/** One-line description of the main settings. */
export function shortSettings(c) {
  const timer = c.turnMode === "sequential" ? `${duration(c.skipTimerDays)} per turn` : `${duration(c.turnTimerDays)} per round`;
  const bits = [c.turnMode === "sequential" ? "Sequential" : "Non-sequential", timer, DICE[c.dice]];
  if (c.fog !== "off") bits.push(FOG[c.fog]);
  if (c.anonymous) bits.push("Anonymous");
  if (c.assignment === "draft") bits.push("Draft");
  return bits.join(" · ");
}

/** §8.3 set values, e.g. "5, 7, 9, 11, 13, 15, then 15". */
export function setValues(c) {
  const vals = [];
  const steps = c.maxCardIncreases > 0 ? c.maxCardIncreases : 5;
  for (let i = 0; i <= steps; i++) vals.push(c.armiesPerSet + c.cardIncrement * i);
  if (c.cardIncrement === 0) return `always ${c.armiesPerSet}`;
  return c.maxCardIncreases > 0 ? `${vals.join(", ")}, then stays at ${vals.at(-1)}` : `${vals.join(", ")} … (no cap)`;
}

/** Full settings as [label, value] pairs (RULES.md §3). */
export function allSettings(c, mapName) {
  return [
    ["Map", mapName],
    // Style (§3): only Single exists until Team games (FR-9), so it's shown only when it says something.
    ...(c.style && c.style !== "single" ? [["Style", c.style === "team" ? "Team" : c.style]] : []),
    ["Players", c.minPlayers === c.maxPlayers ? `${c.maxPlayers}` : `${c.minPlayers}–${c.maxPlayers}`],
    ["Turn mode", c.turnMode === "sequential" ? "Sequential (one at a time)" : "Non-sequential (everyone each round)"],
    [c.turnMode === "sequential" ? "Skip timer" : "Turn timer", duration(c.turnMode === "sequential" ? c.skipTimerDays : c.turnTimerDays)],
    ["Removed after", c.maxConsecutiveSkips === 0 ? "Never" : `${plural(c.maxConsecutiveSkips, "skip")} in a row`],
    ["Dice", DICE[c.dice]],
    ["Countries", c.assignment === "deal" ? "Random deal" : "Players pick (snake draft)"],
    ["Attacks per turn", c.attacksPerTurn],
    ["Fortifications per turn", c.fortificationsPerTurn],
    ["Fortifying", c.adjacentFortifyOnly ? "Adjacent countries only" : "Any connected path of your countries"],
    ["Min reinforcements", c.minReinforcements],
    ["Starting troops", `${c.startingTroops} per country`],
    ["Card sets worth", setValues(c)],
    ["Card country bonus", `+${c.cardCountryBonus}`],
    ["Starting cards", c.startingCards],
    ["Cash after a knockout", c.cashAfterKnockout ? "Any set, straight away" : "Only with 10 or more cards"],
    ["Fog of war", FOG[c.fog]],
    ["Anonymous", c.anonymous ? "Yes" : "No"],
    ["Spectators", c.noSpectatorsUntilFinished ? "Only after it ends" : "Allowed"],
  ];
}

export function settingsList(c, mapName) {
  return `<dl class="settings">${allSettings(c, mapName).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>`;
}

export function ago(iso) {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 90) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return plural(Math.round(s / 3600), "hour") + " ago";
  return plural(Math.round(s / 86400), "day") + " ago";
}
