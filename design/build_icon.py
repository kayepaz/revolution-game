import os, subprocess, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib import emblem, OUT_DIR
from PIL import Image

O = OUT_DIR
open(f'{O}/icon.svg', 'w').write(emblem(512))
open(f'{O}/icon-simple.svg', 'w').write(emblem(512, simple=True))
for n in (512, 192, 180, 64, 48):
    subprocess.run(['rsvg-convert', '-w', str(n), f'{O}/icon.svg', '-o', f'{O}/icon-{n}.png'], check=True)
for n in (16, 32):
    subprocess.run(['rsvg-convert', '-w', str(n), f'{O}/icon-simple.svg', '-o', f'{O}/icon-{n}.png'], check=True)
imgs = {n: Image.open(f'{O}/icon-{n}.png').convert('RGBA') for n in (16, 32, 48, 64)}
imgs[64].save(f'{O}/favicon.ico', sizes=[(16, 16), (32, 32), (48, 48), (64, 64)],
              append_images=[imgs[16], imgs[32], imgs[48]])
# preview sheet: all sizes on site background, small ones also shown zoomed
sheet = Image.new('RGBA', (900, 300), '#14110f')
x = 30
for n in (192, 64, 48, 32, 16):
    im = imgs.get(n) or Image.open(f'{O}/icon-{n}.png')
    sheet.alpha_composite(im, (x, 150 - n // 2)); x += n + 40
for i, n in enumerate((32, 16)):
    z = imgs[n].resize((96, 96), Image.NEAREST)
    sheet.alpha_composite(z, (630 + i * 130, 102))
sheet.save(f'{O}/icon-preview.png')
