// FR-21: the celebration when a game is won: fireworks over the map, a banner with the winner,
// and the pack's victory sound (sound.js, which respects the mute button). It plays once on its
// own for each account (play.js asks the server), and again from the "Celebrate again" button.

import { play } from "/js/sound.js";

const RUN_MS = 5200;   // fireworks keep launching for this long, then the sky clears
const FADE_MS = 600;   // the overlay's fade out
const COLOURS = ["#ffd25e", "#fff3d6", "#ff8a5c", "#7fd1ff", "#c8a2ff", "#8be38b", "#ff6f91"];

let current = null; // the celebration on screen now, if any

/** Is a celebration on screen? play.js puts it back over the map after each redraw. */
export const celebrationEl = () => current?.el ?? null;

/**
 * Celebrates over `host` (the map box). `title` is "You win!" or "Mark wins!".
 * Starting again while one is on screen restarts it.
 */
export function celebrate(host, title) {
  stopCelebration(true);
  const el = document.createElement("div");
  // The fade in runs once: the map redraws move this box, which would restart it.
  el.className = "celebration entering";
  el.addEventListener("animationend", () => el.classList.remove("entering"), { once: true });
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  el.innerHTML = `${still ? "" : `<canvas aria-hidden="true"></canvas>`}
    <div class="celebration-banner" role="status"><p class="celebration-title"></p>
      <button type="button" class="btn">Close</button></div>`;
  el.querySelector(".celebration-title").textContent = title;
  host.append(el);

  const me = { el, raf: 0, timer: 0, ro: null, closing: false };
  current = me;
  const close = () => stopCelebration();
  el.addEventListener("click", (e) => { e.stopPropagation(); close(); }); // not a click on the map underneath
  me.onKey = (e) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", me.onKey);

  play("victory");
  if (still) {
    // Reduced motion: the banner alone, with no fireworks, for the same time.
    me.timer = setTimeout(close, RUN_MS);
  } else {
    fireworks(me, el.querySelector("canvas"), close);
  }
}

/** Ends the celebration on screen: fades it out, or removes it straight away (`now`). */
export function stopCelebration(now = false) {
  const me = current;
  if (!me || me.closing) { if (me && now) finish(me); return; }
  me.closing = true;
  clearTimeout(me.timer);
  document.removeEventListener("keydown", me.onKey);
  if (now) return finish(me);
  me.el.classList.add("closing"); // an opacity transition in game.html
  setTimeout(() => finish(me), FADE_MS);
}

function finish(me) {
  cancelAnimationFrame(me.raf);
  me.ro?.disconnect();
  clearTimeout(me.timer);
  document.removeEventListener("keydown", me.onKey);
  me.el.remove();
  if (current === me) current = null;
}

/**
 * The fireworks: rockets rise from the bottom of the map and burst into sparks that fall and fade.
 * Time only moves while frames are drawn, so a celebration that starts in a background tab plays
 * when the player comes back. Bursts are spread out (well under three a second) and never flash
 * the whole map.
 */
function fireworks(me, canvas, done) {
  const ctx = canvas.getContext("2d");
  let w = 0, h = 0, t = 0, last = 0, nextLaunch = 0;
  const rockets = [], sparks = [];
  const size = () => {
    const r = canvas.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2);
    w = r.width; h = r.height;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  size();
  const ro = new ResizeObserver(size); ro.observe(canvas);
  const pick = (a) => a[Math.floor(Math.random() * a.length)];

  const launch = () => {
    const x = w * (0.15 + Math.random() * 0.7);
    rockets.push({ x, y: h, vx: (Math.random() - 0.5) * 0.06 * w / 1000, vy: -(0.55 + Math.random() * 0.25) * h / 1000,
      top: h * (0.15 + Math.random() * 0.35), colour: pick(COLOURS) });
  };
  const burst = (r) => {
    const n = 70 + Math.floor(Math.random() * 30), speed = Math.max(w, h) * (0.00016 + Math.random() * 0.0001);
    const second = Math.random() < 0.4 ? pick(COLOURS) : r.colour;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + Math.random() * 0.2, s = speed * (0.55 + Math.random() * 0.45);
      sparks.push({ x: r.x, y: r.y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 1, decay: 0.00042 + Math.random() * 0.0003,
        colour: i % 3 === 0 ? second : r.colour });
    }
  };

  const frame = (now) => {
    const dt = last ? Math.min(now - last, 50) : 16; // a long pause (hidden tab) doesn't jump ahead
    last = now; t += dt;
    if (t < RUN_MS - 1200 && t >= nextLaunch) { launch(); if (Math.random() < 0.5) launch(); nextLaunch = t + 340 + Math.random() * 300; }

    ctx.clearRect(0, 0, w, h);
    for (let i = rockets.length - 1; i >= 0; i--) {
      const r = rockets[i];
      r.x += r.vx * dt; r.y += r.vy * dt;
      ctx.fillStyle = r.colour; ctx.globalAlpha = 0.9;
      ctx.beginPath(); ctx.arc(r.x, r.y, 2.6, 0, Math.PI * 2); ctx.fill();
      if (r.y <= r.top) { burst(r); rockets.splice(i, 1); }
    }
    const g = h * 0.00000022; // gravity, per ms²
    for (let i = sparks.length - 1; i >= 0; i--) {
      const s = sparks[i];
      s.vx *= 0.985; s.vy = s.vy * 0.985 + g * dt;
      s.x += s.vx * dt; s.y += s.vy * dt; s.life -= s.decay * dt;
      if (s.life <= 0) { sparks.splice(i, 1); continue; }
      ctx.globalAlpha = Math.min(1, s.life * 2);
      ctx.fillStyle = s.colour;
      ctx.beginPath(); ctx.arc(s.x, s.y, 1.8 + s.life * 2.8, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;

    if (t >= RUN_MS && !rockets.length && !sparks.length) { return done(); }
    if (t >= RUN_MS + 2500) { return done(); } // never linger
    me.raf = requestAnimationFrame(frame);
  };
  me.raf = requestAnimationFrame(frame);
  me.ro = ro;
}
