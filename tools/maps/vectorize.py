"""Turn segmented label maps into smooth vector map data (JSON) for the new app."""
import json, sys, colorsys
import numpy as np, cv2
from scipy import ndimage as ndi

D = json.load(open('/home/claude/work/maps.json'))
IMG = '/home/claude/untrusted/img'
SRC = {0: 'map0/mapview.jpg', 1: 'map1/mapview.jpg', 2: 'map2/mapview.jpg',
       3: 'map3/mapview.jpg', 4: 'map4/mapview.jpg'}
U = 4      # working upscale for smoothing/tracing
S = 2      # output scale vs original pixels (viewBox = 2x the 2001 image)
SIGMA = {0: 3.2, 1: 3.0, 2: 4.0, 3: 2.6, 4: 3.4}
EPS = {0: 0.7, 1: 0.7, 2: 0.8, 3: 1.0, 4: 0.7}
CURVED = {0, 1, 3, 33, 34, 35, 36, 37, 38, 39, 40}
SLUG = {0: 'global-conquest', 1: 'canadian-separation', 2: 'henon-harga', 3: 'shapes',
        4: 'united-states-of-advertising'}


def tidy_colour(rgb):
    r, g, b = [c / 255 for c in rgb]
    h, l, s = colorsys.rgb_to_hls(r, g, b)
    s = min(s, 0.78)
    l = min(max(l, 0.30), 0.84)
    r, g, b = colorsys.hls_to_rgb(h, l, s)
    return '#%02x%02x%02x' % (round(r * 255), round(g * 255), round(b * 255))


def fit_circle(pts):
    x, y = pts[:, 0].astype(float), pts[:, 1].astype(float)
    for _ in range(3):
        A = np.stack([x, y, np.ones_like(x)], 1); b = x * x + y * y
        c = np.linalg.lstsq(A, b, rcond=None)[0]
        cx, cy = c[0] / 2, c[1] / 2; r = np.sqrt(c[2] + cx * cx + cy * cy)
        d = np.abs(np.hypot(x - cx, y - cy) - r)
        keep = d < np.percentile(d, 80) + 1
        x, y = x[keep], y[keep]
    return cx, cy, r


def fit_circles(big):
    """Shapes map: make the orange disc and its inner circle true circles."""
    yy, xx = np.mgrid[0:big.shape[0], 0:big.shape[1]]
    group = np.isin(big, [34, 35, 36, 37, 38, 39, 40, 41])  # country ids 33..40 (+1)
    edge = group & ~ndi.binary_erosion(group) & ndi.binary_dilation(big == 0)
    py, px = np.nonzero(edge)
    cx, cy, r = fit_circle(np.stack([px, py], 1))
    disk = np.hypot(xx - cx, yy - cy) <= r
    # outside disc -> background; inside but background -> nearest group label
    big = big.copy()
    big[group & ~disk] = 0
    hole = disk & (big == 0)
    if hole.any():
        _, ind = ndi.distance_transform_edt(~group, return_indices=True)
        big[hole] = big[ind[0][hole], ind[1][hole]]
    inner = big == 34  # Orange Julius (id 33)
    e2 = inner & ~ndi.binary_erosion(inner)
    py, px = np.nonzero(e2)
    cx2, cy2, r2 = fit_circle(np.stack([px, py], 1))
    d2 = np.hypot(xx - cx2, yy - cy2) <= r2
    out_inner = inner & ~d2
    if out_inner.any():
        _, ind = ndi.distance_transform_edt(inner, return_indices=True)
        big[out_inner] = big[ind[0][out_inner], ind[1][out_inner]]
    big[d2] = 34
    return big


