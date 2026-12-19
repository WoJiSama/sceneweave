#!/usr/bin/env python3
"""
Build a deterministic ZIP in work/pack-release/ without touching installed assets.
Requires the four free CC0 Standard packs extracted in work/quaternius/src/
(props, village, nature and outfits), NumPy and Pillow with WebP support.
"""
from __future__ import annotations

import hashlib
import json
import math
import pathlib
import re
import runpy
import shutil
import tempfile
import struct
import zipfile
from PIL import Image, ImageChops, ImageEnhance, ImageFilter, ImageOps

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = ROOT / "work" / "quaternius" / "src"
ZIP_OUT = ROOT / "work" / "pack-release" / "fantasy-medieval-assets-v1.zip"

PACK_ID = "fantasy-medieval"
VERSION = "v1"

# (category, [(source_pack, gltf_stem, rotate_y_deg), ...])
MODEL_MAP: list[tuple[str, list[tuple[str, str, int]]]] = [
    # Tavern / Interior
    ("trestle-table", [("props", "Table_Large", 0)]),
    ("watch-table", [("props", "BookStand", 0)]),
    ("wooden-bench", [("props", "Bench", 0)]),
    ("stool", [("props", "Stool", 0)]),
    ("bed", [("props", "Bed_Twin1", 0), ("props", "Bed_Twin2", 0)]),
    ("counter-kitchen", [("props", "Workbench_Drawers", 0), ("props", "Workbench", 0)]),
    ("barrel", [("props", "Barrel", 0), ("props", "Barrel_Holder", 0)]),
    ("open-cask", [("props", "Barrel_Apples", 0), ("props", "Bucket_Wooden_1", 0)]),
    ("crate", [
        ("props", "Crate_Wooden", 0),
        ("props", "FarmCrate_Empty", 0),
        ("props", "FarmCrate_Apple", 0),
        ("props", "FarmCrate_Carrot", 0),
        ("village", "Prop_Crate", 0),
    ]),
    ("grain-sack", [("props", "Bag", 0), ("props", "Pouch_Large", 0)]),
    ("cauldron", [("props", "Cauldron", 0)]),
    ("market-stall", [("props", "Stall_Empty", 0), ("props", "Stall_Cart_Empty", 0)]),
    ("anvil", [("props", "Anvil_Log", 0), ("props", "Anvil", 0)]),
    ("tool-rack", [("props", "WeaponStand", 0), ("props", "Peg_Rack", 0)]),
    ("candle-cluster", [("props", "CandleStick_Triple", 0), ("props", "CandleStick_Stand", 0)]),
    ("map-roll", [("props", "Scroll_1", 0), ("props", "Scroll_2", 0)]),
    ("rucksack", [("props", "Pouch_Large", 0)]),
    ("burial-urn", [("props", "Vase_2", 0), ("props", "Vase_4", 0)]),
    ("rubble-pile", [("props", "Vase_Rubble_Medium", 0), ("village", "Prop_Brick4", 0), ("village", "Prop_Brick3", 0)]),
    ("iron-cage", [("props", "Cage_Small", 0)]),
    ("chain-ring", [("props", "Chain_Coil", 0)]),
    # Street / Town
    ("handcart", [("village", "Prop_Wagon", 90), ("props", "Stall_Cart_Empty", 0)]),
    ("wooden-fence", [
        ("village", "Prop_WoodenFence_Single", 0),
        ("village", "Prop_WoodenFence_Extension1", 0),
        ("village", "Prop_WoodenFence_Extension2", 0),
    ]),
    # Wilderness / Nature
    ("pine-tree", [("nature", f"Pine_{i}", 0) for i in range(1, 6)]),
    ("broadleaf-tree", [("nature", f"CommonTree_{i}", 0) for i in range(1, 6)]),
    ("willow-tree", [("nature", f"TwistedTree_{i}", 0) for i in range(1, 4)]),
    ("dead-tree", [("nature", f"DeadTree_{i}", 0) for i in range(1, 4)]),
    ("shrub", [("nature", "Bush_Common", 0), ("nature", "Bush_Common_Flowers", 0)]),
    ("fern", [("nature", "Fern_1", 0), ("nature", "Plant_1", 0), ("nature", "Plant_7", 0)]),
    ("grass-tuft", [
        ("nature", "Grass_Common_Short", 0),
        ("nature", "Grass_Common_Tall", 0),
        ("nature", "Grass_Wispy_Short", 0),
        ("nature", "Grass_Wispy_Tall", 0),
    ]),
    ("flower-patch", [("nature", "Flower_3_Group", 0), ("nature", "Flower_4_Group", 0), ("nature", "Clover_1", 0)]),
    ("boulder", [("nature", f"Rock_Medium_{i}", 0) for i in range(1, 4)]),
    ("fallen-log", [("village", "Roof_Log", 0)]),
]

