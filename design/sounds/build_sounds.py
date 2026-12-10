# Builds the game's sound packs from scratch: every sound is synthesised here, so
# there are no samples to license. Writes one MP3 per sound into public/sounds/<pack>/.
#   python3 design/sounds/build_sounds.py public/sounds
#
# Each pack has the same nine sounds (public/js/sound.js lists them):
#   roll-2-0, roll-1-0, roll-1-1, roll-0-1, roll-0-2   an attack roll, as
#       "<troops the defender lost>-<troops you lost>", so 2-0 is the best roll
#   turn      it's your turn (or your pick, or a new round)
#   message   a new message
#   card      you got a card
#   click     you selected a country (a tiny, quiet tick)
#   victory   a game was won (FR-21): plays with the celebration over the map
import os, subprocess, sys, tempfile, wave
import numpy as np
from scipy.signal import butter, fftconvolve, sosfilt

SR = 44100
rng = np.random.default_rng(2001)  # fixed seed, so rebuilding gives the same files

def T(d): return np.arange(int(SR * d)) / SR
def silence(d): return np.zeros(int(SR * d))
def noise(d): return rng.standard_normal(int(SR * d))
def filt(x, kind, f, order=2):
    return sosfilt(butter(order, f, btype=kind, fs=SR, output="sos"), x)

def place(buf, sig, at):
    i = int(SR * at)
    if i + len(sig) > len(buf): buf = np.concatenate([buf, np.zeros(i + len(sig) - len(buf))])
    buf[i:i + len(sig)] += sig
    return buf

def attack(x, a):
    n = max(1, int(SR * a)); x = x.copy(); x[:n] *= np.linspace(0, 1, n); return x

def reverb(x, length=0.9, tau=0.25, mix=0.25, cutoff=4000):
    ir = filt(noise(length), "lowpass", cutoff) * np.exp(-T(length) / tau)
    wet = fftconvolve(x, ir)[: len(x) + len(ir) - 1]
    wet *= np.max(np.abs(x)) / (np.max(np.abs(wet)) + 1e-9)
    dry = np.concatenate([x, np.zeros(len(wet) - len(x))])
    return dry * (1 - mix) + wet * mix

def loudness(x):
    """Loudest 0.4 s stretch, roughly as ears hear it (bass counts for less)."""
    y = filt(x, "highpass", 150) ** 2
    w = int(SR * 0.4)
    return np.sqrt(np.max(np.convolve(y, np.ones(w) / w, "same")))

def finish(x, level, tail=0.03, peak=0.9):
    """Scales a sound to a loudness (RMS of its loudest stretch), never peaking above `peak`."""
    x = x * min(level / (loudness(x) + 1e-9), peak / (np.max(np.abs(x)) + 1e-9))
    n = int(SR * tail); x[-n:] *= np.linspace(1, 0, n)       # no click at the end
    # trim trailing near-silence
    idx = np.nonzero(np.abs(x) > 2e-3)[0]
    return x[: (idx[-1] + n) if len(idx) else len(x)]

# notes
A4, C5, D5, Eb5, E5, G5, A5, B5 = 440.0, 523.25, 587.33, 622.25, 659.25, 783.99, 880.0, 987.77
C6, E6, G6, C7 = 1046.5, 1318.51, 1567.98, 2093.0
G3, C4, E4, G4 = 196.0, 261.63, 329.63, 392.0

# ---------------------------------------------------------------- Bells

def bell(f, dur=1.2, amp=1.0, bright=1.0, decay=0.45):
    """A small struck bell: a few inharmonic partials, the high ones dying first."""
    t = T(dur)
    parts = [(1.0, 1.0, 1.0), (2.0, 0.35 * bright, 0.6), (2.76, 0.28 * bright, 0.4),
             (5.40, 0.10 * bright, 0.22), (8.93, 0.04 * bright, 0.12)]
    x = sum(a * np.sin(2 * np.pi * f * r * t) * np.exp(-t / (decay * d)) for r, a, d in parts)
    return attack(x * amp, 0.004)

def seq(notes, gap, **kw):
    buf = silence(0.01)
    for i, n in enumerate(notes):
        f, amp = n if isinstance(n, tuple) else (n, 1.0)
        buf = place(buf, bell(f, amp=amp, **kw), i * gap)
    return buf

