#!/usr/bin/env python3
"""
WealthWise Ad Video Generator
Output : wealthwise_ad.mp4  (1080×1920, 30 fps, 9 s)
Usage  : python3 make_video.py [path/to/music.mp3]
Deps   : Pillow, ffmpeg (both already available)
"""

import os, sys, math, subprocess
from PIL import Image, ImageDraw, ImageFont, ImageFilter

# ─── constants ────────────────────────────────────────────────────────────────
BASE  = os.path.dirname(os.path.abspath(__file__))
RES   = os.path.join(BASE, "resource")
OUT   = os.path.join(BASE, "wealthwise_ad.mp4")
MUSIC = sys.argv[1] if len(sys.argv) > 1 else None

W, H  = 1080, 1920
FPS   = 30
TOTAL = FPS * 9   # 270 frames

# Brand palette
BG_TOP   = (30,  0,  70)
BG_MID   = (60, 10, 130)
BG_BOT   = (90, 20, 170)
PURPLE   = (150, 80, 255)
LTPURPLE = (210, 170, 255)
WHITE    = (255, 255, 255)
GOLD     = (255, 215, 100)

# Scene frame ranges
SCENES = {
    "intro":     (0,   44),
    "dashboard": (45,  104),
    "reports":   (105, 164),
    "accounts":  (165, 224),
    "cta":       (225, 269),
}

# Phone mockup size  (≈ 42 % of width so UI covers 60-70 % of frame)
PH_W = 450
PH_H = int(PH_W * 2.1)   # ≈ 945 px — tall enough for modern phones
PH_Y = 140                # top of phone on canvas

# ─── helpers ─────────────────────────────────────────────────────────────────
def lerp(a, b, t):   return a + (b - a) * t
def clamp(v, lo=0.0, hi=1.0): return max(lo, min(hi, v))
def ease_out(t):     t = clamp(t); return 1 - (1 - t) ** 3
def ease_in_out(t):  t = clamp(t); return t * t * (3 - 2 * t)


def scene_t(frame, name):
    """Normalised 0→1 progress within a named scene."""
    s, e = SCENES[name]
    return clamp((frame - s) / max(e - s, 1))


def load_font(size):
    for path in [
        "/System/Library/Fonts/Helvetica.ttc",
        "/Library/Fonts/Arial.ttf",
        "/System/Library/Fonts/Arial.ttf",
    ]:
        try:
            return ImageFont.truetype(path, size)
        except Exception:
            pass
    return ImageFont.load_default()


def txt(draw, text, cx, y, font, color=WHITE, anchor="mt"):
    draw.text((cx, y), text, font=font, fill=color, anchor=anchor)


def overlay_text(img, text, cx, y, font, color=WHITE, alpha=1.0):
    """Draws text with opacity onto img (RGB)."""
    layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    d.text((cx, y), text, font=font, fill=(*color, int(255 * alpha)), anchor="mt")
    base = img.convert("RGBA")
    base.alpha_composite(layer)
    return base.convert("RGB")


# ─── background ──────────────────────────────────────────────────────────────
def make_bg():
    img = Image.new("RGB", (W, H))
    draw = ImageDraw.Draw(img)
    for y in range(H):
        t = y / H
        if t < 0.5:
            c = tuple(int(lerp(a, b, t * 2)) for a, b in zip(BG_TOP, BG_MID))
        else:
            c = tuple(int(lerp(a, b, (t - 0.5) * 2)) for a, b in zip(BG_MID, BG_BOT))
        draw.line([(0, y), (W, y)], fill=c)
    return img


def add_decorative_dots(img):
    """Subtle floating circles for depth."""
    d = ImageDraw.Draw(img)
    dots = [
        (120, 280, 18), (960, 420, 12), (80, 900, 22), (1000, 780, 15),
        (200, 1550, 14), (880, 1600, 20), (540, 380, 10), (330, 1750, 8),
    ]
    for cx, cy, r in dots:
        d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(160, 80, 255, 0),
                  outline=(160, 80, 255))
    return img


