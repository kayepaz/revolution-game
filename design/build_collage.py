import os, sys, subprocess
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib import *

W, H = 1600, 1000
SEA = '#cdd6cf'

def sheet(slug, cx, cy, sc, rot, tape=True, right=False):
    g, d = map_group(slug, sw=2.6)
    vw, vh = d['viewBox'][2], d['viewBox'][3]
    pad, foot = 36, 150
    pw, ph = vw + 2 * pad, vh + pad + foot
    name = text(d['name'].upper(), pw - pad if right else pad, vh + pad + 66, 48, INK, weight=700, tracking=.08, anchor='end' if right else 'start')
    pl = text(f"{len(d['countries'])} COUNTRIES  ·  {d['minPlayers']}–{d['maxPlayers']} PLAYERS",
              pw - pad if right else pad, vh + pad + 114, 30, RED, weight=700, tracking=.12, anchor='end' if right else 'start')
    tapes = ''
    if tape:
        tapes = (f'<rect x="-70" y="-26" width="240" height="64" fill="{PAPER_D}" opacity=".8" transform="rotate(-32)"/>'
                 f'<rect x="{pw-170}" y="-30" width="240" height="64" fill="{PAPER_D}" opacity=".8" transform="rotate(28 {pw} 0)"/>')
    return f'''<g transform="translate({cx} {cy}) rotate({rot}) scale({sc}) translate({-pw/2} {-ph/2})">
<rect x="18" y="30" width="{pw}" height="{ph}" rx="6" fill="#000" opacity=".45" filter="url(#soft)"/>
<rect width="{pw}" height="{ph}" rx="6" fill="{PAPER}"/>
<rect x="{pad}" y="{pad}" width="{vw}" height="{vh}" fill="{SEA}"/>
<g transform="translate({pad} {pad})">
<g stroke="{INK}" stroke-width="1.2" opacity=".08">{''.join(f'<path d="M{x} 0 V{vh}"/>' for x in range(0, vw, 95))}{''.join(f'<path d="M0 {y} H{vw}"/>' for y in range(0, vh, 95))}</g>
{connectors(d)}{g}</g>
<rect x="{pad}" y="{pad}" width="{vw}" height="{vh}" fill="none" stroke="{INK}" stroke-width="4"/>
{name}{pl}{tapes}
</g>'''

# Maps: Global Conquest in the middle, the other four around it
sheets = [
    sheet('canadian-separation', 345, 245, .31, -6),
    sheet('henon-harga', 1262, 238, .31, 5, right=True),
    sheet('shapes', 330, 765, .30, 4),
    sheet('united-states-of-advertising', 1275, 768, .31, -4, right=True),
    sheet('global-conquest', 800, 500, .47, -1.5),
]

grid = ''.join(f'<path d="M{x} 0 V{H}"/>' for x in range(0, W + 1, 100)) + \
       ''.join(f'<path d="M0 {y} H{W}"/>' for y in range(0, H + 1, 100))

svg = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" role="img" aria-label="The five Revolution Game maps laid out on a campaign table with tanks, dice, cards and flags">
<defs>
<radialGradient id="table" cx="50%" cy="48%" r="72%"><stop offset="0" stop-color="#2c211b"/><stop offset=".7" stop-color="#1a1512"/><stop offset="1" stop-color="#0f0c0a"/></radialGradient>
<filter id="soft" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="14"/></filter>
</defs>
<rect width="{W}" height="{H}" fill="url(#table)"/>
<g stroke="{CREAM}" stroke-width="1" opacity=".045">{grid}</g>

{compass(915, 128, s=.55, rot=0)}
{plane(700, 118, s=.5, rot=-8)}
{arrow('M560 196 C600 170 610 150 640 136', color=CREAM, w=3.5, dash='3 11')}

{''.join(sheets[:4])}

{sheets[4]}
{arrow('M560 445 C610 360 720 345 780 395', head_at=(780, 395), head_rot=40, w=6)}
{arrow('M960 520 C1030 520 1060 545 1062 585', head_at=(1062, 585), head_rot=88, w=6)}


<!-- pins on the centre map -->
{flag_pin(640, 400, s=.62, rot=-3)}
{flag_pin(905, 390, s=.62, rot=4, color=CREAM)}
{flag_pin(1010, 560, s=.62, rot=2, color='#7d93a6')}

<!-- table props -->
{card(150, 512, s=.55, rot=-16)}
{card(205, 520, s=.55, rot=6)}
{tank(1450, 495, s=.62, rot=3, flip=True)}
{soldier(1500, 585, s=.75, color=RED)}
{soldier(1545, 600, s=.75, color=RED)}
{soldier(1455, 605, s=.75, color=CREAM)}
{tank(700, 905, s=.55, rot=-3)}
{die(895, 915, s=.5, rot=-14, face=6)}
{die(960, 935, s=.5, rot=11, face=5)}
{die(1022, 905, s=.5, rot=-4, face=3)}
{soldier(812, 958, s=.62, color='#7d93a6')}
</svg>'''
open(OUT_DIR + '/collage.svg', 'w').write(svg)
subprocess.run(['rsvg-convert', '-w', '1600', OUT_DIR + '/collage.svg', '-o', OUT_DIR + '/collage.png'], check=True)
