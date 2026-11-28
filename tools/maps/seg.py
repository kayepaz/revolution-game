"""Segment each legacy map image into country regions.
Output: seg{m}.npz with label image (0 = sea/none, k+1 = country k, -1 = decor land)."""
import json, sys
import numpy as np, cv2
from scipy import ndimage as ndi
from skimage.segmentation import watershed

IMG = '/home/claude/untrusted/img'
SRC = {0: 'map0/mapview.jpg', 1: 'map1/mapview.jpg', 2: 'map2/mapview.jpg',
       3: 'map3/mapview.jpg', 4: 'map4/mapview.jpg'}
D = json.load(open('/home/claude/work/maps.json'))

# manual seed overrides (original image px) where the DB label anchor is off-country
SEEDS = json.load(open('/home/claude/work/seed_overrides.json'))


def classify(m, a):
    """Return (sea, line, decor) boolean masks from a median-filtered RGB int array."""
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    mx, mn = a.max(-1), a.min(-1)
    sat = mx - mn
    white = (mn > 215) & (sat < 40)
    decor = np.zeros_like(white)
    if m == 0:
        sea = white
        line = (mx < 95) & (sat < 35)
    elif m == 1:
        sea = white
        line = (mx < 90) & (sat < 40)
    elif m == 2:
        blue = (b.astype(int) - np.maximum(r, g) > 70)
        sea = white | blue
        line = (mx < 70)
    elif m == 3:
        sea = (mn > 246)
        line = (mx < 70) & (sat < 30)
    elif m == 4:
        navy = (np.abs(r.astype(int) - 44) < 22) & (np.abs(g.astype(int) - 61) < 20) & (np.abs(b.astype(int) - 104) < 24)
        whiteline = (mn > 150) & (sat < 70)
        sea = navy
        line = (mx < 40) | whiteline
        decor = (sat < 14) & (mx >= 40) & (mx < 95)
    return sea, line, decor