# ─── glow ────────────────────────────────────────────────────────────────────
def add_glow(img, cx, cy, radius=380, strength=0.55):
    glow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(glow)
    steps = 25
    for i in range(steps, 0, -1):
        r = int(radius * i / steps)
        a = int(strength * 90 * (1 - i / steps) ** 0.8)
        d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(140, 60, 255, a))
    base = img.convert("RGBA")
    base.alpha_composite(glow)
    return base.convert("RGB")


# ─── phone mockup ────────────────────────────────────────────────────────────
def make_phone(screenshot: Image.Image, pw=PH_W, ph=PH_H) -> Image.Image:
    """Wrap a screenshot in a minimal phone bezel (RGBA)."""
    pad_x, pad_y = 14, 24      # bezel thickness
    corner = 38                 # outer radius

    # Fit screenshot into inner area
    iw, ih = pw - pad_x * 2, ph - pad_y * 2
    shot = screenshot.convert("RGB")
    sw, sh = shot.size
    target_r = iw / ih
    if sw / sh > target_r:
        new_w = int(sh * target_r)
        shot = shot.crop(((sw - new_w) // 2, 0, (sw + new_w) // 2, sh))
    else:
        new_h = int(sw / target_r)
        shot = shot.crop((0, (sh - new_h) // 2, sw, (sh + new_h) // 2))
    shot = shot.resize((iw, ih), Image.LANCZOS)

    phone = Image.new("RGBA", (pw, ph), (0, 0, 0, 0))
    draw  = ImageDraw.Draw(phone)

    # Outer bezel
    draw.rounded_rectangle(
        [0, 0, pw - 1, ph - 1],
        radius=corner,
        fill=(22, 8, 50, 255),
        outline=(170, 100, 255, 220),
        width=3,
    )

    # Screen mask (rounded)
    mask = Image.new("L", (iw, ih), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        [0, 0, iw - 1, ih - 1], radius=corner - 10, fill=255
    )
    shot_rgba = shot.convert("RGBA")
    shot_rgba.putalpha(mask)
    phone.paste(shot_rgba, (pad_x, pad_y), shot_rgba)

    # Notch
    nw, nh = 90, 14
    nx = (pw - nw) // 2
    draw.rounded_rectangle(
        [nx, pad_y - 4, nx + nw, pad_y - 4 + nh],
        radius=7,
        fill=(10, 3, 25, 255),
    )

    # Home indicator
    hi_w = 80
    hx = (pw - hi_w) // 2
    draw.rounded_rectangle(
        [hx, ph - 14, hx + hi_w, ph - 8],
        radius=4,
        fill=(140, 80, 255, 160),
    )

    return phone


# ─── ken-burns ───────────────────────────────────────────────────────────────
def ken_burns(img: Image.Image, t: float, scale_end=1.07,
              px=0, py=-15) -> Image.Image:
    scale = lerp(1.0, scale_end, ease_in_out(t))
    w, h  = img.size
    nw, nh = int(w * scale), int(h * scale)
    scaled = img.resize((nw, nh), Image.LANCZOS)
    ox = (nw - w) // 2 + int(px * t)
    oy = (nh - h) // 2 + int(py * t)
    return scaled.crop((ox, oy, ox + w, oy + h))


# ─── composite helper ────────────────────────────────────────────────────────
def paste(base: Image.Image, element: Image.Image,
          x: int, y: int, alpha: float = 1.0) -> Image.Image:
    if element.mode != "RGBA":
        element = element.convert("RGBA")
    if alpha < 1.0:
        r, g, b, a = element.split()
        a = a.point(lambda v: int(v * alpha))
        element = Image.merge("RGBA", (r, g, b, a))
    base = base.convert("RGBA")
    base.alpha_composite(element, (x, y))
    return base.convert("RGB")


# ─── scene renderers ─────────────────────────────────────────────────────────
BG_CACHE = None

def render_frame(f: int, assets: dict) -> Image.Image:
    global BG_CACHE
    if BG_CACHE is None:
        BG_CACHE = make_bg()

    img  = BG_CACHE.copy()
    logo = assets["logo"]
    draw = ImageDraw.Draw(img)

    # ── Scene 1 · Intro ──────────────────────────────────────────────────────
    if SCENES["intro"][0] <= f <= SCENES["intro"][1]:
        t   = scene_t(f, "intro")
        fa  = ease_out(clamp(t * 2.2))
        rise = int(lerp(60, 0, ease_out(t)))   # logo floats up

        logo_sz = 220
        logo_s  = logo.resize((logo_sz, logo_sz), Image.LANCZOS)
        lx = (W - logo_sz) // 2
        ly = H // 2 - 300 + rise
        img = paste(img, logo_s, lx, ly, fa)

        # glow behind logo
        img = add_glow(img, W // 2, ly + logo_sz // 2, 300, 0.45)

        f72 = load_font(76)
        f44 = load_font(46)
        f36 = load_font(38)

        base_y = ly + logo_sz + 36
        img = overlay_text(img, "WealthWise",       W // 2, base_y,      f72, WHITE,    fa)
        img = overlay_text(img, "Smart Expense Tracker", W // 2, base_y + 96,  f44, LTPURPLE, fa)
        img = overlay_text(img, "Budget Planner  •  Money Manager",
                           W // 2, base_y + 154, f36, LTPURPLE, fa * 0.85)

    # ── Scene 2 · Dashboard ──────────────────────────────────────────────────
    elif SCENES["dashboard"][0] <= f <= SCENES["dashboard"][1]:
        t      = scene_t(f, "dashboard")
        slide  = ease_out(clamp(t * 2.8))
        phone_x = int(lerp(W + 20, (W - PH_W) // 2, slide))
        phone_cy = PH_Y + PH_H // 2

        img = add_glow(img, W // 2, phone_cy, 400, 0.50)

        shot = ken_burns(assets["dashboard"], t, px=0, py=-20)
        phone = make_phone(shot)
        img = paste(img, phone, phone_x, PH_Y)

        text_fa = ease_out(clamp((t - 0.35) * 3.0))
        ty = PH_Y + PH_H + 52
        f58 = load_font(60)
        f38 = load_font(40)
        img = overlay_text(img, "Track Every Expense",     W // 2, ty,      f58, WHITE,    text_fa)
        img = overlay_text(img, "Know where money goes",   W // 2, ty + 80, f38, LTPURPLE, text_fa)

    # ── Scene 3 · Reports ────────────────────────────────────────────────────
    elif SCENES["reports"][0] <= f <= SCENES["reports"][1]:
        t      = scene_t(f, "reports")
        slide  = ease_out(clamp(t * 2.8))
        phone_x = int(lerp(-PH_W - 20, (W - PH_W) // 2, slide))
        phone_cy = PH_Y + PH_H // 2

        img = add_glow(img, W // 2, phone_cy, 400, 0.50)

        shot = ken_burns(assets["reports"], t, px=18, py=0)
        phone = make_phone(shot)
        img = paste(img, phone, phone_x, PH_Y)

        text_fa = ease_out(clamp((t - 0.35) * 3.0))
        ty = PH_Y + PH_H + 52
        f58 = load_font(60)
        f38 = load_font(40)
        img = overlay_text(img, "Insights at a Glance",       W // 2, ty,      f58, WHITE,    text_fa)
        img = overlay_text(img, "Visual charts & analytics",   W // 2, ty + 80, f38, LTPURPLE, text_fa)

    # ── Scene 4 · Accounts ───────────────────────────────────────────────────
    elif SCENES["accounts"][0] <= f <= SCENES["accounts"][1]:
        t      = scene_t(f, "accounts")
        slide  = ease_out(clamp(t * 2.8))
        phone_x = int(lerp(W + 20, (W - PH_W) // 2, slide))
        phone_cy = PH_Y + PH_H // 2

        img = add_glow(img, W // 2, phone_cy, 400, 0.50)

        shot = ken_burns(assets["accounts"], t, px=-15, py=15)
        phone = make_phone(shot)
        img = paste(img, phone, phone_x, PH_Y)

        text_fa = ease_out(clamp((t - 0.35) * 3.0))
        ty = PH_Y + PH_H + 52
        f58 = load_font(60)
        f38 = load_font(40)
        img = overlay_text(img, "All Accounts, One Place",      W // 2, ty,      f58, WHITE,    text_fa)
        img = overlay_text(img, "Cash, bank & cards unified",   W // 2, ty + 80, f38, LTPURPLE, text_fa)

    # ── Scene 5 · CTA ────────────────────────────────────────────────────────
    elif SCENES["cta"][0] <= f <= SCENES["cta"][1]:
        t      = scene_t(f, "cta")
        fade_i = ease_out(clamp(t * 3.5))
        fade_o = 1.0 if t < 0.65 else 1 - ease_in_out(clamp((t - 0.65) / 0.35))
        fa     = fade_i * fade_o

        logo_sz = 200
        logo_s  = logo.resize((logo_sz, logo_sz), Image.LANCZOS)
        lx = (W - logo_sz) // 2
        ly = H // 2 - 280
        img = add_glow(img, W // 2, ly + logo_sz // 2 + 40, 320, 0.45)
        img = paste(img, logo_s, lx, ly, fa)

        f76 = load_font(78)
        f52 = load_font(54)
        f36 = load_font(38)

        base_y = ly + logo_sz + 28
        img = overlay_text(img, "WealthWise", W // 2, base_y, f76, WHITE, fa)

        # CTA button
        btn_w, btn_h = 520, 100
        bx = (W - btn_w) // 2
        by = base_y + 104

        btn_layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        bd = ImageDraw.Draw(btn_layer)
        bd.rounded_rectangle(
            [bx, by, bx + btn_w, by + btn_h],
            radius=50,
            fill=(170, 90, 255, int(255 * fa)),
        )
        img = img.convert("RGBA")
        img.alpha_composite(btn_layer)
        img = img.convert("RGB")

        img = overlay_text(img, "Download Now", W // 2, by + 22, f52, WHITE, fa)

        sub_y = by + btn_h + 44
        img = overlay_text(img, "100% Offline  •  Private & Secure",
                           W // 2, sub_y, f36, LTPURPLE, fa * 0.9)

    add_decorative_dots(img)
    return img


# ─── main ────────────────────────────────────────────────────────────────────
def main():
    print("Loading assets …")
    assets = {
        "logo":      Image.open(os.path.join(RES, "logowithname.png")).convert("RGBA"),
        "dashboard": Image.open(os.path.join(RES, "dashboard.jpg")).convert("RGB"),
        "reports":   Image.open(os.path.join(RES, "reports.jpg")).convert("RGB"),
        "accounts":  Image.open(os.path.join(RES, "account.jpg")).convert("RGB"),
    }

    # FFmpeg command
    cmd = [
        "ffmpeg", "-y",
        "-f", "rawvideo", "-vcodec", "rawvideo",
        "-s", f"{W}x{H}", "-pix_fmt", "rgb24",
        "-r", str(FPS), "-i", "pipe:0",
    ]
    if MUSIC and os.path.isfile(MUSIC):
        cmd += ["-i", MUSIC, "-c:a", "aac", "-b:a", "192k", "-shortest"]
        print(f"Music  : {MUSIC}")
    else:
        print("Music  : none (pass path as first argument to add music)")

    cmd += [
        "-vf", "format=yuv420p",
        "-c:v", "libx264", "-crf", "18", "-preset", "medium",
        OUT,
    ]

    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)

    print(f"Rendering {TOTAL} frames …")
    for f in range(TOTAL):
        if f % 30 == 0:
            print(f"  frame {f:>3}/{TOTAL}  ({f // FPS:.1f}s)", flush=True)
        frame = render_frame(f, assets)
        proc.stdin.write(frame.tobytes())

    proc.stdin.close()
    rc = proc.wait()

    if rc == 0:
        size_mb = os.path.getsize(OUT) / 1_048_576
        print(f"\n✓ Done → {OUT}  ({size_mb:.1f} MB)")
    else:
        print(f"\n✗ FFmpeg exited with code {rc}")
        sys.exit(rc)


if __name__ == "__main__":
    main()