# Curated Medieval Village MegaKit architectural detail modules (mounted on procedural building shells).
# Paired window-* and shutters-* arrays share index order (0 = Round, 1 = Flat) so styles always match.
ARCH_MAP: list[tuple[str, list[tuple[str, str, int]]]] = [
    ("chimney", [("village", "Prop_Chimney", 0), ("village", "Prop_Chimney2", 0)]),
    ("dormer", [("village", "Roof_Dormer_RoundTile", 0)]),
    ("gable-supports", [("village", "Roof_FrontSupports", 0)]),
    ("corbel", [("village", "Prop_Support", 0)]),
    ("door-frame", [("village", "DoorFrame_Round_WoodDark", 0), ("village", "DoorFrame_Round_Brick", 0)]),
    ("door-leaf", [("village", "Door_1_Round", 0), ("village", "Door_2_Round", 0), ("village", "Door_4_Round", 0)]),
    ("window-wide", [("village", "Window_Wide_Round1", 0), ("village", "Window_Wide_Flat1", 0)]),
    ("window-thin", [("village", "Window_Thin_Round1", 0), ("village", "Window_Thin_Flat1", 0)]),
    ("shutters-wide", [("village", "WindowShutters_Wide_Round_Open", 0), ("village", "WindowShutters_Wide_Flat_Open", 0)]),
    ("shutters-thin", [("village", "WindowShutters_Thin_Round_Open", 0), ("village", "WindowShutters_Thin_Flat_Open", 0)]),
    ("vine", [("village", "Prop_Vine1", 0), ("village", "Prop_Vine2", 0), ("village", "Prop_Vine4", 0)]),
    ("balcony", [("village", "Balcony_Cross_Straight", 0), ("village", "Balcony_Simple_Straight", 0)]),
]


def slugify(name: str) -> str:
    stem = pathlib.Path(name).stem.lower()
    return re.sub(r"[^a-z0-9]+", "-", stem).strip("-")


def is_normal(name: str) -> bool:
    low = name.lower()
    return "normal" in low and "normaltree" not in low.replace("normaltree_normal", "")


def is_data_map(name: str) -> bool:
    low = name.lower()
    return low.endswith("_normal.png") or low.endswith("_orm.png") or low.endswith("_roughness.png") or "noise" in low


def needs_alpha(name: str) -> bool:
    low = name.lower()
    return any(k in low for k in ("leaf", "leaves", "flower", "grass", "vine", "petal"))


def resize_max(im: Image.Image, max_side: int) -> Image.Image:
    w, h = im.size
    if max(w, h) <= max_side:
        return im
    scale = max_side / max(w, h)
    return im.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.Resampling.LANCZOS)


def save_webp(im: Image.Image, dest: pathlib.Path, max_side: int, quality: int, keep_alpha: bool = False) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    out = resize_max(im, max_side)
    if keep_alpha and out.mode in ("RGBA", "LA", "P"):
        out = out.convert("RGBA")
        # Premultiply-free clean alpha edge bleed is preserved via exact=False
        out.save(dest, "WEBP", quality=quality, method=5, alpha_quality=92)
    else:
        out.convert("RGB").save(dest, "WEBP", quality=quality, method=5)


def pack_glb(gltf: dict, bin_bytes: bytes, dest: pathlib.Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    json_bytes = json.dumps(gltf, separators=(",", ":"), ensure_ascii=True).encode("utf-8")
    json_pad = (4 - len(json_bytes) % 4) % 4
    json_bytes += b" " * json_pad
    bin_pad = (4 - len(bin_bytes) % 4) % 4
    bin_chunk = bin_bytes + (b"\x00" * bin_pad)
    total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_chunk)
    header = struct.pack("<III", 0x46546C67, 2, total_len)
    c0 = struct.pack("<II", len(json_bytes), 0x4E4F534A)
    c1 = struct.pack("<II", len(bin_chunk), 0x004E4942)
    dest.write_bytes(header + c0 + json_bytes + c1 + bin_chunk)


