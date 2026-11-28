"""Artwork for revolutiongame.com: run build_icon.py, build_header.py, build_collage.py (needs fontTools,
Pillow and rsvg-convert). Output goes to design/out/; copy what changed into public/.

Shared helpers: palette, text-to-path (Gelasio, a Georgia-metric serif), map rendering, props."""
import json, colorsys, math, os
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen

REPO = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
OUT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'out')
os.makedirs(OUT_DIR, exist_ok=True)

# Site palette (public/index.html)
BG = '#14110f'; PANEL = '#1d1916'; LINE = '#2e2924'
CREAM = '#efe6d8'; MUTED = '#a89f92'; RED = '#c8402e'; RED_D = '#8f2a1e'
INK = '#2a231d'; PAPER = '#efe6d8'; PAPER_D = '#d9ccb6'
OLIVE = '#6f7350'; OLIVE_D = '#4f5238'; BRASS = '#c9a45c'

# Muted vintage-atlas tints for continents
TINTS = ['#c9a45c', '#8ea27a', '#7d93a6', '#b98479', '#a3a065', '#a8927a',
         '#6f9a96', '#b5937f', '#8c8aa8', '#c4b07a']

_fonts = {}
def font(weight=700, italic=False):
    key = (weight, italic)
    if key not in _fonts:
        p = '/usr/share/fonts/truetype/google-fonts/ofl/gelasio/' + (
            'Gelasio-Italic[wght].ttf' if italic else 'Gelasio[wght].ttf')
        f = TTFont(p)
        _fonts[key] = instancer.instantiateVariableFont(f, {'wght': weight})
    return _fonts[key]

def text_path(s, x, y, size, weight=700, tracking=0.0, anchor='start', italic=False):
    """Return (svg path d, width) for text s with baseline at y."""
    f = font(weight, italic)
    upm = f['head'].unitsPerEm
    cmap = f.getBestCmap(); gs = f.getGlyphSet(); hmtx = f['hmtx']
    k = size / upm
    names = [cmap.get(ord(ch), cmap.get(32)) for ch in s]
    width = sum(hmtx[n][0] * k for n in names) + tracking * size * (len(s) - 1)
    if anchor == 'middle': x -= width / 2
    elif anchor == 'end': x -= width
    pen = SVGPathPen(gs)
    cx = x
    for n in names:
        tp = TransformPen(pen, (k, 0, 0, -k, cx, y))
        gs[n].draw(tp)
        cx += hmtx[n][0] * k + tracking * size
    return pen.getCommands(), width

def text(s, x, y, size, fill, **kw):
    d, _ = text_path(s, x, y, size, **kw)
    return f'<path d="{d}" fill="{fill}"/>'

def load_map(slug):
    return json.load(open(f'{REPO}/maps/{slug}.json'))

def _shade(hexc, amt):
    r, g, b = (int(hexc[i:i + 2], 16) / 255 for i in (1, 3, 5))
    h, l, s = colorsys.rgb_to_hls(r, g, b)
    l = max(0, min(1, l + amt))
    r, g, b = colorsys.hls_to_rgb(h, l, s)
    return '#%02x%02x%02x' % (round(r * 255), round(g * 255), round(b * 255))

def map_group(slug, mono=None, stroke=INK, sw=2.2, opacity=1):
    """Countries as <g>, recoloured in vintage tints (or one mono colour)."""
    d = load_map(slug)
    order = {c['id']: i for i, c in enumerate(d['continents'])}
    out = [f'<g opacity="{opacity}" stroke="{stroke}" stroke-width="{sw}" stroke-linejoin="round">']
    for i, c in enumerate(d['countries']):
        if mono:
            fill = mono
        else:
            base = TINTS[order.get(c['continent'], 0) % len(TINTS)]
            fill = _shade(base, ((c['id'] * 37) % 7 - 3) * 0.018)
        out.append(f'<path fill-rule="evenodd" fill="{fill}" d="{c["path"]}"/>')
    out.append('</g>')
    return '\n'.join(out), d

