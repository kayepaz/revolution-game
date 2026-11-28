import os, sys, subprocess
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib import *

W, H = 1600, 400
gc, _ = map_group('global-conquest', mono=CREAM, stroke=CREAM, sw=1.2, opacity=.07)
emb = emblem(512).replace('<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"',
                          '<svg x="70" y="112" width="168" height="168"')

grid = ''.join(f'<path d="M{x} 0 V{H}"/>' for x in range(0, W + 1, 80)) + \
       ''.join(f'<path d="M0 {y} H{W}"/>' for y in range(0, H + 1, 80))

title = text('Revolution Game', 268, 222, 96, CREAM, weight=700)
kicker = text('2001  ·  25TH ANNIVERSARY EDITION  ·  2026', 272, 124, 21, RED, weight=700, tracking=.16)
tag = text('Conquer the map. Outlast your rivals. Take your time.', 272, 274, 29, MUTED, weight=400, italic=True)

svg = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" role="img" aria-label="Revolution Game — 25th Anniversary Edition">
<defs>
<radialGradient id="glow" cx="18%" cy="45%" r="70%"><stop offset="0" stop-color="#2a1c16"/><stop offset="1" stop-color="{BG}"/></radialGradient>
<linearGradient id="fadeL" x1="0" x2="1"><stop offset=".35" stop-color="{BG}" stop-opacity="1"/><stop offset=".7" stop-color="{BG}" stop-opacity="0"/></linearGradient>
<linearGradient id="hill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2b2420"/><stop offset="1" stop-color="#1a1613"/></linearGradient>
</defs>
<rect width="{W}" height="{H}" fill="url(#glow)"/>
<g stroke="{CREAM}" stroke-width="1" opacity=".05">{grid}</g>
<g transform="translate(560 -40) scale(.78)">{gc}</g>
<rect width="{W}" height="{H}" fill="url(#fadeL)"/>

<!-- scene, right side -->
{arrow('M1230 290 C1250 190 1360 150 1440 196', color=RED, w=6, head_at=(1440, 196), head_rot=34)}
{arrow('M1150 40 C1190 30 1230 60 1272 76', color=CREAM, w=4, dash='4 12')}
{plane(1360, 84, s=.56, rot=-6)}
<path d="M1150 {H} C1200 320 1300 300 1380 312 C1460 322 1520 280 1600 290 V{H} Z" fill="url(#hill)"/>
<path d="M1150 {H} C1200 320 1300 300 1380 312 C1460 322 1520 280 1600 290" fill="none" stroke="{CREAM}" stroke-width="2" opacity=".12"/>
{flag_pin(1522, 294, s=.9, rot=2)}
{tank(1400, 330, s=.56, rot=-1)}
{soldier(1235, 362, s=.8, color=RED)}
{soldier(1282, 368, s=.8, color=RED)}
{soldier(1500, 360, s=.75, color=CREAM)}
{die(1180, 372, s=.38, rot=-12, face=6)}

<!-- branding -->
{emb}
{kicker}
{title}
{tag}
<rect y="{H-6}" width="{W}" height="6" fill="{RED}"/>
</svg>'''
open(OUT_DIR + '/header.svg', 'w').write(svg)
subprocess.run(['rsvg-convert', '-w', '1600', OUT_DIR + '/header.svg', '-o', OUT_DIR + '/header.png'], check=True)
subprocess.run(['rsvg-convert', '-w', '3200', OUT_DIR + '/header.svg', '-o', OUT_DIR + '/header@2x.png'], check=True)

# Compact version for phones: no scene, bigger type; the tagline is shown as page text instead.
CW, CH = 1000, 300
emb_c = emblem(512).replace('<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"',
                            '<svg x="40" y="70" width="160" height="160"')
gc_c, _ = map_group('global-conquest', mono=CREAM, stroke=CREAM, sw=1.4, opacity=.07)
compact = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {CW} {CH}" width="{CW}" height="{CH}" role="img" aria-label="Revolution Game — 25th Anniversary Edition">
<defs><radialGradient id="glow" cx="20%" cy="45%" r="80%"><stop offset="0" stop-color="#2a1c16"/><stop offset="1" stop-color="{BG}"/></radialGradient></defs>
<rect width="{CW}" height="{CH}" fill="url(#glow)"/>
<g transform="translate(300 -10) scale(.5)">{gc_c}</g>
{emb_c}
{text('25TH ANNIVERSARY EDITION', 232, 118, 27, RED, weight=700, tracking=.14)}
{text('Revolution Game', 230, 202, 78, CREAM, weight=700)}
<rect y="{CH-6}" width="{CW}" height="6" fill="{RED}"/>
</svg>'''
open(OUT_DIR + '/header-compact.svg', 'w').write(compact)
subprocess.run(['rsvg-convert', '-w', '1000', OUT_DIR + '/header-compact.svg', '-o', OUT_DIR + '/header-compact.png'], check=True)