def bells():
    soft = dict(bright=0.35, decay=0.25)                    # duller, shorter: for bad rolls
    s = {
        "roll-2-0": seq([G5, C6], 0.09, decay=0.4),               # rising, bright
        "roll-1-0": seq([C6], 0, decay=0.35),                      # one bright ding
        "roll-1-1": seq([G5, (G5, 0.8)], 0.11, bright=0.6, decay=0.25),  # two even taps
        "roll-0-1": seq([A4], 0, **soft),                          # one low, muted
        "roll-0-2": seq([Eb5, C5], 0.12, **soft),                  # falling minor third
        "turn":     seq([C5, E5, G5, (C6, 0.9)], 0.12, decay=0.55),
        "message":  seq([B5, (E6, 0.85)], 0.1, bright=0.4, decay=0.3),
        "card":     seq([(C6, .7), (E6, .6), (G6, .55), (C7, .5)], 0.045, bright=0.5, decay=0.18),
    }
    return {k: finish(reverb(v, 0.8, 0.2, 0.18, 6000), 0.1) for k, v in s.items()}

# ---------------------------------------------------------------- War

def gunshot(amp=1.0, far=False):
    d = 0.5; t = T(d)
    crack = filt(noise(d), "bandpass", [400, 7000]) * (np.exp(-t / 0.010) + 0.25 * np.exp(-t / 0.09))
    thump = np.sin(2 * np.pi * (95 - 40 * np.minimum(t / 0.08, 1)) * t) * np.exp(-t / 0.05)
    x = crack + 0.9 * thump
    if far: x = filt(x, "lowpass", 1400) * 0.45
    return reverb(attack(x, 0.0008) * amp, 0.7, 0.18 if not far else 0.3, 0.2 if not far else 0.4, 3500)

def explosion(amp=1.0, size=1.0):
    d = 0.6 + 0.6 * size; t = T(d)
    rumble = filt(filt(noise(d), "lowpass", 380, 4), "highpass", 25) * np.exp(-t / (0.28 * size))
    sub = np.sin(2 * np.pi * np.cumsum(60 - 30 * np.minimum(t / 0.5, 1)) / SR) * np.exp(-t / (0.22 * size))
    debris = filt(noise(d) * (rng.random(len(t)) < 0.004), "highpass", 1500) * np.exp(-t / 0.25) * 0.6
    x = attack(rumble * 2.2 + sub * 1.3 + debris, 0.006)
    x = np.tanh(x * 1.6)                                    # a bit of grit
    return reverb(x * amp, 1.0, 0.3, 0.3, 1500)

def whistle(dur=0.38, f0=1700, f1=900):
    t = T(dur)
    f = f0 + (f1 - f0) * (t / dur) ** 1.4
    x = np.sin(2 * np.pi * np.cumsum(f) / SR) * (0.15 + 0.85 * (t / dur) ** 2)
    return attack(x * 0.35, 0.05)

def bugle_note(f, dur, amp=1.0):
    """A plain brass tone: harmonics that open up during the attack, light vibrato."""
    t = T(dur)
    vib = 1 + 0.004 * np.sin(2 * np.pi * 5.5 * t) * np.minimum(t / 0.15, 1)
    phase = 2 * np.pi * np.cumsum(f * vib) / SR
    open_ = np.minimum(t / 0.04, 1)
    x = sum((1 / n ** 0.95) * np.sin(n * phase) * open_ ** (n / 3) for n in range(1, 13))
    env = np.minimum(t / 0.02, 1) * np.minimum((dur - t) / 0.05, 1).clip(0, 1)
    return filt(x * env * amp, "lowpass", 4500)

def bugle(notes):
    buf, at = silence(0.01), 0.0
    for f, d in notes:
        buf = place(buf, bugle_note(f, d * 0.92), at); at += d
    return reverb(buf, 1.0, 0.28, 0.25, 4000)

def snare(amp=1.0):
    d = 0.18; t = T(d)
    x = filt(noise(d), "bandpass", [1200, 8000]) * np.exp(-t / 0.045) + 0.6 * np.sin(2 * np.pi * 185 * t) * np.exp(-t / 0.03)
    return attack(x * amp, 0.001)

def morse(code, f=760, unit=0.06):
    buf, at = silence(0.02), 0.02
    for c in code:
        d = unit if c == "." else unit * 3
        tone = np.sin(2 * np.pi * f * T(d))
        r = int(SR * 0.006); tone[:r] *= np.linspace(0, 1, r); tone[-r:] *= np.linspace(1, 0, r)
        buf = place(buf, tone, at); at += d + unit
    static = filt(noise(len(buf) / SR), "bandpass", [600, 3000]) * 0.05
    return filt(buf + static, "bandpass", [300, 3200])

