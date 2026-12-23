"""Generate the Taoix app icon. Requires Pillow (uses supersampling for edges)."""

from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
ASSETS.mkdir(exist_ok=True)

S = 1024


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def gradient(size, start, end):
    img = Image.new("RGB", (size, size))
    px = img.load()
    for y in range(size):
        for x in range(size):
            t = min(1.0, max(0.0, (x * 0.45 + y * 0.55) / size))
            px[x, y] = lerp(start, end, t)
    return img


def rounded_mask(size, box, radius):
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle(box, radius=radius, fill=255)
    return mask


def star_points(cx, cy, outer, inner):
    return [
        (cx, cy - outer),
        (cx + inner, cy - inner),
        (cx + outer, cy),
        (cx + inner, cy + inner),
        (cx, cy + outer),
        (cx - inner, cy + inner),
        (cx - outer, cy),
        (cx - inner, cy - inner),
    ]


def main():
    base = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    bg = gradient(S, (27, 31, 49), (12, 14, 22)).convert("RGBA")
    mask = rounded_mask(S, (48, 48, S - 48, S - 48), 228)
    base.paste(bg, (0, 0), mask)

    border = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    bd = ImageDraw.Draw(border)
    bd.rounded_rectangle((48, 48, S - 48, S - 48), radius=228, outline=(150, 175, 255, 95), width=8)
    border = border.filter(ImageFilter.GaussianBlur(7))
    base = Image.alpha_composite(base, border)

    glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse((130, 110, 880, 860), fill=(69, 102, 255, 75))
    glow = glow.filter(ImageFilter.GaussianBlur(150))
    base = Image.alpha_composite(base, glow)

    main_star = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    star_grad = gradient(S, (177, 208, 255), (133, 118, 255)).convert("RGBA")
    star_mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(star_mask).polygon(star_points(500, 530, 392, 148), fill=255)
    main_star.paste(star_grad, (0, 0), star_mask)
    base = Image.alpha_composite(base, main_star)

    small = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(small).polygon(star_points(748, 256, 118, 42), fill=(211, 223, 255, 235))
    base = Image.alpha_composite(base, small)

    base = base.resize((512, 512), Image.Resampling.LANCZOS)
    base.save(ASSETS / "icon.png")
    base.save(
        ASSETS / "icon.ico",
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )
    print("wrote", ASSETS / "icon.ico")


if __name__ == "__main__":
    main()