def wrap_rotate_y(gltf: dict, deg: int) -> None:
    if deg % 360 == 0:
        return
    rad = math.radians(deg)
    q = [0.0, math.sin(rad / 2.0), 0.0, math.cos(rad / 2.0)]
    nodes = gltf.setdefault("nodes", [])
    scenes = gltf.get("scenes", [])
    if not scenes:
        return
    scene_idx = gltf.get("scene", 0)
    root_children = scenes[scene_idx].get("nodes", [])
    if not root_children:
        return
    wrapper_idx = len(nodes)
    nodes.append({"name": "SceneweaveRoot", "rotation": q, "children": list(root_children)})
    scenes[scene_idx]["nodes"] = [wrapper_idx]


def build_models(out: pathlib.Path) -> tuple[list[dict], dict[str, list[str]], dict[tuple[str, str], str]]:
    models_dir = out / "models"
    textures_needed: dict[tuple[str, str], str] = {}
    used_slugs: dict[str, tuple[str, str]] = {}
    built_files: dict[tuple[str, str, int], str] = {}
    manifest_models: list[dict] = []
    manifest_arch: dict[str, list[str]] = {}

    def convert(pack: str, stem: str, rot_y: int) -> str:
        key = (pack, stem, rot_y)
        if key in built_files:
            return built_files[key]
        src_dir = SRC / pack / "gltf"
        gltf_path = src_dir / f"{stem}.gltf"
        if not gltf_path.exists():
            raise FileNotFoundError(f"Missing glTF: {gltf_path}")
        gltf = json.loads(gltf_path.read_text("utf-8"))
        buffers = gltf.get("buffers", [])
        if len(buffers) != 1 or "uri" not in buffers[0]:
            raise ValueError(f"Unsupported buffer layout in {gltf_path}")
        bin_path = src_dir / buffers[0]["uri"]
        bin_bytes = bin_path.read_bytes()
        del buffers[0]["uri"]
        buffers[0]["byteLength"] = len(bin_bytes)

        # Rewrite image URIs to shared ../textures/<slug>.webp
        for img in gltf.get("images", []):
            uri = img.get("uri")
            if not uri:
                continue
            tkey = (pack, uri)
            if tkey not in textures_needed:
                base_slug = slugify(uri)
                if base_slug in used_slugs and used_slugs[base_slug] != tkey:
                    base_slug = f"{pack}-{base_slug}"
                used_slugs[base_slug] = tkey
                textures_needed[tkey] = f"{base_slug}.webp"
            img["uri"] = f"../textures/{textures_needed[tkey]}"
            img["mimeType"] = "image/webp"

        # A WebP image without a fallback requires EXT_texture_webp in glTF 2.0.
        if gltf.get("textures"):
            for texture in gltf["textures"]:
                texture.setdefault("extensions", {})["EXT_texture_webp"] = {"source": texture.pop("source")}
            for key in ("extensionsUsed", "extensionsRequired"):
                gltf[key] = sorted(set(gltf.get(key, [])) | {"EXT_texture_webp"})

        # Clean up alphaMode on solid bark materials
        for mat in gltf.get("materials", []):
            mname = (mat.get("name") or "").lower()
            if "bark" in mname and mat.get("alphaMode") == "MASK":
                mat.pop("alphaMode", None)
                mat.pop("alphaCutoff", None)
                mat["doubleSided"] = False
            elif mat.get("alphaMode") == "MASK" and "alphaCutoff" not in mat:
                mat["alphaCutoff"] = 0.45

        wrap_rotate_y(gltf, rot_y)
        gltf.setdefault("asset", {})["copyright"] = "Quaternius (CC0 1.0 Universal)"

        out_name = f"{pack}-{slugify(stem)}.glb"
        pack_glb(gltf, bin_bytes, models_dir / out_name)
        rel = f"models/{out_name}"
        built_files[key] = rel
        return rel

    for category, specs in MODEL_MAP:
        variant_files = [convert(pack, stem, rot_y) for pack, stem, rot_y in specs]
        entry: dict = {
            "id": f"quaternius-{category}",
            "category": category,
            "file": variant_files[0],
            "license": "CC0-1.0",
        }
        if len(variant_files) > 1:
            entry["variants"] = variant_files
        manifest_models.append(entry)

    for slot, specs in ARCH_MAP:
        manifest_arch[slot] = [convert(pack, stem, rot_y) for pack, stem, rot_y in specs]

    return manifest_models, manifest_arch, textures_needed


