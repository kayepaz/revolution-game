// Draws a map and a game's board state as inline SVG (MAPS.md).
// Map look (sea, borders, connectors) matches the map viewer.

import { esc } from "/js/common.js";

const THEME = {
  "global-conquest": { s0: "#e3eef5", s1: "#c3d9e8", bd: "#ffffff", bw: 1.1, cn: "#3d5266" },
  "canadian-separation": { s0: "#edf3f6", s1: "#d3e2ea", bd: "#ffffff", bw: 1.3, cn: "#3d5266" },
  "henon-harga": { s0: "#f4f7fc", s1: "#dfe8f6", bd: "#2a2440", bw: 1, cn: "#2a2440", halo: "#3d5bd9" },
  "shapes": { s0: "#faf8f3", s1: "#ece8de", bd: "#2b2a33", bw: 2.4, cn: "#2b2a33" },
  "united-states-of-advertising": { s0: "#2c4470", s1: "#1d2f50", bd: "#1b1d22", bw: 1, cn: "#e8eef7", dc: "#4a4f5a", ds: "#30343c" },
};

/** Ten distinguishable player colours, by turn order. */
export const PLAYER_COLOURS = ["#d7263d", "#1b6ef3", "#f2a516", "#7a3fd1", "#16a085", "#e8590c", "#c2185b", "#2f9e44", "#5c6f82", "#8d6e63"];
const FOGGED = "#8a8f98";

function mix(a, b, w = 0.62) {
  const h = (x) => [1, 3, 5].map((i) => parseInt(x.slice(i, i + 2), 16));
  const p = h(a), q = h(b);
  return "#" + p.map((v, i) => Math.round(v * w + q[i] * (1 - w)).toString(16).padStart(2, "0")).join("");
}

const mapCache = {};
export async function loadMap(slug) {
  if (!mapCache[slug]) {
    const res = await fetch(`/api/maps/${slug}`);
    if (!res.ok) throw new Error("Couldn't load the map.");
    mapCache[slug] = await res.json();
  }
  return mapCache[slug];
}

/** colourOf(playerId) for a board view, by turn order. */
export function colourFor(board) {
  const idx = new Map(board.turnOrder.map((id, i) => [id, i]));
  return (id) => (id === null || id === undefined ? FOGGED : PLAYER_COLOURS[idx.get(id) % PLAYER_COLOURS.length]);
}

/** Returns SVG markup for the board. `board` is the /api/games/:id/board response. */
export function boardSvg(map, board) {
  const t = THEME[map.slug] ?? THEME["shapes"], [, , W, H] = map.viewBox;
  const colour = colourFor(board);
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(map.name)} board"><defs>
  <radialGradient id="sea" cx="50%" cy="45%" r="75%"><stop offset="0" stop-color="${t.s0}"/><stop offset="1" stop-color="${t.s1}"/></radialGradient>
  <filter id="sh" x="-5%" y="-5%" width="110%" height="110%"><feGaussianBlur in="SourceAlpha" stdDeviation="2.2"/><feOffset dy="1.6"/><feComponentTransfer><feFuncA type="linear" slope=".28"/></feComponentTransfer><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter>
  <filter id="halo" x="-10%" y="-10%" width="120%" height="120%"><feMorphology operator="dilate" radius="5" in="SourceAlpha"/><feGaussianBlur stdDeviation="7" result="g"/><feFlood flood-color="${t.halo || "#000"}" flood-opacity=".55"/><feComposite in2="g" operator="in"/></filter></defs>
  <rect width="${W}" height="${H}" fill="url(#sea)"/>`;
  if (map.decor) s += `<path d="${map.decor}" fill="${t.dc}" stroke="${t.ds || "none"}" fill-rule="evenodd"/>`;
  if (t.halo) s += `<g filter="url(#halo)">${map.countries.map((c) => `<path d="${c.path}" fill-rule="evenodd"/>`).join("")}</g>`;
  s += `<g stroke="${t.cn}" stroke-width="2" stroke-linecap="round" fill="none">` + map.connectors.map((c) => {
    const segs = c.wrap ? [c.aStub, c.bStub] : [c.line];
    return segs.map(([[a, b], [p, q]]) => `<line x1="${a}" y1="${b}" x2="${p}" y2="${q}" stroke-dasharray="1 6" opacity=".75"/>`).join("");
  }).join("") + "</g>";
  s += `<g filter="url(#sh)" stroke="${t.bd}" stroke-width="${t.bw}" stroke-linejoin="round">` + map.countries.map((c) => {
    const st = board.countries[c.id];
    const owner = st ? st.owner : null;
    const fill = owner === null ? mix(FOGGED, c.color, 0.7) : mix(colour(owner), c.color, 0.8);
    return `<path class="c" data-id="${c.id}" fill="${fill}" fill-rule="evenodd" d="${c.path}"/>`;
  }).join("") + "</g>";
  s += '<g font-family="system-ui,sans-serif" font-weight="800" text-anchor="middle" pointer-events="none">' + map.countries.map((c) => {
    const st = board.countries[c.id];
    if (!st || (st.owner === null && !st.troops)) return ""; // unclaimed (draft) or fully fogged
    const [x, y] = c.label, r = Math.max(9, Math.min(13, c.labelRoom));
    const text = st.troops === null ? "?" : st.troops;
    return `<circle cx="${x}" cy="${y}" r="${r}" fill="${colour(st.owner)}" stroke="#fff" stroke-width="2"/><text x="${x}" y="${y + r * 0.38}" font-size="${r * 1.05}" fill="#fff">${text}</text>`;
  }).join("") + "</g></svg>";
  return s;
}