def contours_to_path(mask, eps=0.7, min_area=40, min_piece=0, geom=False):
    cs, hier = cv2.findContours(mask.astype(np.uint8), cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
    parts = []
    areas = [abs(cv2.contourArea(c)) for c in cs]
    big = max(areas) if areas else 0
    for k, c in enumerate(cs):
        if areas[k] < min_area:
            continue
        if hier[0][k][3] == -1 and areas[k] < min_piece and areas[k] < big:
            continue
        a = cv2.approxPolyDP(c, eps, True).reshape(-1, 2).astype(float)
        if geom:
            a = cv2.approxPolyDP(c, 5.0, True).reshape(-1, 2).astype(float)
        if len(a) < 3:
            continue
        a = (a + 0.5) / U * S
        pts = ' '.join(f'{x:.1f} {y:.1f}' for x, y in a)
        parts.append('M' + pts.replace(' ', ',', 1) + 'Z')
    # compact: "M x,y x y x y Z" -> use L-less polyline syntax (implicit lineto after M)
    return ''.join(parts)


def build(m):
    z = np.load(f'/home/claude/work/seg{m}.npz')
    lbl = z['lbl']
    H, W = lbl.shape
    bgr = cv2.imread(f'{IMG}/{SRC[m]}')
    sm = cv2.medianBlur(cv2.medianBlur(bgr, 5), 5) if m == 4 else cv2.medianBlur(bgr, 3)
    rgb = sm[..., ::-1]

    countries = sorted([c for c in D['tblcountry'] if c['map'] == m], key=lambda c: c['countryid'])
    conts = {c['countryid']: c['contid'] for c in D['tblcont'] if c['map'] == m}
    bon = sorted([b for b in D['tblbonus'] if b['map'] == m], key=lambda b: b['contid'])
    mp = [x for x in D['tblmap'] if x['map'] == m][0]

    # decor = non-country land (map4 grey land + unassigned land blobs)
    decor = lbl == -1
    labels = [c['countryid'] + 1 for c in countries]
    # joint smoothing at U x
    big = cv2.resize(lbl.astype(np.int16), (W * U, H * U), interpolation=cv2.INTER_NEAREST)
    if m == 3:
        big = fit_circles(big)
    best = np.full(big.shape, -1.0, np.float32)
    arg = np.zeros(big.shape, np.int16)
    sig = SIGMA[m]
    for v in [0, -1] + labels:
        ind = (big == v).astype(np.float32)
        if not ind.any():
            continue
        bl = cv2.GaussianBlur(ind, (0, 0), sig)
        upd = bl > best
        best[upd] = bl[upd]; arg[upd] = v
    out_c = []
    masks = {}
    for c in countries:
        v = c['countryid'] + 1
        mk = arg == v
        masks[c['countryid']] = mk
        path = contours_to_path(mk, EPS[m], min_piece=500, geom=(m == 3 and c['countryid'] not in CURVED))
        # label point: pole of inaccessibility of largest piece
        cc, n = ndi.label(mk)
        if n == 0:
            print('EMPTY', m, c['countryid']); continue
        sizes = np.bincount(cc.ravel()); sizes[0] = 0
        piece = cc == sizes.argmax()
        dt = cv2.distanceTransform(np.pad(piece, 1).astype(np.uint8), cv2.DIST_L2, 5)[1:-1, 1:-1]
        py, px = np.unravel_index(dt.argmax(), dt.shape)
        orig = lbl == v
        col = np.median(rgb[orig], axis=0)
        out_c.append(dict(id=c['countryid'], name=c['name'], continent=conts[c['countryid']],
                          color=tidy_colour(col),
                          label=[round(px / U * S, 1), round(py / U * S, 1)],
                          labelRoom=round(float(dt.max()) / U * S, 1),
                          legacyXY=[c['x'], c['y']], path=path))
    dec_path = contours_to_path(arg == -1, eps=0.9, min_area=60) if (arg == -1).any() else ''

    # adjacency (undirected, symmetrised)
    adj = set()
    for a in D['tbladjancency']:
        if a['map'] == m:
            adj.add(tuple(sorted((a['countryid'], a['adjacent']))))
    adj = sorted((int(a), int(b)) for a, b in adj)
    # which adjacent pairs actually share a border in the artwork?
    small = {k: cv2.resize(v.astype(np.uint8), (W, H), interpolation=cv2.INTER_AREA) > 0 for k, v in masks.items()}
    dil = {k: ndi.binary_dilation(v, np.ones((3, 3))) for k, v in small.items()}
    connectors = []
    touching = set()
    land_all = (lbl != 0)
    lab_pt = {c['id']: (c['label'][0] / S, c['label'][1] / S) for c in out_c}
    for a, b in adj:
        if (dil[a] & small[b]).any():
            touching.add((a, b)); continue
        # closest points between the two regions (original px)
        dtb = ndi.distance_transform_edt(~small[b])
        dist = float(dtb[small[a]].min())
        la = np.array(lab_pt[a]); lb = np.array(lab_pt[b])
        other = land_all & ~small[a] & ~small[b]
        def coast(mk, k=260):
            yy, xx = np.nonzero(mk & ndi.binary_dilation(~mk))
            if len(xx) > k:
                sel = np.linspace(0, len(xx) - 1, k).astype(int); yy, xx = yy[sel], xx[sel]
            return np.stack([xx, yy], 1).astype(float)
        A = coast(small[a]); B = coast(small[b])
        dx = A[:, None, 0] - B[None, :, 0]; dy = A[:, None, 1] - B[None, :, 1]
        L = np.hypot(dx, dy)
        score = L + 0.35 * np.hypot(A[:, 0] - la[0], A[:, 1] - la[1])[:, None] \
                  + 0.35 * np.hypot(B[:, 0] - lb[0], B[:, 1] - lb[1])[None, :]
        # penalise lines over other land (all pairs, 32 samples per line)
        ts = np.linspace(0.04, 0.96, 32)
        xs = (A[:, None, None, 0] + (B[None, :, None, 0] - A[:, None, None, 0]) * ts).astype(int)
        ys = (A[:, None, None, 1] + (B[None, :, None, 1] - A[:, None, None, 1]) * ts).astype(int)
        cross = other[ys, xs].mean(-1) + 0.5 * (small[a][ys, xs].mean(-1) + small[b][ys, xs].mean(-1))
        tot = score + 4 * L * cross
        i, j = np.unravel_index(tot.argmin(), tot.shape)
        p1 = A[i]; p2 = B[j]
        conn = dict(a=a, b=b)
        if dist > 0.45 * W:
            # wrap-around: run each end off the nearest side edge
            for key, msk in (('a', small[a]), ('b', small[b])):
                yy, xx = np.nonzero(msk)
                cx = xx.mean()
                if cx < W / 2:
                    j = xx.argmin(); pt = (xx[j], yy[j]); edge = 0
                else:
                    j = xx.argmax(); pt = (xx[j], yy[j]); edge = W
                conn[key + "Stub"] = [[round(float(pt[0]) * S, 1), round(float(pt[1]) * S, 1)], [edge * S, round(float(pt[1]) * S, 1)]]
            conn['wrap'] = True
        else:
            conn["line"] = [[round(float(p1[0]) * S, 1), round(float(p1[1]) * S, 1)], [round(float(p2[0]) * S, 1), round(float(p2[1]) * S, 1)]]
        conn['gap'] = round(dist, 1)
        conn["a"], conn["b"] = int(a), int(b); connectors.append(conn)
    # touching but not adjacent (worth a look)
    nonadj = []
    ids = sorted(small)
    for i, a in enumerate(ids):
        for b in ids[i + 1:]:
            if (a, b) not in adj and (ndi.binary_dilation(small[a], np.ones((3, 3))) & small[b]).sum() > 4:
                nonadj.append((a, b))

    data = dict(
        id=m, slug=SLUG[m], name=mp['name'], minPlayers=mp['minarmies'], maxPlayers=mp['maxarmies'],
        viewBox=[0, 0, W * S, H * S],
        continents=[dict(id=b['contid'], name=b['name'], bonus=b['bonus'],
                         legacyBg='#' + b['bgcolor'], legacyText='#' + b['textcolor'],
                         countries=sorted(c for c, k in conts.items() if k == b['contid'])) for b in bon],
        countries=out_c,
        adjacency=[list(p) for p in adj],
        connectors=connectors,
        decor=dec_path,
    )
    json.dump(data, open(f'/home/claude/work/out/{SLUG[m]}.json', 'w'), separators=(',', ':'))
    return data, touching, nonadj


if __name__ == '__main__':
    import os
    os.makedirs('/home/claude/work/out', exist_ok=True)
    for m in map(int, sys.argv[1:]):
        data, touching, nonadj = build(m)
        print(f"map {m} {data['name']}: {len(data['countries'])} countries, {len(data['adjacency'])} adj pairs, "
              f"{len(data['connectors'])} connectors; path bytes {sum(len(c['path']) for c in data['countries'])}")
        print('   connectors:', [(c['a'], c['b'], c['gap'], 'WRAP' if c.get('wrap') else '') for c in data['connectors']])
        print('   touching-but-not-adjacent:', nonadj)
