"""Optional Pillow contact sheets of the files on disk. Run after bake-rock-pbr.mjs."""

from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFont, ImageMath, ImageOps


ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "public/assets/materials/rock"
OUTPUT = ROOT / "work/v30-a2"
FONT = ImageFont.load_default(size=16)


def tiled(image, width):
    # Downsample across the wrap, including at both inner joins.
    tile = Image.new(image.mode, (image.width * 3, image.height * 3))
    for y in range(3):
        for x in range(3):
            tile.paste(image, (x * image.width, y * image.height))
    return tile.resize((width, width), Image.Resampling.LANCZOS)


def preview(name):
    # As in the projection shader, row zero is v=0 and +Y points up.
    albedo = ImageOps.flip(Image.open(SOURCE / f"{name}-albedo.webp")).convert("RGB")
    normal = ImageOps.flip(Image.open(SOURCE / f"{name}-normal.webp")).convert("RGB")
    ao, roughness, height, cavity = ImageOps.flip(Image.open(SOURCE / f"{name}-controls.png")).split()
    nx, ny, nz = normal.split()
    light = ImageMath.lambda_eval(
        lambda m: ((m["z"] - 127.5) * 0.34 + (m["y"] - 127.5) * 0.72
                   - (m["x"] - 127.5) * 0.6),
        x=nx.convert("F"), y=ny.convert("F"), z=nz.convert("F"),
    ).convert("L")
    ambient = ao.resize(normal.size).point(lambda a: a * 0.14)
    radiance = ImageChops.add(ambient, light.point(lambda n: n * 1.72))
    lighting = radiance.point(lambda n: 255 * (n / 255) ** (1 / 2.2))
    lit = Image.merge("RGB", [ImageChops.multiply(ch, lighting) for ch in albedo.split()])
    # Place the intersection of the four tile corners at the centre of a native crop.
    close = ImageChops.offset(lit, 384, 180).crop((0, 0, 768, 360))

    page = Image.new("RGB", (1576, 1234), "#181b22")
    draw = ImageDraw.Draw(page)

    def panel(image, label, x, y):
        draw.text((x, y), label, fill="#dedfe3", font=FONT)
        page.paste(image, (x, y + 24))

    panel(tiled(lit, 768), f"{name.upper()}    /    Raking light    3 x 3", 8, 6)
    panel(tiled(albedo, 384), "Albedo    3 x 3", 792, 6)
    panel(tiled(normal, 384), "Tangent normal    3 x 3", 1184, 6)
    panel(close, "Native resolution    /    Both joins cross at centre", 792, 414)
    for i, (image, label) in enumerate([
        (ao, "AO"), (ImageOps.autocontrast(roughness), "Roughness (expanded range)"),
        (height, "Height"), (cavity, "Cavity"),
    ]):
        panel(tiled(image, 384), f"{label}    3 x 3", 8 + 392 * i, 812)
    page.save(OUTPUT / f"bake-preview-{name}.png")


if __name__ == "__main__":
    OUTPUT.mkdir(parents=True, exist_ok=True)
    for lithology in ("sandstone", "basalt", "granite"):
        preview(lithology)