def connectors(d, color=INK):
    o = [f'<g stroke="{color}" stroke-width="2.4" stroke-linecap="round" stroke-dasharray="1 7" fill="none" opacity=".7">']
    for c in d['connectors']:
        segs = [c['line']] if 'line' in c else [c['aStub'], c['bStub']]
        for (x1, y1), (x2, y2) in segs:
            o.append(f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}"/>')
    o.append('</g>')
    return '\n'.join(o)

# ---------------------------------------------------------------- props
# Flat "animated" toy-soldier style: rounded shapes, bold dark outline, one highlight.
def O(w=5): return f'stroke="{INK}" stroke-width="{w}" stroke-linejoin="round" stroke-linecap="round"'
OUT = O()

def tank(x, y, s=1, rot=0, body=OLIVE, dark=OLIVE_D, flip=False):
    sx = -s if flip else s
    return f'''<g transform="translate({x} {y}) rotate({rot}) scale({sx} {s})">
<ellipse cx="0" cy="62" rx="118" ry="12" fill="#000" opacity=".28"/>
<rect x="-110" y="14" width="220" height="46" rx="23" fill="{dark}" {OUT}/>
<g fill="{MUTED}" {O(4)}>{''.join(f'<circle cx="{cx}" cy="37" r="13"/>' for cx in (-80,-40,0,40,80))}</g>
<g fill="{INK}">{''.join(f'<circle cx="{cx}" cy="37" r="4"/>' for cx in (-80,-40,0,40,80))}</g>
<path d="M-120 18 L-96 -18 H98 L124 18 Z" fill="{body}" {OUT}/>
<path d="M-90 -10 H88" stroke="{CREAM}" stroke-width="5" stroke-linecap="round" opacity=".35"/>
<rect x="40" y="-62" width="150" height="20" rx="10" fill="{dark}" {OUT}/>
<rect x="178" y="-66" width="22" height="28" rx="6" fill="{dark}" {OUT}/>
<path d="M-58 -18 C-58 -66 -30 -82 8 -82 C46 -82 66 -62 66 -18 Z" fill="{body}" {OUT}/>
<path d="M-34 -50 C-28 -66 -12 -72 6 -72" stroke="{CREAM}" stroke-width="5" fill="none" stroke-linecap="round" opacity=".45"/>
<path d="M4 -82 V-96 M-6 -96 H14" {OUT} fill="none"/>
<path d="M-8 -48 l5.5 11 12 1.8 -8.7 8.5 2 12 -10.8 -5.7 -10.8 5.7 2 -12 -8.7 -8.5 12 -1.8z" fill="{CREAM}" transform="translate(14 8) scale(.9)"/>
</g>'''

def die(x, y, s=1, rot=0, face=5, fill=CREAM, pip=INK):
    pips = {1: [(0, 0)], 2: [(-1, -1), (1, 1)], 3: [(-1, -1), (0, 0), (1, 1)],
            4: [(-1, -1), (1, -1), (-1, 1), (1, 1)], 5: [(-1, -1), (1, -1), (0, 0), (-1, 1), (1, 1)],
            6: [(-1, -1), (1, -1), (-1, 0), (1, 0), (-1, 1), (1, 1)]}[face]
    p = ''.join(f'<circle cx="{px*22}" cy="{py*22}" r="8.5" fill="{pip}"/>' for px, py in pips)
    return f'''<g transform="translate({x} {y}) rotate({rot}) scale({s})">
<rect x="-44" y="-36" width="94" height="94" rx="20" fill="#000" opacity=".28"/>
<rect x="-48" y="-48" width="96" height="96" rx="20" fill="{fill}" {OUT}/>
<path d="M-34 -36 H20" stroke="#fff" stroke-width="6" stroke-linecap="round" opacity=".55"/>
{p}</g>'''

