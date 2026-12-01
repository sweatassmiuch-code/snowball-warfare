#!/usr/bin/env python3
"""Compose portrait shorts from rendered gameplay frames.

Overlays (hook, caption, CTA card) are drawn with Pillow using the game's own
fonts, then ffmpeg puts the frame sequence, overlays and music together.
"""
import json
import os
import subprocess
import sys

from PIL import Image, ImageDraw, ImageFont

FF = os.environ.get("FFMPEG", ".tools/ffmpeg")
FRAMES = os.environ.get("OUT_DIR", "tools/shorts/frames")
VIDEO = os.environ.get("VIDEO_DIR", "tools/shorts/videos")
OVERLAYS = "tools/shorts/overlays"
MUSIC = "public/assets/music/radio"
FPS = 30
CTA_LEN = 2.8
W, H = 1080, 1920

ANTON = ".tools/anton-400.ttf"
BARLOW = ".tools/barlow-condensed-700.ttf"

INK = (13, 27, 42)
ORANGE = (255, 90, 31)
ICE = (159, 208, 255)

os.makedirs(OVERLAYS, exist_ok=True)
os.makedirs(VIDEO, exist_ok=True)


def font(path, size):
    return ImageFont.truetype(path, size)


def wrap(draw, text, fnt, max_width):
    words, lines, line = text.split(), [], ""
    for w in words:
        trial = (line + " " + w).strip()
        if draw.textlength(trial, font=fnt) <= max_width or not line:
            line = trial
        else:
            lines.append(line)
            line = w
    if line:
        lines.append(line)
    return lines


def block(draw, lines, fnt, x, y, fill, stroke=0, stroke_fill=None, leading=0.98):
    """Draws lines, returns total height."""
    step = int(fnt.size * leading)
    for i, line in enumerate(lines):
        draw.text((x, y + i * step), line, font=fnt, fill=fill,
                  stroke_width=stroke, stroke_fill=stroke_fill)
    return step * len(lines)


def hook_overlay(clip):
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    fnt = font(ANTON, 100)
    lines = wrap(d, clip["hook"].upper(), fnt, 900)[:4]
    step = int(fnt.size * 0.98)
    pad = 30
    height = step * len(lines) + pad * 2
    # dark panel behind the hook so it stays readable on bright snow
    panel = Image.new("RGBA", (W, height + 24), (0, 0, 0, 0))
    pd = ImageDraw.Draw(panel)
    pd.rounded_rectangle([28, 0, W - 28, height], radius=22, fill=(8, 18, 30, 165))
    img.alpha_composite(panel, (0, 78))
    block(d, lines, fnt, 58, 78 + pad, (255, 255, 255, 255),
          stroke=7, stroke_fill=INK)

    cap = clip.get("caption")
    if cap:
        cf = font(BARLOW, 54)
        clines = wrap(d, cap, cf, 880)[:3]
        cstep = int(cf.size * 1.12)
        cheight = cstep * len(clines) + 36
        top = H - 96 - cheight
        d.rounded_rectangle([48, top, W - 48, top + cheight], radius=10,
                            fill=(255, 255, 255, 246), outline=INK, width=7)
        block(d, clines, cf, 48 + 30, top + 18, INK + (255,), leading=1.12)
    return img