def segment(m):
    bgr = cv2.imread(f'{IMG}/{SRC[m]}')
    k = 5 if m == 4 else 3
    sm = cv2.medianBlur(bgr, k)
    if m == 4:
        sm = cv2.medianBlur(sm, 5)
    a = sm[..., ::-1].astype(int)
    H, W = a.shape[:2]
    sea, line, decor = classify(m, a)
    core = ~(sea | line | decor)
    core = ndi.binary_opening(core, np.ones((2, 2)))
    land = ndi.binary_closing(core, np.ones((5, 5)), border_value=0) | core
    # don't let closing creep land into sea along lines/coasts: require not pure sea colour in the closed band
    land &= ~(sea & ~ndi.binary_dilation(core, np.ones((3, 3))))
    land &= ~decor | core

    lab = cv2.cvtColor(sm, cv2.COLOR_BGR2LAB).astype(np.float32)
    grad = np.zeros((H, W), np.float32)
    for c in range(3):
        gx = cv2.Sobel(lab[..., c], cv2.CV_32F, 1, 0)
        gy = cv2.Sobel(lab[..., c], cv2.CV_32F, 0, 1)
        grad = np.maximum(grad, np.hypot(gx, gy))
    grad[(sea | line | decor) & land] += 2000  # borders drawn as lines / gaps are ridges

    countries = sorted([c for c in D['tblcountry'] if c['map'] == m], key=lambda c: c['countryid'])
    markers = np.zeros((H, W), np.int32)
    interior_dt = ndi.distance_transform_edt(core & (grad < 60))
    ov = SEEDS.get(str(m), {})
    extra = SEEDS.get('extra', {}).get(str(m), {})
    for cid, pts in extra.items():
        for (ex, ey) in pts:
            markers[ey - 1:ey + 2, ex - 1:ex + 2] = int(cid) + 1
    seeds = {}
    for c in countries:
        cid = c['countryid']
        x, y = ov.get(str(cid), (c['x'], c['y']))
        x, y = min(max(int(x), 0), W - 1), min(max(int(y), 0), H - 1)
        R = 4 if str(cid) in ov else 9
        y0, x0 = max(0, y - R), max(0, x - R)
        win = interior_dt[y0:y + R + 1, x0:x + R + 1]
        if win.max() > 0:
            iy, ix = np.unravel_index(win.argmax(), win.shape); y, x = y0 + iy, x0 + ix
        elif not core[y, x]:
            yy, xx = np.nonzero(core[max(0, y - 25):y + 26, max(0, x - 25):x + 26])
            if len(yy):
                d2 = (yy + max(0, y - 25) - y) ** 2 + (xx + max(0, x - 25) - x) ** 2
                i = d2.argmin(); y, x = yy[i] + max(0, y - 25), xx[i] + max(0, x - 25)
        seeds[cid] = (int(x), int(y))
        # seed = small disc limited to similar colour
        ref = lab[y, x]
        yy, xx = np.ogrid[-3:4, -3:4]
        for dy in range(-3, 4):
            for dx in range(-3, 4):
                py, px = y + dy, x + dx
                if 0 <= py < H and 0 <= px < W and dy * dy + dx * dx <= 9 and core[py, px] \
                        and np.abs(lab[py, px] - ref).sum() < 25:
                    markers[py, px] = cid + 1
    # orphan flat-colour patches get their own markers so they don't get swallowed
    flat = core & (grad < 70)
    fc, nf = ndi.label(flat)
    sizes = np.bincount(fc.ravel())
    seeded_fc = set(fc[markers > 0].tolist())
    for i, sl in enumerate(ndi.find_objects(fc), 1):
        if sizes[i] >= 12 and i not in seeded_fc:
            p = fc[sl] == i
            if ndi.binary_erosion(p, np.ones((3, 3)), iterations=2).sum() >= 4:
                sub = markers[sl]; sub[p & (sub == 0)] = 1000 + i
    lbl = watershed(grad, markers, mask=land)
    medcol = {}
    def med(v):
        mv = lbl == v
        mc = mv & core
        return np.median(lab[mc], axis=0) if mc.any() else lab[mv].mean(0)
    for v in np.unique(lbl):
        if 0 < v < 1000: medcol[v] = med(v)
    dmaps = {}
    for v in medcol:
        dmaps[v] = ndi.distance_transform_edt(lbl != v)
    orph = [v for v in np.unique(lbl) if v >= 1000]
    changed = True
    pending = set(orph)
    while changed and pending:
        changed = False
        for v in sorted(pending):
            mv = lbl == v
            col = med(v)
            best, bs = None, 1e9
            for c, mc in medcol.items():
                cd = np.abs(col - mc).sum()
                if cd > 38: continue
                dist = dmaps[c][mv].min()
                if dist > 220: continue
                sc = cd + (0 if dist <= 2 else 25 + 0.15 * dist)
                if sc < bs: best, bs = c, sc
            if best is not None:
                lbl[mv] = best; pending.discard(v); changed = True
                dmaps[best] = np.minimum(dmaps[best], ndi.distance_transform_edt(~mv))
    for v in pending:
        lbl[lbl == v] = 0
    for (dx_, dy_) in SEEDS.get('drop', {}).get(str(m), []):
        v = lbl[dy_, dx_]
        if v > 0:
            cc, _ = ndi.label(lbl == v); lbl[cc == cc[dy_, dx_]] = 0
    # peel line/halo slivers that stick out into the sea
    far = np.zeros((H, W), bool)
    for v, mc in medcol.items():
        mv = lbl == v
        far[mv] = np.abs(lab[mv] - mc).sum(-1) > 70
    peelable = (sea | line | decor | far)
    for _ in range(15):
        lp = np.where(lbl > 0, lbl, 0)
        touches_sea = ndi.minimum_filter(lp, 3) == 0
        mx5 = ndi.maximum_filter(lp, 5); mn5 = ndi.minimum_filter(np.where(lp > 0, lp, 10**6), 5)
        kill = (lbl > 0) & peelable & touches_sea & (mx5 == mn5)
        if not kill.any(): break
        lbl[kill] = 0
    # peel connector-line remnants: line-coloured pixels with sea on >=3 sides
    for _ in range(20):
        seam = (lbl == 0).astype(np.uint8)
        nsea = ndi.convolve(seam, np.ones((3, 3), np.uint8), mode='constant', cval=1)
        kill = (lbl > 0) & (line | sea) & (nsea >= 4)
        if not kill.any(): break
        lbl[kill] = 0
    # thin strips hugging another country's coast belong to that country
    cross = ndi.generate_binary_structure(2, 1)
    for _ in range(3):
        moved = 0
        for v in [v for v in np.unique(lbl) if v > 0]:
            mv = lbl == v
            body = ndi.binary_opening(mv, np.ones((5, 5)))
            thin = mv & ~body
            tc, nt = ndi.label(thin, np.ones((3, 3)))
            for i, sl in enumerate(ndi.find_objects(tc), 1):
                sl2 = tuple(slice(max(0, a.start - 2), a.stop + 2) for a in sl)
                t = tc[sl2] == i
                if t.sum() < 8: continue
                ring = ndi.binary_dilation(t, cross) & ~t
                neigh = lbl[sl2][ring]
                own = (body[sl2][ring]).sum()
                others = neigh[(neigh > 0) & (neigh != v)]
                if len(others) == 0: continue
                o = np.bincount(others).argmax(); oc = (others == o).sum()
                if oc > 2 * own + 3:
                    sub = lbl[sl2]; sub[t] = o; moved += 1
        if not moved: break
    # detached pieces whose colour doesn't match their country -> best touching/nearby colour match
    medcol = {v: med(v) for v in np.unique(lbl) if 0 < v < 1000}
    for v in list(medcol):
        cc, n = ndi.label(lbl == v, np.ones((3, 3)))
        if n < 2: continue
        sz = np.bincount(cc.ravel()); sz[0] = 0; main = sz.argmax()
        for i, sl in enumerate(ndi.find_objects(cc), 1):
            if i == main: continue
            sl2 = tuple(slice(max(0, a.start - 30), a.stop + 30) for a in sl)
            p = cc[sl2] == i
            pc = p & core[sl2]
            if pc.sum() < 3: continue
            col = np.median(lab[sl2][pc], axis=0)
            if np.abs(col - medcol[v]).sum() <= 45: continue
            near = ndi.binary_dilation(p, np.ones((3, 3)), iterations=3) & ~p
            cand = [u for u in np.unique(lbl[sl2][near]) if u > 0 and u != v]
            best = min(cand, key=lambda u: np.abs(col - medcol[u]).sum(), default=None)
            sub = lbl[sl2]
            if best is not None and np.abs(col - medcol[best]).sum() < 45:
                sub[p] = best
            else:
                sub[p] = 0
    # drop specks
    for v in list(medcol):
        cc, n = ndi.label(lbl == v)
        if n > 1:
            sz = np.bincount(cc.ravel()); 
            for i in range(1, n + 1):
                if sz[i] < 8: lbl[cc == i] = 0
    raw = cv2.imread(f'{IMG}/{SRC[m]}')[..., ::-1].astype(int)
    for cid, p in SEEDS.get('paint', {}).get(str(m), {}).items():
        cid = int(cid)
        if 'absorb_into' in p:
            lbl[lbl == cid + 1] = p['absorb_into'] + 1
        x0, y0, x1, y1 = p['box']
        sub = raw[y0:y1, x0:x1]
        if 'ranges' in p:
            (r0, r1), (g0, g1), (b0, b1) = p['ranges']
            hit = (sub[..., 0] >= r0) & (sub[..., 0] < r1) & (sub[..., 1] >= g0) & (sub[..., 1] < g1) & \
                  (sub[..., 2] >= b0) & (sub[..., 2] < b1)
        else:
            hit = sub.min(-1) > p['minval']
        if p.get('close'):
            hit = ndi.binary_opening(ndi.binary_closing(hit, np.ones((3, 3))), np.ones((2, 2)))
        reg = lbl[y0:y1, x0:x1]; reg[hit] = cid + 1
    for rl in SEEDS.get('relabel', {}).get(str(m), []):
        x0, y0, x1, y1 = rl['box']
        reg = lbl[y0:y1, x0:x1]; reg[reg == rl['from'] + 1] = rl['to'] + 1
    out = lbl.astype(np.int32)
    # decor land (map4 grey land)
    if m == 4:
        dec = ndi.binary_opening(decor | (line & ~sea & ndi.binary_dilation(decor, np.ones((5, 5)))), np.ones((2, 2)))
        out[(out == 0) & dec] = -1
    np.savez_compressed(f'/home/claude/work/seg{m}.npz', lbl=out, seeds=json.dumps(seeds))
    return out, seeds, sm