def card(x, y, s=1, rot=0):
    star = 'M0 -30 l8.8 17.8 19.7 2.9 -14.2 13.9 3.3 19.6 -17.6 -9.3 -17.6 9.3 3.3 -19.6 -14.2 -13.9 19.7 -2.9z'
    return f'''<g transform="translate({x} {y}) rotate({rot}) scale({s})">
<rect x="-62" y="-84" width="132" height="180" rx="14" fill="#000" opacity=".3"/>
<rect x="-70" y="-92" width="140" height="184" rx="14" fill="{RED}" {OUT}/>
<rect x="-56" y="-78" width="112" height="156" rx="8" fill="none" stroke="{CREAM}" stroke-width="3" opacity=".8"/>
<circle r="38" fill="none" stroke="{CREAM}" stroke-width="3" opacity=".8"/>
<path d="{star}" fill="{CREAM}"/>
</g>'''

def flag_pin(x, y, s=1, rot=0, color=RED, wave=True):
    return f'''<g transform="translate({x} {y}) rotate({rot}) scale({s})">
<ellipse cx="0" cy="2" rx="16" ry="5" fill="#000" opacity=".3"/>
<path d="M0 0 V-92" stroke="{INK}" stroke-width="7" stroke-linecap="round"/>
<path d="M0 0 V-92" stroke="{BRASS}" stroke-width="3" stroke-linecap="round"/>
<path d="M2 -90 C22 -98 38 -80 62 -88 V-54 C38 -46 22 -64 2 -56 Z" fill="{color}" {O(4.5)}/>
<path d="M10 -82 C22 -86 30 -78 44 -80" stroke="#fff" stroke-width="3.5" fill="none" stroke-linecap="round" opacity=".35"/>
<circle cy="-94" r="7" fill="{BRASS}" {O(3.5)}/>
</g>'''

def compass(x, y, s=1, rot=0):
    pts = []
    for i in range(8):
        a = math.radians(i * 45); L = 92 if i % 2 == 0 else 56; w = 14 if i % 2 == 0 else 10
        tip = (L * math.sin(a), -L * math.cos(a))
        l = (w * math.sin(a - math.pi / 2), -w * math.cos(a - math.pi / 2))
        r = (-l[0], -l[1])
        col = RED if i == 0 else (CREAM if i % 2 == 0 else MUTED)
        pts.append((i % 2, f'<path d="M{l[0]:.1f} {l[1]:.1f} L{tip[0]:.1f} {tip[1]:.1f} L{r[0]:.1f} {r[1]:.1f} Z" fill="{col}" {O(4)}/>'))
    body = ''.join(p for k, p in pts if k == 1) + ''.join(p for k, p in pts if k == 0)
    n = text('N', 0, -104, 34, CREAM, anchor='middle')
    return f'''<g transform="translate({x} {y}) rotate({rot}) scale({s})">
<circle r="74" fill="none" stroke="{CREAM}" stroke-width="3" opacity=".5"/>
<circle r="66" fill="none" stroke="{CREAM}" stroke-width="1.5" stroke-dasharray="2 8" opacity=".5"/>
{body}<circle r="11" fill="{BRASS}" {O(4)}/>{n}</g>'''

def plane(x, y, s=1, rot=0, body=CREAM, accent=RED):
    """Cartoon biplane, side view, facing right."""
    return f'''<g transform="translate({x} {y}) rotate({rot}) scale({s})">
<path d="M-120 -6 C-60 -30 40 -30 86 -14 C104 -8 104 10 86 14 C40 26 -60 22 -120 6 Z" fill="{body}" {OUT}/>
<path d="M-128 -38 L-104 -36 L-96 -2 L-128 -2 Z" fill="{accent}" {O(4)}/>
<rect x="-34" y="-64" width="96" height="16" rx="8" fill="{accent}" {O(4)}/>
<rect x="-40" y="10" width="110" height="16" rx="8" fill="{accent}" {O(4)}/>
<path d="M-6 -48 L-12 10 M40 -48 L36 10" {O(4)} fill="none"/>
<path d="M6 -22 C14 -40 40 -40 46 -22" fill="#7d93a6" {O(4)}/>
<circle cx="-56" cy="-2" r="12" fill="{accent}" {O(3.5)}/><circle cx="-56" cy="-2" r="5" fill="{body}"/>
<path d="M-90 -14 H50" stroke="#fff" stroke-width="4" stroke-linecap="round" opacity=".45"/>
<rect x="96" y="-6" width="12" height="12" rx="4" fill="{INK}"/>
<ellipse cx="104" cy="0" rx="6" ry="38" fill="{MUTED}" opacity=".55" {O(3)}/>
<path d="M14 26 L4 44 M50 26 L58 44" {O(4)} fill="none"/>
<circle cx="4" cy="48" r="9" fill="{INK}"/><circle cx="58" cy="48" r="9" fill="{INK}"/>
</g>'''