def cta_overlay(clip):
    img = Image.new("RGB", (W, H), (0, 0, 0))
    d = ImageDraw.Draw(img)
    # deep winter gradient
    for y in range(H):
        t = y / H
        r = int(28 + 12 * (1 - t))
        g = int(62 - 30 * t)
        b = int(104 - 42 * t)
        d.line([(0, y), (W, y)], fill=(r, g, b))
    glow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse([-260, -320, W + 260, 520], fill=(255, 255, 255, 26))
    gd.ellipse([80, 120, 460, 420], fill=(255, 255, 255, 16))
    img = Image.alpha_composite(img.convert("RGBA"), glow)
    d = ImageDraw.Draw(img)

    kick = font(BARLOW, 40)
    kick_text = "SNOWBALL FIGHT  ·  ONE HIT  ·  NO HEALTH BARS"
    kw = d.textlength(kick_text, font=kick)
    d.text(((W - kw) / 2, 470), kick_text, font=kick, fill=ICE + (255,))

    big = font(ANTON, 200)
    snow_w = d.textlength("SNOW", font=big)
    down_w = d.textlength("DOWN", font=big)
    x0 = (W - (snow_w + down_w)) / 2
    d.text((x0, 545), "SNOW", font=big, fill=(255, 255, 255, 255),
           stroke_width=10, stroke_fill=INK)
    d.text((x0 + snow_w, 545), "DOWN", font=big, fill=ORANGE + (255,),
           stroke_width=10, stroke_fill=INK)

    d.rounded_rectangle([(W - 520) / 2, 840, (W + 520) / 2, 858], radius=9, fill=ORANGE + (255,))

    mid = font(ANTON, 74)
    for i, line in enumerate(["PLAY NOW", "IN YOUR BROWSER"]):
        lw = d.textlength(line, font=mid)
        d.text(((W - lw) / 2, 930 + i * 80), line, font=mid, fill=(255, 255, 255, 255),
               stroke_width=6, stroke_fill=INK)

    small = font(BARLOW, 44)
    sub = "FREE  ·  NO DOWNLOAD  ·  30 SECONDS TO START"
    sw = d.textlength(sub, font=small)
    d.text(((W - sw) / 2, 1120), sub, font=small, fill=(216, 240, 255, 255))

    badge = font(ANTON, 58)
    bt = "LINK IN BIO"
    bw = d.textlength(bt, font=badge)
    bx0, by0 = (W - bw) / 2 - 46, 1250
    d.rounded_rectangle([bx0, by0, bx0 + bw + 92, by0 + 104], radius=52,
                        fill=ORANGE + (255,))
    d.text((bx0 + 46, by0 + 16), bt, font=badge, fill=INK + (255,))
    return img


def compose(clip):
    cid = clip["id"]
    src = os.path.join(FRAMES, cid)
    count = len([f for f in os.listdir(src) if f.endswith(".jpg")]) if os.path.isdir(src) else 0
    if not count:
        print("skip (no frames)", cid)
        return
    run = count / FPS
    total = run + CTA_LEN

    hook_png = os.path.join(OVERLAYS, f"{cid}_hook.png")
    cta_png = os.path.join(OVERLAYS, f"{cid}_cta.png")
    hook_overlay(clip).save(hook_png)
    cta_overlay(clip).save(cta_png)

    out = os.path.join(VIDEO, f"{cid}.mp4")
    music = os.path.join(MUSIC, clip.get("music", "jingle-bells.mp3"))
    graph = ";".join([
        "[0:v]scale=1080:608:flags=lanczos,unsharp=5:5:0.7:5:5:0,setsar=1[fg]",
        "[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,"
        "boxblur=42:2,eq=brightness=-0.14:saturation=0.82[bg0]",
        "[bg0][fg]overlay=0:656:shortest=1[base]",
        "[1:v]format=rgba,hue=s=0[ovl]",
        "[base][ovl]overlay=0:0:shortest=1,setsar=1[v1]",
        "[2:v]scale=1080:1920,setsar=1,format=yuv420p[cta]",
        "[v1][cta]concat=n=2:v=1:a=0[vout]",
        f"[3:a]volume=0.6,afade=t=in:st=0:d=0.5,afade=t=out:st={total - 1.1:.2f}:d=1.1[aout]",
    ])
    cmd = [
        FF, "-hide_banner", "-loglevel", "error", "-y",
        "-framerate", str(FPS), "-i", os.path.join(src, "f_%04d.jpg"),
        "-loop", "1", "-t", f"{run:.3f}", "-i", hook_png,
        "-loop", "1", "-t", f"{CTA_LEN}", "-i", cta_png,
        "-stream_loop", "-1", "-t", f"{total:.3f}", "-i", music,
        "-filter_complex", graph,
        "-map", "[vout]", "-map", "[aout]",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p",
        "-r", str(FPS), "-c:a", "aac", "-b:a", "128k", "-shortest",
        "-movflags", "+faststart", out,
    ]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        print("FFMPEG FAILED", cid, r.stderr.strip().splitlines()[-3:])
        return
    print(f"composed {cid} {os.path.getsize(out) / 1e6:.2f}MB {total:.1f}s")


clips = json.loads(os.environ.get("CLIPS", "[]"))
if os.environ.get("CLIPS_FILE"):
    with open(os.environ["CLIPS_FILE"]) as fh:
        clips = json.load(fh)
for c in clips:
    compose(c)
    sys.stdout.flush()
