# Restyles the 2001 card pictures to match the site: crops off the old frames and
# label boxes, upscales to a 5:4 window (400x320), and tones everything in the
# site's ink / rust / paper palette.
#   python3 design/cards/build_cards.py <folder with the original gif/jpg files> public/img/cards
import os, sys; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); from common import names, ext
import numpy as np
from PIL import Image, ImageFilter, ImageOps
SRC, OUT = sys.argv[1], sys.argv[2]
W,H=400,320                                   # 5:4 art window, 2x for ~200x160 display
INK=np.array([28,21,18]); MID=np.array([122,72,50]); PAPER=np.array([239,230,216])
CONTAIN={'gun','knife','grenade','beaver','canoe','hockey','fastfood'}
LINEART={'beaver','canoe','hockey'}

def crop_src(n, im):
    w,h=im.size
    if n in ('dna','life','logic','eulercard','gausscard','newtoncard'):
        return im.crop((0,0,w,113))            # drop the empty label box and bar
    box=(7,7,w-7,h-7)
    if n in ('fatman','prison','fastfood'): box=(7,7,w-7,115)
    if n=='fatman': box=(8,8,w-8,115)
    if n=='prison': box=(9,9,w-9,115)
    return im.crop(box)

def trim_white(im, pad=4):
    a=np.asarray(im.convert('L'))
    ys,xs=np.where(a<235)
    x0,x1,y0,y1=max(xs.min()-pad,0),min(xs.max()+pad,a.shape[1]),max(ys.min()-pad,0),min(ys.max()+pad,a.shape[0])
    return im.crop((x0,y0,x1,y1))

def tritone(L):
    t=L[...,None]/255.0
    lo=INK+(MID-INK)*(t/0.5); hi=MID+(PAPER-MID)*((t-0.5)/0.5)
    return np.where(t<0.5, lo, hi).clip(0,255).astype(np.uint8)

for n in names:
    im=Image.open(f'{SRC}/{n}.{ext[n]}').convert('RGB')
    im=crop_src(n,im)
    if n in CONTAIN:
        im=trim_white(im)
        scale=min((W*0.84)/im.width,(H*0.84)/im.height)
        big=im.resize((round(im.width*scale),round(im.height*scale)),Image.LANCZOS)
        if n in LINEART: big=big.filter(ImageFilter.GaussianBlur(0.9))
        canvas=Image.new('RGB',(W,H),'white'); canvas.paste(big,((W-big.width)//2,(H-big.height)//2))
        L=np.asarray(ImageOps.autocontrast(canvas.convert('L'),cutoff=(1,0))).astype(float)
        if n in LINEART: L=np.clip((L-60)*1.6,0,255)     # crisp ink after smoothing
        # Clean off-white scan backgrounds to plain paper.
        cut={'knife':222,'gun':226}.get(n,232)
        L=np.where(L>cut,255,L*(255/cut)*0.98+0)
    else:
        # cover-crop to 5:4
        r=W/H; w,h=im.size
        if w/h>r: nw=round(h*r); im=im.crop(((w-nw)//2,0,(w-nw)//2+nw,h))
        else:
            nh=round(w/r); top=1 if n=='fatman' else (h-nh)//2   # keep the sign's headline
            im=im.crop((0,top,w,top+nh))
        big=im.resize((W,H),Image.LANCZOS)
        L=np.asarray(ImageOps.autocontrast(big.convert('L'),cutoff=1)).astype(float)
        # gentle vignette so full-bleed art sits in the frame
        yy,xx=np.mgrid[0:H,0:W]; d=np.sqrt(((xx-W/2)/(W/2))**2+((yy-H/2)/(H/2))**2)
        L=L*(1-0.22*np.clip(d-0.55,0,1))
    out=Image.fromarray(tritone(L)).filter(ImageFilter.UnsharpMask(radius=1.6,percent=60,threshold=2))
    out.save(f'{OUT}/{n}.webp',quality=86,method=6)
print('done')
