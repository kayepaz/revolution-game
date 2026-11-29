# Exact per-roll odds for every attack matchup (RULES.md §7.1): attacker 1-3 dice vs
# defender 1-2, dice sorted high to low, compared in pairs, defender wins ties.
import json, numpy as np
from fractions import Fraction
from itertools import product
out = {}
for n in (6, 12, 100):
    faces = np.arange(1, n + 1)
    def top2(k):
        # joint distribution of the (highest, second highest) of k dice, as an n x n count matrix
        m = np.zeros((n + 1, n + 1), dtype=np.int64)
        for roll in product(range(1, n + 1), repeat=k):
            s = sorted(roll, reverse=True)
            m[s[0], s[1] if k > 1 else 0] += 1
        return m, n ** k
    res = {}
    for a in (1, 2, 3):
        A, an = top2(a) if not (n == 100 and a == 3) else (None, None)
        if A is None:  # 100^3 = 1e6 rolls: still fine, but do it with numpy for speed
            r = np.stack(np.meshgrid(faces, faces, faces, indexing='ij'), -1).reshape(-1, 3)
            r = -np.sort(-r, axis=1)
            A = np.zeros((n + 1, n + 1), dtype=np.int64); np.add.at(A, (r[:, 0], r[:, 1]), 1); an = n ** 3
        for d in (1, 2):
            D, dn = top2(d)
            comps = min(a, d)
            tot = an * dn
            ia, ja = np.nonzero(A); id_, jd = np.nonzero(D)
            wa = A[ia, ja]; wd = D[id_, jd]
            # outcome per pair of (attacker top2, defender top2)
            win1 = ia[:, None] > id_[None, :]
            W = wa[:, None] * wd[None, :]
            if comps == 1:
                p_win = int((W * win1).sum())
                res[f"{a}v{d}"] = {"comparisons": 1, "attackerWins": p_win / tot, "defenderWins": 1 - p_win / tot}
            else:
                win2 = ja[:, None] > jd[None, :]
                both = int((W * (win1 & win2)).sum()); none = int((W * (~win1 & ~win2)).sum())
                res[f"{a}v{d}"] = {"comparisons": 2, "attackerWinsBoth": both / tot, "split": (tot - both - none) / tot, "defenderWinsBoth": none / tot}
    out[n] = res
    print(n, {k: {kk: round(vv, 4) for kk, vv in v.items()} for k, v in res.items()})
json.dump(out, open('odds.json', 'w'), indent=1)