def build_shared_textures(out: pathlib.Path, textures_needed: dict[tuple[str, str], str]) -> None:
    tex_dir = out / "textures"
    for (pack, uri), out_name in sorted(textures_needed.items(), key=lambda kv: kv[1]):
        src_path = SRC / pack / "gltf" / uri
        im = Image.open(src_path)
        if is_data_map(uri):
            q = 88 if uri.lower().endswith("_normal.png") else 84
            save_webp(im, tex_dir / out_name, 512, q, keep_alpha=False)
        elif needs_alpha(uri):
            if uri.lower() == "leaves_twistedtree_c.png":
                # Raw file is flat red intended for a shader tint; recolor to lush sage-olive preserving alpha.
                rgba = resize_max(im.convert("RGBA"), 1024)
                _, _, _, alpha = rgba.split()
                w, h = rgba.size
                tinted = Image.new("RGB", (w, h))
                tpx = tinted.load()
                for y in range(h):
                    shade = 0.86 + 0.24 * (y / max(1, h - 1))
                    for x in range(w):
                        tpx[x, y] = (int(78 * shade), int(118 * shade), int(38 * shade))
                tinted.putalpha(alpha)
                tinted.save(tex_dir / out_name, "WEBP", quality=86, method=5, alpha_quality=92)
            else:
                save_webp(im, tex_dir / out_name, 1024, 86, keep_alpha=True)
        elif uri.lower() == "t_roundtiles_basecolor.png":
            tiles_soft, _ = soften_round_tiles(im)
            save_webp(tiles_soft, tex_dir / out_name, 1024, 84, keep_alpha=False)
        else:
            save_webp(im, tex_dir / out_name, 1024, 84, keep_alpha=False)


def tile_wood_strip(im: Image.Image, y0: int, y1: int, rows: int = 4) -> Image.Image:
    w, _ = im.size
    strip = im.crop((0, y0, w, y1))
    sw, sh = strip.size
    canvas = Image.new(im.mode, (sw, sh * rows))
    offsets = [0, int(sw * 0.37), int(sw * 0.71), int(sw * 0.19)]
    for r in range(rows):
        off = offsets[r % len(offsets)]
        shifted = ImageChops.offset(strip, off, 0)
        canvas.paste(shifted, (0, r * sh))
    return canvas


def soften_round_tiles(im: Image.Image) -> tuple[Image.Image, Image.Image]:
    """Tone down bright neon-green moss into olive moss, and produce a neutral tintable variant."""
    rgb = resize_max(im.convert("RGB"), 1024)
    px = rgb.load()
    w, h = rgb.size
    neutral = Image.new("RGB", (w, h))
    npx = neutral.load()
    for y in range(h):
        for x in range(w):
            r, g, b = px[x, y]
            # Detect vivid green moss pixels tucked under tiles
            if g > r + 20 and g > b + 40:
                nr = min(255, int(r * 0.85 + 22))
                ng = int(g * 0.68 + 18)
                nb = min(255, int(b * 0.9 + 28))
                px[x, y] = (nr, ng, nb)
                lum = int(0.35 * nr + 0.50 * ng + 0.15 * nb)
                npx[x, y] = (min(255, lum + 35), min(255, lum + 42), min(255, lum + 22))
            else:
                # Normalize terracotta mean (~170,88,52) to bright neutral (~195) for clean tint multiplication
                lum = int(0.38 * r + 0.44 * g + 0.18 * b)
                val = max(48, min(245, int(lum * 1.48)))
                npx[x, y] = (val, val, val)
    return rgb, neutral


def tint_painterly(base: Image.Image, dark: tuple[int, int, int], light: tuple[int, int, int], contrast: float = 1.45) -> Image.Image:
    gray = ImageOps.grayscale(resize_max(base, 1024))
    gray = ImageOps.autocontrast(gray, cutoff=2)
    gray = ImageEnhance.Contrast(gray).enhance(contrast)
    return ImageOps.colorize(gray, black=dark, white=light)