def war():
    s = {}
    s["roll-2-0"] = place(place(gunshot(), gunshot(0.9), 0.13), bugle([(G4, 0.13), (C5, 0.42)]) * 0.55, 0.32)
    s["roll-1-0"] = place(gunshot(), bugle([(C5, 0.3)]) * 0.5, 0.2)
    s["roll-1-1"] = place(gunshot(0.9), gunshot(1.0, far=True), 0.2)
    s["roll-0-1"] = place(whistle(), explosion(0.8, 0.7), 0.36)
    s["roll-0-2"] = place(place(whistle(), explosion(1.0, 1.0), 0.36), explosion(0.75, 0.8), 0.62)
    # turn: a short call on the bugle's natural notes (original, not a real army call)
    s["turn"] = bugle([(G4, 0.12), (G4, 0.12), (C5, 0.24), (E5, 0.24), (G5, 0.55)])
    s["message"] = morse(".-.")                             # R: "received" in radio talk
    roll = silence(0.01)
    for i in range(12): roll = place(roll, snare(0.35 + 0.5 * i / 11), i * 0.034)
    s["card"] = reverb(place(roll, snare(1.2), 12 * 0.034 + 0.03), 0.6, 0.15, 0.2)
    return {k: finish(v, 0.09) for k, v in s.items()}

# ---------------------------------------------------------------- clicks
# Built after the packs, from their own random numbers, so adding them left the
# other sounds' files exactly as they were.

def tick(x, peak):
    """A click is too short to level by loudness: scale it to a low peak instead."""
    x = x / (np.max(np.abs(x)) + 1e-9) * peak
    n = int(SR * 0.005); x[-n:] *= np.linspace(1, 0, n)
    return x

def bells_click():
    t = T(0.09)                                             # a tiny, high glass tick
    x = (np.sin(2 * np.pi * 2637 * t) + 0.3 * np.sin(2 * np.pi * 2637 * 2.76 * t)) * np.exp(-t / 0.018)
    return tick(attack(x, 0.002), 0.2)

def war_click():
    r = np.random.default_rng(1)                            # a rifle safety: two small metal clicks
    def snap(amp):
        t = T(0.04)
        x = sosfilt(butter(2, [2500, 9000], btype="bandpass", fs=SR, output="sos"), r.standard_normal(len(t))) * np.exp(-t / 0.003)
        x += 0.5 * np.sin(2 * np.pi * 3100 * t) * np.exp(-t / 0.008)
        return attack(x * amp, 0.0005)
    return tick(place(snap(1.0), snap(0.55), 0.028), 0.2)

# ---------------------------------------------------------------- victory (FR-21)
# Built last, after the clicks, so the other sounds' files stay exactly as they were.

def bells_victory():
    """A rising peal that lands on a full, ringing chord."""
    run = seq([C5, E5, G5, C6, E6, G6], 0.11, decay=0.5)
    chord = sum(bell(f, dur=3.0, amp=a, decay=1.1) for f, a in [(C5, .8), (E5, .7), (G5, .7), (C6, 1.0), (E6, .55), (G6, .45), (C7, .3)])
    sparkle = seq([(C7, .35), (G6, .3), (E6, .3), (C7, .4)], 0.07, bright=0.5, decay=0.15)
    x = place(place(run, chord, 0.72), sparkle, 1.0)
    return finish(reverb(x, 1.2, 0.35, 0.25, 6000), 0.11)

def war_victory():
    """A bugle fanfare on the natural notes, then a three-volley salute in the distance."""
    fanfare = bugle([(G4, 0.14), (C5, 0.14), (E5, 0.14), (G5, 0.3), (E5, 0.14), (G5, 0.75)])
    x = place(silence(0.01), fanfare, 0.0)
    for i, at in enumerate([1.85, 2.45, 3.05]):
        x = place(x, gunshot(0.55, far=True), at)
        x = place(x, gunshot(0.5, far=True), at + 0.03)
    return finish(x, 0.1)

# ---------------------------------------------------------------- output

def write_mp3(x, path):
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f: tmp = f.name
    with wave.open(tmp, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR)
        w.writeframes((np.clip(x, -1, 1) * 32767).astype("<i2").tobytes())
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", tmp, "-codec:a", "libmp3lame", "-b:a", "64k",
                    "-map_metadata", "-1", "-id3v2_version", "0", path], check=True)
    os.unlink(tmp)

if __name__ == "__main__":
    out = sys.argv[1] if len(sys.argv) > 1 else "public/sounds"
    packs = {"bells": bells(), "war": war()}
    packs["bells"]["click"] = bells_click()
    packs["war"]["click"] = war_click()
    packs["bells"]["victory"] = bells_victory()
    packs["war"]["victory"] = war_victory()
    for pack, sounds in packs.items():
        os.makedirs(os.path.join(out, pack), exist_ok=True)
        for name, x in sounds.items():
            write_mp3(x, os.path.join(out, pack, f"{name}.mp3"))
            print(f"{pack}/{name}.mp3  {len(x) / SR:.2f}s")
