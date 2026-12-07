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

/**
 * FR-24: player colour palettes (RULES.md §13.3). Each colour-blind palette was picked by simulating that type
 * (Machado 2009, OKLab): every pair of its ten colours stays at least 12 apart (ΔE×100) for that type, and
 * 15 for normal vision, and away from every map's sea. "mono" is ten greys, so patterns and shapes are always on.
 */
export const PALETTES = {
  default: { name: "Default", colours: PLAYER_COLOURS },
  protanopia: { name: "Protanopia", note: "red-weak", colours: ["#51f75c", "#2807be", "#c5b82d", "#891905", "#9095fd", "#546221", "#6351fb", "#888d29", "#7eb7b4", "#726f96"] },
  deuteranopia: { name: "Deuteranopia", note: "green-weak", colours: ["#f2cd6f", "#2807be", "#fd8706", "#4b59fe", "#692f1a", "#719eff", "#6c651f", "#fd74b7", "#8a5296", "#de4e4e"] },
  tritanopia: { name: "Tritanopia", note: "blue-yellow", colours: ["#44ed51", "#610c85", "#f1aa92", "#5d6b2b", "#fd5daf", "#397dd4", "#c90c27", "#97a8e4", "#a419bf", "#ac866c"] },
  mono: { name: "No colour", note: "greys, with patterns and shapes", colours: ["#d7d7d7", "#2e2e2e", "#878787", "#4f4f4f", "#aeaeae", "#747474", "#3e3e3e", "#c2c2c2", "#616161", "#9a9a9a"] },
};

/** What this player chose: their palette, and whether countries get patterns and badges get shapes. */
let look = { palette: "default", patterns: false };
export function setLook(palette, patterns) {
  look = { palette: PALETTES[palette] ? palette : "default", patterns: !!patterns };
}
const lookNow = () => ({ colours: PALETTES[look.palette].colours, patterns: look.patterns || look.palette === "mono" });

