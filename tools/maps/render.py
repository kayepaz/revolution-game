"""Render map JSON -> styled standalone SVG (the 'modern' look)."""
import json, sys, html

THEMES = {
    'global-conquest': dict(sea0='#e3eef5', sea1='#c3d9e8', border='#ffffff', bw=1.1, shadow=0.28,
                            conn='#3d5266', decor='#cfd6dc'),
    'canadian-separation': dict(sea0='#edf3f6', sea1='#d3e2ea', border='#ffffff', bw=1.3, shadow=0.22,
                                conn='#3d5266', decor='#cfd6dc'),
    'henon-harga': dict(sea0='#f4f7fc', sea1='#dfe8f6', border='#2a2440', bw=1.0, shadow=0.18,
                        conn='#2a2440', decor='#cfd6dc', halo='#3d5bd9'),
    'shapes': dict(sea0='#faf8f3', sea1='#ece8de', border='#2b2a33', bw=2.4, shadow=0.20,
                   conn='#2b2a33', decor='#cfd6dc'),
    'united-states-of-advertising': dict(sea0='#2c4470', sea1='#1d2f50', border='#1b1d22', bw=1.0, shadow=0.35,
                                         conn='#e8eef7', decor='#4a4f5a', decorStroke='#30343c'),
}


def svg(data, show_ids=False):
    t = THEMES[data['slug']]
    x0, y0, W, H = data['viewBox']
    o = []
    o.append(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" '
             f'data-map="{data["slug"]}" role="img" aria-label="{html.escape(data["name"])} map">')
    o.append(f'<title>{html.escape(data["name"])}</title>')
    o.append('<defs>'
             f'<radialGradient id="sea" cx="50%" cy="45%" r="75%"><stop offset="0" stop-color="{t["sea0"]}"/>'
             f'<stop offset="1" stop-color="{t["sea1"]}"/></radialGradient>'
             '<filter id="shadow" x="-5%" y="-5%" width="110%" height="110%">'
             '<feGaussianBlur in="SourceAlpha" stdDeviation="2.2"/><feOffset dy="1.6" result="b"/>'
             f'<feComponentTransfer><feFuncA type="linear" slope="{t["shadow"]}"/></feComponentTransfer>'
             '<feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter>'
             '<filter id="halo" x="-10%" y="-10%" width="120%" height="120%">'
             '<feMorphology operator="dilate" radius="5" in="SourceAlpha" result="d"/>'
             '<feGaussianBlur in="d" stdDeviation="7" result="g"/>'
             f'<feFlood flood-color="{t.get("halo", "#000")}" flood-opacity="0.55"/>'
             '<feComposite in2="g" operator="in"/></filter>'
             '</defs>')
    o.append(f'<rect width="{W}" height="{H}" fill="url(#sea)"/>')
    if data['decor']:
        ds = t.get('decorStroke', 'none')
        o.append(f'<path class="decor" d="{data["decor"]}" fill="{t["decor"]}" stroke="{ds}" stroke-width="1" '
                 f'fill-rule="evenodd"/>')
    if 'halo' in t:
        o.append('<g filter="url(#halo)">' + ''.join(
            f'<path d="{c["path"]}" fill-rule="evenodd"/>' for c in data['countries']) + '</g>')
    # connectors under the land
    o.append(f'<g class="connectors" stroke="{t["conn"]}" stroke-width="2" stroke-linecap="round" '
             f'stroke-dasharray="1 6" opacity="0.75" fill="none">')
    for c in data['connectors']:
        if c.get('wrap'):
            for k in ('aStub', 'bStub'):
                (a, b), (p, q) = c[k]
                o.append(f'<line x1="{a}" y1="{b}" x2="{p}" y2="{q}" data-a="{c["a"]}" data-b="{c["b"]}"/>')
        else:
            (a, b), (p, q) = c['line']
            o.append(f'<line x1="{a}" y1="{b}" x2="{p}" y2="{q}" data-a="{c["a"]}" data-b="{c["b"]}"/>')
    o.append('</g>')
    o.append(f'<g class="countries" filter="url(#shadow)" stroke="{t["border"]}" stroke-width="{t["bw"]}" '
             f'stroke-linejoin="round">')
    for c in data['countries']:
        o.append(f'<path id="c{c["id"]}" data-id="{c["id"]}" data-continent="{c["continent"]}" '
                 f'fill="{c["color"]}" fill-rule="evenodd" d="{c["path"]}"><title>{html.escape(c["name"])}</title></path>')
    o.append('</g>')
    if show_ids:
        o.append('<g font-family="sans-serif" font-size="11" text-anchor="middle" font-weight="700">')
        for c in data['countries']:
            x, y = c['label']
            o.append(f'<circle cx="{x}" cy="{y}" r="10" fill="#fff" stroke="#222" stroke-width="1"/>'
                     f'<text x="{x}" y="{y + 4}" fill="#222">{c["id"]}</text>')
        o.append('</g>')
    o.append('</svg>')
    return '\n'.join(o)


if __name__ == '__main__':
    import subprocess
    for slug in sys.argv[1:]:
        d = json.load(open(f'/home/claude/work/out/{slug}.json'))
        open(f'/home/claude/work/out/{slug}.svg', 'w').write(svg(d))
        open(f'/home/claude/work/{slug}-ids.svg', 'w').write(svg(d, True))
        subprocess.run(['rsvg-convert', '-w', '1520', f'/home/claude/work/{slug}-ids.svg', '-o',
                        f'/home/claude/work/{slug}-ids.png'], check=True)