def preview(m, out, seeds, sm):
    rng = np.random.RandomState(3)
    pal = rng.randint(40, 255, (100, 3))
    vis = np.full(out.shape + (3,), 255, np.uint8)
    for v in np.unique(out):
        if v > 0: vis[out == v] = pal[v]
        elif v == -1: vis[out == v] = (90, 90, 90)
    # boundaries
    edge = (ndi.maximum_filter(out, 3) != ndi.minimum_filter(out, 3))
    vis[edge] = 0
    vis = cv2.resize(vis, None, fx=2, fy=2, interpolation=cv2.INTER_NEAREST)
    for cid, (x, y) in seeds.items():
        cv2.circle(vis, (x * 2, y * 2), 3, (0, 0, 0), -1)
        cv2.putText(vis, str(cid), (x * 2 + 4, y * 2 - 3), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (0, 0, 0), 1)
    cv2.imwrite(f'/home/claude/work/seg{m}.png', vis[..., ::-1])


if __name__ == '__main__':
    for m in map(int, sys.argv[1:]):
        out, seeds, sm = segment(m)
        missing = [c for c in range(100) if str(c) in [] ]
        counts = {cid: int((out == cid + 1).sum()) for cid in seeds}
        small = {k: v for k, v in counts.items() if v < 40}
        print(m, 'unlabeled land px', int(((out == 0)).sum()), 'small:', small)
        preview(m, out, seeds, sm)