def build_surface_textures(out: pathlib.Path) -> dict[str, dict]:
    vdir = SRC / "village" / "gltf"
    sdir = out / "textures" / "surfaces"
    sdir.mkdir(parents=True, exist_ok=True)
    surfaces: dict[str, dict] = {}

    def add_set(key: str, color: Image.Image, normal: Image.Image | None, rough: Image.Image | None,
                repeat: list[float], color_max: int = 1024, normal_file: str | None = None, rough_file: str | None = None) -> None:
        c_rel = f"textures/surfaces/{key}-color.webp"
        save_webp(color, out / c_rel, color_max, 84)
        entry: dict = {"color": c_rel, "repeatMeters": repeat}
        if normal is not None:
            n_rel = f"textures/surfaces/{key}-normal.webp"
            save_webp(normal, out / n_rel, 512, 88)
            entry["normal"] = n_rel
        elif normal_file:
            entry["normal"] = normal_file
        if rough is not None:
            r_rel = f"textures/surfaces/{key}-roughness.webp"
            save_webp(rough, out / r_rel, 512, 84)
            entry["roughness"] = r_rel
        elif rough_file:
            entry["roughness"] = rough_file
        surfaces[key] = entry

    plaster_c = Image.open(vdir / "T_Plaster_BaseColor.png")
    plaster_n = Image.open(vdir / "T_Plaster_Normal.png")
    plaster_orm = Image.open(vdir / "T_Plaster_ORM.png").convert("RGB")
    plaster_r = plaster_orm.split()[1]  # G channel = roughness
    # Brighten plaster slightly so town wallColor multiplier stays faithful and warm
    plaster_warm = ImageEnhance.Brightness(plaster_c).enhance(1.12)
    add_set("plaster", plaster_warm, plaster_n, plaster_r, [2.8, 2.8])

    brick_c = Image.open(vdir / "T_Brick_BaseColor.png")
    brick_n = Image.open(vdir / "T_Brick_Normal.png")
    brick_r = Image.open(vdir / "T_Brick_Roughness.png")
    add_set("brick", brick_c, brick_n, brick_r, [2.4, 2.4])

    red_brick_c = Image.open(vdir / "T_RedBrick_BaseColor.png")
    add_set("red-brick", red_brick_c, None, None, [2.4, 2.4],
            normal_file=surfaces["brick"]["normal"], rough_file=surfaces["brick"]["roughness"])

    uneven_c = Image.open(vdir / "T_UnevenBrick_BaseColor.png")
    uneven_n = Image.open(vdir / "T_UnevenBrick_Normal.png")
    uneven_r = Image.open(vdir / "T_UnevenBrick_Roughness.png")
    add_set("uneven-stone", uneven_c, uneven_n, uneven_r, [2.5, 2.5])

    # Warm slightly richer cobblestone variant for medieval roads & alleys
    cobble_c = ImageEnhance.Contrast(ImageEnhance.Brightness(uneven_c).enhance(0.95)).enhance(1.08)
    add_set("cobble", cobble_c, None, None, [2.2, 2.2],
            normal_file=surfaces["uneven-stone"]["normal"], rough_file=surfaces["uneven-stone"]["roughness"])

    tiles_raw = Image.open(vdir / "T_RoundTiles_BaseColor.png")
    tiles_c, tiles_neutral = soften_round_tiles(tiles_raw)
    tiles_n = Image.open(vdir / "T_RoundTiles_Normal.png")
    tiles_r = Image.open(vdir / "T_RoundTiles_Roughness.png")
    add_set("round-tiles", tiles_c, tiles_n, tiles_r, [2.2, 2.2])
    add_set("round-tiles-neutral", tiles_neutral, None, None, [2.2, 2.2],
            normal_file=surfaces["round-tiles"]["normal"], rough_file=surfaces["round-tiles"]["roughness"])

    wood_c = Image.open(vdir / "T_WoodTrim_BaseColor.png")
    wood_n = Image.open(vdir / "T_WoodTrim_Normal.png")
    wood_r = Image.open(vdir / "T_WoodTrim_Roughness.png")
    add_set("wood-light", tile_wood_strip(wood_c, 8, 624, 4), tile_wood_strip(wood_n, 8, 624, 4),
            tile_wood_strip(wood_r, 8, 624, 4), [2.6, 2.2])
    add_set("wood-dark", tile_wood_strip(wood_c, 648, 1256, 4), tile_wood_strip(wood_n, 648, 1256, 4),
            tile_wood_strip(wood_r, 648, 1256, 4), [2.6, 2.2])

    # Painterly grass & gravel matching Quaternius's warm olive foliage palette
    grass_c = tint_painterly(plaster_c, (72, 102, 42), (126, 152, 68), contrast=1.35)
    add_set("grass", grass_c, None, None, [5.5, 5.5],
            normal_file=surfaces["plaster"]["normal"], rough_file=surfaces["plaster"]["roughness"])
    gravel_c = tint_painterly(plaster_c, (124, 106, 82), (176, 156, 126), contrast=1.4)
    add_set("gravel", gravel_c, None, None, [3.6, 3.6],
            normal_file=surfaces["plaster"]["normal"], rough_file=surfaces["plaster"]["roughness"])

    return surfaces


