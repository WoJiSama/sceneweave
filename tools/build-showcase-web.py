"""Build the lightweight, editable home examples from the original PNG archives."""
import io
import json
from pathlib import Path
import zipfile

from PIL import Image


HOME = Path(__file__).resolve().parents[1] / "public/assets/home-scenes"


def encode_texture(data):
    with Image.open(io.BytesIO(data)) as image:
        rgba = image.convert("RGBA")
    out = io.BytesIO()
    # Preserve sharp, flat artwork losslessly. Keep original PNGs if smaller.
    rgba.save(out, "WEBP", lossless=len(data) < 20_000, quality=92, method=6)
    with Image.open(out) as decoded:
        if decoded.size != rgba.size or decoded.convert("RGBA").getchannel("A").tobytes() != rgba.getchannel("A").tobytes():
            raise ValueError("Texture dimensions or transparency changed")
    return out.getvalue()


def build(key):
    original = HOME / "projects" / f"{key}.sceneweave2.zip"
    target = HOME / "web/projects" / original.name
    with zipfile.ZipFile(original) as source:
        world = json.loads(source.read("world.json"))
        files = {name: source.read(name) for name in source.namelist() if name != "world.json"}
    for asset in world["assets"].values():
        path = asset.get("archiveEntry")
        if not path or asset["mimeType"] != "image/png":
            continue
        encoded = encode_texture(files[path])
        if len(encoded) < len(files[path]):
            filename = path.removesuffix(".png") + ".webp"
            files[filename] = encoded
            del files[path]
            asset.update(archiveEntry=filename, mimeType="image/webp")
    files["world.json"] = json.dumps(world, ensure_ascii=False, separators=(",", ":")).encode()
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as archive:
        for name, data in files.items():
            entry = zipfile.ZipInfo(name)
            entry.create_system = 3
            if name == "world.json":
                entry.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(entry, data)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(out.getvalue())
    print(f"{key}: {original.stat().st_size:,} -> {target.stat().st_size:,} bytes")


if __name__ == "__main__":
    for scene in ("fantasy", "wilderness", "ruins"):
        build(scene)
