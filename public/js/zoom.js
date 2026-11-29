// Zoom and pan for the board SVG: pinch and drag on touch screens, ctrl/trackpad-pinch
// wheel on desktops, and +, − and reset buttons everywhere. The zoom survives the
// board being redrawn (apply() after each render), and a drag never counts as a click.

const MAX_ZOOM = 6;
const DRAG_PX = 8;

export function attachZoom(container) {
  let full = null;          // the map's whole viewBox [x, y, w, h]
  let view = null;          // what's shown now
  const pointers = new Map();
  let start = null;         // gesture start: {view, pts, mid, dist}
  let dragged = false, suppressUntil = 0;

  const svg = () => container.querySelector("svg");
  const zoomed = () => view && full && view[2] < full[2] - 0.5;

  function clamp(v) {
    let [x, y, w, h] = v;
    const minW = full[2] / MAX_ZOOM;
    if (w < minW) { const k = minW / w; x -= (w * (k - 1)) / 2; y -= (h * (k - 1)) / 2; w *= k; h *= k; }
    if (w > full[2]) { w = full[2]; h = full[3]; }
    x = Math.min(Math.max(x, full[0]), full[0] + full[2] - w);
    y = Math.min(Math.max(y, full[1]), full[1] + full[3] - h);
    return [x, y, w, h];
  }

  function set(v) {
    view = clamp(v);
    const s = svg();
    if (s) {
      s.setAttribute("viewBox", view.join(" "));
      // Zoomed in: one finger pans the map. At full size: one finger scrolls the page.
      s.style.touchAction = zoomed() ? "none" : "pan-y";
    }
    container.classList.toggle("zoomed", zoomed());
  }

  /** Screen point → map coordinates. */
  function toMap(clientX, clientY, v = view) {
    const r = svg().getBoundingClientRect();
    return [v[0] + ((clientX - r.left) / r.width) * v[2], v[1] + ((clientY - r.top) / r.height) * v[3]];
  }

  /** Zoom by factor k (>1 = in) keeping the map point under (clientX, clientY) still. */
  function zoomAt(k, clientX, clientY) {
    const [mx, my] = toMap(clientX, clientY);
    const w = view[2] / k, h = view[3] / k;
    const fx = (mx - view[0]) / view[2], fy = (my - view[1]) / view[3];
    set([mx - fx * w, my - fy * h, w, h]);
  }

  function zoomCentre(k) {
    const r = svg().getBoundingClientRect();
    zoomAt(k, r.left + r.width / 2, r.top + r.height / 2);
  }

  // ---- gestures
  container.addEventListener("pointerdown", (e) => {
    if (!svg() || e.target.closest(".zoom-ui")) return;
    pointers.set(e.pointerId, [e.clientX, e.clientY]);
    const pts = [...pointers.values()];
    start = { view: [...view], pts, mid: midpoint(pts), dist: distance(pts) };
    if (pointers.size === 1) dragged = false;
    if (pointers.size === 2) dragged = true; // a pinch is never a tap
  });
  container.addEventListener("pointermove", (e) => {
    if (!pointers.has(e.pointerId) || !start) return;
    pointers.set(e.pointerId, [e.clientX, e.clientY]);
    const pts = [...pointers.values()];
    const r = svg().getBoundingClientRect();
    const scale = start.view[2] / r.width; // map units per screen pixel at gesture start
    if (pts.length >= 2 && start.pts.length >= 2) {
      const k = distance(pts) / start.dist;
      const mid = midpoint(pts);
      const [mx, my] = toMap(start.mid[0], start.mid[1], start.view);
      const w = start.view[2] / k, h = start.view[3] / k;
      const fx = (mx - start.view[0]) / start.view[2], fy = (my - start.view[1]) / start.view[3];
      set([mx - fx * w - (mid[0] - start.mid[0]) * (w / r.width), my - fy * h - (mid[1] - start.mid[1]) * (h / r.height), w, h]);
    } else if (pts.length === 1 && zoomed()) {
      const dx = pts[0][0] - start.pts[0][0], dy = pts[0][1] - start.pts[0][1];
      if (!dragged && Math.hypot(dx, dy) < DRAG_PX) return;
      dragged = true;
      set([start.view[0] - dx * scale, start.view[1] - dy * scale, start.view[2], start.view[3]]);
    }
  });
  const end = (e) => {
    if (!pointers.delete(e.pointerId)) return;
    if (dragged) suppressUntil = Date.now() + 350;
    const pts = [...pointers.values()];
    start = pts.length ? { view: [...view], pts, mid: midpoint(pts), dist: distance(pts) } : null;
  };
  container.addEventListener("pointerup", end);
  container.addEventListener("pointercancel", end);
  container.addEventListener("pointerleave", end);
  // Trackpad pinch (ctrl + wheel) and ctrl/cmd + mouse wheel. A plain wheel still scrolls the page.
  container.addEventListener("wheel", (e) => {
    if (!svg() || !(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY);
  }, { passive: false });

  // ---- buttons
  const ui = document.createElement("div");
  ui.className = "zoom-ui";
  ui.innerHTML = `<button type="button" data-z="in" aria-label="Zoom in">+</button><button type="button" data-z="out" aria-label="Zoom out">−</button><button type="button" data-z="reset" aria-label="Show the whole map">⤢</button>`;
  ui.addEventListener("click", (e) => {
    const b = e.target.closest("[data-z]");
    if (!b || !view) return;
    if (b.dataset.z === "in") zoomCentre(1.6);
    else if (b.dataset.z === "out") zoomCentre(1 / 1.6);
    else set([...full]);
  });

  return {
    /** Call after every redraw of the board SVG. */
    apply() {
      const s = svg();
      if (!s) return;
      const vb = s.getAttribute("viewBox").split(/[\s,]+/).map(Number);
      if (!full || vb[2] !== full[2] || vb[3] !== full[3]) { full = vb; view = [...vb]; }
      set(view);
      if (!container.contains(ui)) container.append(ui);
    },
    /** True right after a drag or pinch, so the click that follows is ignored. */
    justDragged: () => Date.now() < suppressUntil,
    reset: () => full && set([...full]),
  };
}

const midpoint = (pts) => [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
const distance = (pts) => (pts.length < 2 ? 1 : Math.hypot(pts[0][0] - pts[1][0], pts[0][1] - pts[1][1]) || 1);