def soldier(x, y, s=1, color=RED, rot=0):
    """Board-game army token: rounded pawn with a helmet brim."""
    return f'''<g transform="translate({x} {y}) rotate({rot}) scale({s})">
<ellipse cy="4" rx="30" ry="8" fill="#000" opacity=".3"/>
<path d="M-28 0 C-28 -10 -20 -14 -14 -16 C-20 -30 -18 -44 -10 -50 H10 C18 -44 20 -30 14 -16 C20 -14 28 -10 28 0 Z" fill="{color}" {O(4)}/>
<circle cy="-62" r="15" fill="{color}" {O(4)}/>
<path d="M-22 -66 C-18 -84 18 -84 22 -66 Z" fill="{_shade(color,-.12)}" {O(4)}/>
<path d="M-8 -42 V-22" stroke="#fff" stroke-width="4" stroke-linecap="round" opacity=".35"/>
</g>'''

def arrow(path_d, color=RED, w=7, head_at=None, head_rot=0, dash='18 12'):
    out = f'<path d="{path_d}" fill="none" stroke="{color}" stroke-width="{w}" stroke-linecap="round" stroke-dasharray="{dash}"/>'
    if head_at:
        hx, hy = head_at
        out += f'<path transform="translate({hx} {hy}) rotate({head_rot})" d="M0 0 L-30 -16 L-22 0 L-30 16 Z" fill="{color}" stroke="{color}" stroke-width="3" stroke-linejoin="round"/>'
    return out

def emblem(size=512, simple=False):
    """App icon: red roundel tile with a cream flag planted on a horizon arc."""
    s = size / 512
    if simple:  # for 16/32 px: fewer, thicker shapes
        inner = f'''<path d="M150 404 V112" stroke="{CREAM}" stroke-width="44" stroke-linecap="round"/>
<path d="M172 112 C250 80 300 170 390 130 V280 C300 320 250 230 172 262 Z" fill="{CREAM}"/>'''
    else:
        inner = f'''<path d="M-40 450 C120 360 392 360 552 450 V560 H-40 Z" fill="{RED_D}"/>
<path d="M-40 450 C120 360 392 360 552 450" fill="none" stroke="{CREAM}" stroke-width="10" opacity=".35"/>
<path d="M176 392 V112" stroke="{INK}" stroke-width="34" stroke-linecap="round"/>
<path d="M176 392 V112" stroke="{CREAM}" stroke-width="20" stroke-linecap="round"/>
<circle cx="176" cy="100" r="22" fill="{BRASS}" stroke="{INK}" stroke-width="8"/>
<path d="M190 120 C260 90 310 170 400 134 V282 C310 318 260 238 190 268 Z" fill="{CREAM}" stroke="{INK}" stroke-width="12" stroke-linejoin="round"/>
<path d="M296 160 l11 22.3 24.6 3.6 -17.8 17.3 4.2 24.5 -22 -11.6 -22 11.6 4.2 -24.5 -17.8 -17.3 24.6 -3.6z" fill="{RED}"/>'''
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 512 512">
<defs><clipPath id="t"><rect width="512" height="512" rx="{120 if not simple else 96}"/></clipPath>
<radialGradient id="g" cx="35%" cy="25%" r="85%"><stop offset="0" stop-color="#d9553f"/><stop offset="1" stop-color="{RED}"/></radialGradient></defs>
<g clip-path="url(#t)"><rect width="512" height="512" fill="url(#g)"/>{inner}</g>
{'' if simple else f'<rect x="6" y="6" width="500" height="500" rx="116" fill="none" stroke="{INK}" stroke-width="12" opacity=".35"/>'}
</svg>'''