def copy_licenses(out: pathlib.Path) -> None:
    ldir = out / "licenses"
    ldir.mkdir(parents=True, exist_ok=True)
    for pack, label in [("props", "fantasy-props"), ("village", "medieval-village"),
                        ("nature", "stylized-nature"), ("outfits", "modular-outfits")]:
        src = SRC / pack / "License_Standard.txt"
        if "CC0 1.0 Universal" not in src.read_text("utf-8"):
            raise ValueError(f"Missing CC0 Standard license: {src}")
        shutil.copyfile(src, ldir / f"quaternius-{label}-cc0.txt")


def archive_pack(out: pathlib.Path) -> tuple[str, int]:
    staged = out.parent / ZIP_OUT.name
    with zipfile.ZipFile(staged, "w") as zf:
        for path in sorted(out.rglob("*"), key=lambda p: p.as_posix()):
            if path.is_file():
                member = zipfile.ZipInfo(path.relative_to(out).as_posix())
                member.create_system = 3
                member.external_attr = 0o100644 << 16
                zf.writestr(member, path.read_bytes(), compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    data = staged.read_bytes()
    staged.replace(ZIP_OUT)
    return hashlib.sha256(data).hexdigest(), len(data)


def build_pack(out: pathlib.Path) -> None:
    copy_licenses(out)
    tokens = runpy.run_path(str(ROOT / "tools" / "build-quaternius-tokens.py"))
    manifest_tokens = tokens["build_tokens"](out)
    manifest_models, manifest_arch, textures_needed = build_models(out)
    build_shared_textures(out, textures_needed)
    surfaces = build_surface_textures(out)

    manifest = {
        "format": "sceneweave-pack-assets",
        "schemaVersion": 1,
        "packId": PACK_ID,
        "version": VERSION,
        "license": "CC0-1.0",
        "attribution": "Quaternius — Fantasy Props MegaKit, Medieval Village MegaKit, Stylized Nature MegaKit & Modular Character Outfits - Fantasy (CC0 1.0 Universal, https://quaternius.com)",
        "models": manifest_models,
        "architecture": manifest_arch,
        "tokens": manifest_tokens,
        "textures": surfaces,
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", "utf-8", newline="\n")

    sha, size = archive_pack(out)
    total_glb = sum(p.stat().st_size for p in (out / "models").glob("*.glb"))
    total_tex = sum(p.stat().st_size for p in (out / "textures").rglob("*.webp"))
    glb_count = len(list((out / "models").glob("*.glb")))
    tex_count = len(list((out / "textures").rglob("*.webp")))
    print(f"Built {glb_count} GLBs across {len(manifest_models)} categories ({total_glb/1024/1024:.2f} MB)")
    print(f"Built {tex_count} WebP textures incl. {len(surfaces)} surface sets ({total_tex/1024/1024:.2f} MB)")
    print(f"Archive: {ZIP_OUT} ({size/1024/1024:.2f} MB, {size} bytes)")
    print(f"SHA-256: {sha}")


if __name__ == "__main__":
    ZIP_OUT.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=ZIP_OUT.parent) as stage:
        build_pack(pathlib.Path(stage) / PACK_ID)