/** Black or white, whichever reads better on this colour (troop numbers, pattern lines). */
export function inkOn(hex) {
  const lin = (i) => { const v = parseInt(hex.slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const y = 0.2126 * lin(1) + 0.7152 * lin(3) + 0.0722 * lin(5);
  return (1.05 / (y + 0.05)) >= ((y + 0.05) / 0.05) ? "#fff" : "#111";
}

/** The pattern drawn over country i's colour (i = turn order), in a tile of size s. 0 is plain. */
function patternTile(i, s, ink) {
  const w = (s * 0.17).toFixed(2), h = s / 2, line = (x1, y1, x2, y2) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${ink}" stroke-width="${w}"/>`;
  switch (i % 10) {
    case 1: return { rot: 45, body: line(0, h, s, h) };                    // diagonal stripes /
    case 2: return { rot: -45, body: line(0, h, s, h) };                   // diagonal stripes \
    case 3: return { body: line(0, h, s, h) };                             // horizontal stripes
    case 4: return { body: line(h, 0, h, s) };                             // vertical stripes
    case 5: return { body: `<circle cx="${h}" cy="${h}" r="${(s * 0.2).toFixed(2)}" fill="${ink}"/>` }; // dots
    case 6: return { body: line(0, h, s, h) + line(h, 0, h, s) };          // grid
    case 7: return { rot: 45, body: line(0, h, s, h) + line(h, 0, h, s) }; // crosshatch
    case 8: return { body: `<rect width="${h}" height="${h}" fill="${ink}"/><rect x="${h}" y="${h}" width="${h}" height="${h}" fill="${ink}"/>` }; // checks
    case 9: return { body: `<polyline points="0,${s * 0.72} ${h},${s * 0.28} ${s},${s * 0.72}" fill="none" stroke="${ink}" stroke-width="${w}"/>` }; // zigzag
    default: return null;
  }
}

/** <pattern> definitions for players 0-9, ids `${prefix}0`…; empty when patterns are off. */
export function patternDefs(prefix, s, colours = lookNow().colours) {
  return colours.map((c, i) => {
    const t = patternTile(i, s, inkOn(c));
    return t ? `<pattern id="${prefix}${i}" width="${s}" height="${s}" patternUnits="userSpaceOnUse"${t.rot ? ` patternTransform="rotate(${t.rot})"` : ""}><g opacity=".42">${t.body}</g></pattern>` : "";
  }).join("");
}

/** A troop badge for player i: a shape when patterns are on (circle otherwise), filled with their colour. */
export function badgeShape(i, x, y, r, fill, shapes = lookNow().patterns) {
  const attrs = `fill="${fill}" stroke="#fff" stroke-width="2" stroke-linejoin="round"`;
  const poly = (n, R, rot = -90, inner = 0) => {
    const pts = [];
    for (let k = 0; k < (inner ? n * 2 : n); k++) {
      const a = ((rot + (k * 360) / (inner ? n * 2 : n)) * Math.PI) / 180, rr = inner && k % 2 ? inner : R;
      pts.push(`${(x + rr * Math.cos(a)).toFixed(1)},${(y + rr * Math.sin(a)).toFixed(1)}`);
    }
    return `<polygon points="${pts.join(" ")}" ${attrs}/>`;
  };
  if (!shapes) return `<circle cx="${x}" cy="${y}" r="${r}" ${attrs}/>`;
  switch (i % 10) {
    case 1: return `<rect x="${x - r * 0.9}" y="${y - r * 0.9}" width="${r * 1.8}" height="${r * 1.8}" rx="${r * 0.15}" ${attrs}/>`; // square
    case 2: return poly(4, r * 1.3, -90);                 // diamond
    case 3: return poly(3, r * 1.55, -90);                // triangle
    case 4: return poly(6, r * 1.12, 0);                  // hexagon
    case 5: return poly(5, r * 1.2, -90);                 // pentagon
    case 6: return poly(3, r * 1.55, 90);                 // upside-down triangle
    case 7: { const a = r * 0.55, b = r * 1.15;           // plus
      return `<path d="M${x - a},${y - b}h${2 * a}v${b - a}h${b - a}v${2 * a}h${a - b}v${b - a}h${-2 * a}v${a - b}h${a - b}v${-2 * a}h${b - a}z" ${attrs}/>`; }
    case 8: return `<rect x="${x - r * 1.35}" y="${y - r * 0.82}" width="${r * 2.7}" height="${r * 1.64}" rx="${r * 0.82}" ${attrs}/>`; // pill
    case 9: return poly(5, r * 1.6, -90, r * 0.95);       // star
    default: return `<circle cx="${x}" cy="${y}" r="${r}" ${attrs}/>`; // circle
  }
}

/**
 * A small swatch for player i: a tile in their colour (and pattern), with their badge shape when patterns are on.
 * Used in the player list and the preferences previews.
 */
export function swatchSvg(i, { colours = lookNow().colours, patterns = lookNow().patterns, label = "" } = {}) {
  const c = colours[i % colours.length], id = `sw${Math.random().toString(36).slice(2, 8)}`;
  const tile = patterns ? patternTile(i, 6, inkOn(c)) : null;
  return `<svg class="swatch" viewBox="0 0 ${patterns ? 40 : 16} 16" width="${patterns ? 40 : 16}" height="16" role="img" aria-label="${esc(label)}">` +
    (tile ? `<defs><pattern id="${id}" width="6" height="6" patternUnits="userSpaceOnUse"${tile.rot ? ` patternTransform="rotate(${tile.rot})"` : ""}><g opacity=".42">${tile.body}</g></pattern></defs>` : "") +
    `<rect width="16" height="16" rx="3" fill="${c}"/>${tile ? `<rect width="16" height="16" rx="3" fill="url(#${id})"/>` : ""}` +
    (patterns ? `<g transform="translate(28 8)">${badgeShape(i, 0, 0, 5.2, c, true).replace('stroke-width="2"', 'stroke-width="1.2"')}</g>` : "") +
    `</svg>`;
}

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

/** colourOf(playerId) for a board view, by turn order, in this player's palette. */
export function colourFor(board) {
  const idx = new Map(board.turnOrder.map((id, i) => [id, i])), { colours } = lookNow();
  return (id) => (id === null || id === undefined ? FOGGED : colours[idx.get(id) % colours.length]);
}

/** A player's place in turn order (their palette slot, pattern and shape). */
export function slotFor(board) {
  const idx = new Map(board.turnOrder.map((id, i) => [id, i]));
  return (id) => idx.get(id) ?? 0;
}

/** Returns SVG markup for the board. `board` is the /api/games/:id/board response. */
export function boardSvg(map, board) {
  const t = THEME[map.slug] ?? THEME["shapes"], [, , W, H] = map.viewBox;
  const colour = colourFor(board), slot = slotFor(board), { patterns } = lookNow();
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(map.name)} board"><defs>
  <radialGradient id="sea" cx="50%" cy="45%" r="75%"><stop offset="0" stop-color="${t.s0}"/><stop offset="1" stop-color="${t.s1}"/></radialGradient>
  <filter id="sh" x="-5%" y="-5%" width="110%" height="110%"><feGaussianBlur in="SourceAlpha" stdDeviation="2.2"/><feOffset dy="1.6"/><feComponentTransfer><feFuncA type="linear" slope=".28"/></feComponentTransfer><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter>
  <filter id="halo" x="-10%" y="-10%" width="120%" height="120%"><feMorphology operator="dilate" radius="5" in="SourceAlpha"/><feGaussianBlur stdDeviation="7" result="g"/><feFlood flood-color="${t.halo || "#000"}" flood-opacity=".55"/><feComposite in2="g" operator="in"/></filter>${patterns ? patternDefs("pp", +(W / 120).toFixed(2)) : ""}</defs>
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
    // Default: a touch of each country's own map colour, so neighbouring countries stand apart.
    // Any other palette (FR-24): the player's exact colour on every country they own, so it always matches.
    const flat = look.palette !== "default";
    const fill = owner === null ? (flat ? FOGGED : mix(FOGGED, c.color, 0.7)) : flat ? colour(owner) : mix(colour(owner), c.color, 0.8);
    return `<path class="c" data-id="${c.id}" fill="${fill}" fill-rule="evenodd" d="${c.path}"/>`;
  }).join("") + "</g>";
  // FR-24: each player's pattern over their countries (on top, but clicks go through to the country).
  if (patterns) s += '<g pointer-events="none">' + map.countries.map((c) => {
    const owner = board.countries[c.id]?.owner;
    if (owner === null || owner === undefined || slot(owner) % 10 === 0) return "";
    return `<path d="${c.path}" fill="url(#pp${slot(owner) % 10})" fill-rule="evenodd"/>`;
  }).join("") + "</g>";
  s += '<g font-family="system-ui,sans-serif" font-weight="800" text-anchor="middle" pointer-events="none">' + map.countries.map((c) => {
    const st = board.countries[c.id];
    if (!st || (st.owner === null && !st.troops)) return ""; // unclaimed (draft) or fully fogged
    const [x, y] = c.label, r = Math.max(9, Math.min(13, c.labelRoom));
    const text = st.troops === null ? "?" : st.troops;
    const fill = colour(st.owner), shapeOf = st.owner === null ? 0 : slot(st.owner);
    return `${badgeShape(shapeOf, x, y, r, fill, patterns && st.owner !== null)}<text x="${x}" y="${y + r * 0.38}" font-size="${r * 1.05}" fill="${inkOn(fill)}">${text}</text>`;
  }).join("") + "</g></svg>";
  return s;
}
