#!/usr/bin/env python3
"""
Builds self-contained CC0 1.0 tabletop miniature GLBs from Quaternius's
'Modular Character Outfits - Fantasy' Standard pack (strictly CC0 1.0 only).

Called by build-quaternius-fantasy.py with a private staging directory.
Each GLB embeds its three textures and has a matching transparent top-down PNG.
"""
from __future__ import annotations

import io
import json
import math
import pathlib
import struct
import numpy as np
from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUTFITS_SRC = ROOT / "work" / "quaternius" / "src" / "outfits"

COMP_DTYPE = {
    5120: np.int8,
    5121: np.uint8,
    5122: np.int16,
    5123: np.uint16,
    5125: np.uint32,
    5126: np.float32,
}
TYPE_COUNT = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT2": 4, "MAT3": 9, "MAT4": 16}

# (id_suffix, stem, outfit_group, color_file, zh_name, is_hooded)
TOKEN_SPECS: list[tuple[str, str, str, str, str, bool]] = [
    ("ranger-f-olive", "Female_Ranger", "Ranger", "T_Ranger_BaseColor.png", "游侠 · 女（苔绿）", True),
    ("ranger-f-shadow", "Female_Ranger", "Ranger", "T_Ranger_2_BaseColor.png", "游侠 · 女（暗影）", True),
    ("ranger-f-leather", "Female_Ranger", "Ranger", "T_Ranger_3_BaseColor.png", "游侠 · 女（褐皮）", True),
    ("ranger-m-olive", "Male_Ranger", "Ranger", "T_Ranger_BaseColor.png", "游侠 · 男（苔绿）", True),
    ("ranger-m-shadow", "Male_Ranger", "Ranger", "T_Ranger_2_BaseColor.png", "游侠 · 男（暗影）", True),
    ("ranger-m-leather", "Male_Ranger", "Ranger", "T_Ranger_3_BaseColor.png", "游侠 · 男（褐皮）", True),
    ("peasant-f-ochre", "Female_Peasant", "Peasant", "T_Peasant_BaseColor.png", "居民 · 女（暖褐）", False),
    ("peasant-f-bark", "Female_Peasant", "Peasant", "T_Peasant_2_BaseColor.png", "居民 · 女（深棕）", False),
    ("peasant-f-russet", "Female_Peasant", "Peasant", "T_Peasant_3_BaseColor.png", "居民 · 女（绛褐）", False),
    ("peasant-m-ochre", "Male_Peasant", "Peasant", "T_Peasant_BaseColor.png", "居民 · 男（暖褐）", False),
    ("peasant-m-bark", "Male_Peasant", "Peasant", "T_Peasant_2_BaseColor.png", "居民 · 男（深棕）", False),
    ("peasant-m-russet", "Male_Peasant", "Peasant", "T_Peasant_3_BaseColor.png", "居民 · 男（绛褐）", False),
]


def read_accessor(gltf: dict, bin_bytes: bytes, idx: int) -> np.ndarray:
    acc = gltf["accessors"][idx]
    bv = gltf["bufferViews"][acc["bufferView"]]
    count = acc["count"]
    ncomp = TYPE_COUNT[acc["type"]]
    dtype = np.dtype(COMP_DTYPE[acc["componentType"]])
    offset = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
    stride = bv.get("byteStride")
    elem_bytes = dtype.itemsize * ncomp
    if stride and stride != elem_bytes:
        raw = np.frombuffer(bin_bytes, dtype=np.uint8, count=stride * count, offset=offset).reshape(count, stride)
        arr = np.frombuffer(raw[:, :elem_bytes].tobytes(), dtype=dtype).reshape(count, ncomp)
    else:
        arr = np.frombuffer(bin_bytes, dtype=dtype, count=count * ncomp, offset=offset).reshape(count, ncomp)
    if acc["type"] == "MAT4":
        # glTF stores MAT4 column-major; reshape to (count, 4, 4) row-major matrices
        arr = arr.reshape(count, 4, 4).transpose(0, 2, 1)
    return arr.copy()


def quat_to_mat3(q: list[float]) -> np.ndarray:
    x, y, z, w = q
    return np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ], dtype=np.float64)


def axis_angle_mat4(axis: np.ndarray, deg: float) -> np.ndarray:
    axis = np.asarray(axis, dtype=np.float64)
    axis = axis / np.linalg.norm(axis)
    a = math.radians(deg)
    c, s = math.cos(a), math.sin(a)
    x, y, z = axis
    R = np.array([
        [c + x * x * (1 - c), x * y * (1 - c) - z * s, x * z * (1 - c) + y * s],
        [y * x * (1 - c) + z * s, c + y * y * (1 - c), y * z * (1 - c) - x * s],
        [z * x * (1 - c) - y * s, z * y * (1 - c) + x * s, c + z * z * (1 - c)],
    ], dtype=np.float64)
    M = np.eye(4, dtype=np.float64)
    M[:3, :3] = R
    return M


def local_matrix(node: dict) -> np.ndarray:
    if "matrix" in node:
        return np.array(node["matrix"], dtype=np.float64).reshape(4, 4).T
    M = np.eye(4, dtype=np.float64)
    t = node.get("translation", [0.0, 0.0, 0.0])
    r = node.get("rotation", [0.0, 0.0, 0.0, 1.0])
    s = node.get("scale", [1.0, 1.0, 1.0])
    M[:3, :3] = quat_to_mat3(r) @ np.diag(s)
    M[:3, 3] = t
    return M


def compute_posed_world(gltf: dict) -> dict[int, np.ndarray]:
    nodes = gltf["nodes"]
    parent: dict[int, int] = {}
    for i, n in enumerate(nodes):
        for c in n.get("children", []):
            parent[c] = i

    # Rest world matrices
    rest_world: dict[int, np.ndarray] = {}

    def get_rest(i: int) -> np.ndarray:
        if i not in rest_world:
            lm = local_matrix(nodes[i])
            rest_world[i] = (get_rest(parent[i]) @ lm) if i in parent else lm
        return rest_world[i]

    for i in range(len(nodes)):
        get_rest(i)

    # Relaxed heroic A-pose overrides in world space around each joint's pivot.
    # Positive X is character's left (+Z is forward).
    world_deltas: dict[str, list[tuple[list[float], float]]] = {
        "upperarm_l": [([0, 0, 1], -58.0), ([0, 1, 0], -8.0)],
        "upperarm_r": [([0, 0, 1], 58.0), ([0, 1, 0], 8.0)],
        "lowerarm_l": [([0, 1, 0], -20.0), ([1, 0, 0], -10.0)],
        "lowerarm_r": [([0, 1, 0], 20.0), ([1, 0, 0], -10.0)],
        "clavicle_l": [([0, 0, 1], -6.0)],
        "clavicle_r": [([0, 0, 1], 6.0)],
    }

    posed: dict[int, np.ndarray] = {}

    def apply_pose(i: int) -> np.ndarray:
        if i in posed:
            return posed[i]
        if i in parent:
            p_rest = get_rest(parent[i])
            p_posed = apply_pose(parent[i])
            cur_rest = get_rest(i)
            # Propagate parent's world delta cleanly
            wm = p_posed @ np.linalg.inv(p_rest) @ cur_rest
        else:
            wm = get_rest(i).copy()
        name = nodes[i].get("name", "")
        if name in world_deltas:
            pivot = wm[:3, 3].copy()
            R = np.eye(4, dtype=np.float64)
            for axis, deg in world_deltas[name]:
                R = axis_angle_mat4(axis, deg) @ R
            T1 = np.eye(4, dtype=np.float64)
            T1[:3, 3] = -pivot
            T2 = np.eye(4, dtype=np.float64)
            T2[:3, 3] = pivot
            wm = T2 @ R @ T1 @ wm
        posed[i] = wm
        return wm

    for i in range(len(nodes)):
        apply_pose(i)
    return posed


def make_uv_sphere(center: tuple[float, float, float], radii: tuple[float, float, float],
                   segs: int = 16, rings: int = 12) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    cx, cy, cz = center
    rx, ry, rz = radii
    verts = []
    norms = []
    for r in range(rings + 1):
        phi = math.pi * r / rings
        sp, cp = math.sin(phi), math.cos(phi)
        for s in range(segs + 1):
            theta = 2.0 * math.pi * s / segs
            ct, st = math.cos(theta), math.sin(theta)
            nx, ny, nz = sp * ct, cp, sp * st
            verts.append((cx + rx * nx, cy + ry * ny, cz + rz * nz))
            nn = np.array([nx / rx, ny / ry, nz / rz], dtype=np.float32)
            ln = np.linalg.norm(nn)
            norms.append(tuple((nn / ln).tolist()) if ln > 0 else (0.0, 1.0, 0.0))
    idx = []
    row = segs + 1
    for r in range(rings):
        for s in range(segs):
            a = r * row + s
            b = a + row
            if r > 0:
                idx.extend([a, a + 1, b])
            if r < rings - 1:
                idx.extend([b, a + 1, b + 1])
    return np.array(verts, dtype=np.float32), np.array(norms, dtype=np.float32), np.array(idx, dtype=np.uint32)


def make_beveled_plinth(radius: float = 0.34, height: float = 0.055, segs: int = 32) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Closed beveled circular tabletop miniature base with bottom strictly at y = 0."""
    profile = [
        (0.0, 0.0, 0.0, -1.0),
        (radius, 0.0, 0.0, -1.0),
        (radius, 0.0, 1.0, 0.0),
        (radius - 0.008, height * 0.62, 0.94, 0.34),
        (radius - 0.032, height, 0.55, 0.83),
        (radius - 0.032, height, 0.0, 1.0),
        (0.0, height, 0.0, 1.0),
    ]
    verts = []
    norms = []
    idx = []
    for i in range(len(profile) - 1):
        r0, y0, nr0, ny0 = profile[i]
        r1, y1, nr1, ny1 = profile[i + 1]
        if (r0, y0) == (r1, y1):
            continue
        base = len(verts)
        for s in range(segs + 1):
            a = 2.0 * math.pi * s / segs
            ca, sa = math.cos(a), math.sin(a)
            verts.append((r0 * ca, y0, r0 * sa))
            norms.append((nr0 * ca, ny0, nr0 * sa))
            verts.append((r1 * ca, y1, r1 * sa))
            norms.append((nr1 * ca, ny1, nr1 * sa))
        for s in range(segs):
            k = base + s * 2
            if r0:
                idx.extend([k, k + 1, k + 2])
            if r1:
                idx.extend([k + 2, k + 1, k + 3])
    # Fix winding if needed: keep outward normals pointing away from center
    v_arr = np.array(verts, dtype=np.float32)
    n_arr = np.array(norms, dtype=np.float32)
    n_arr /= np.linalg.norm(n_arr, axis=1, keepdims=True)
    i_arr = np.array(idx, dtype=np.uint32)
    tris = i_arr.reshape(-1, 3)
    p0, p1, p2 = v_arr[tris[:, 0]], v_arr[tris[:, 1]], v_arr[tris[:, 2]]
    fn = np.cross(p1 - p0, p2 - p0)
    vn = n_arr[tris[:, 0]] + n_arr[tris[:, 1]] + n_arr[tris[:, 2]]
    flip = (fn * vn).sum(axis=1) < 0
    tris[flip] = tris[flip][:, [0, 2, 1]]
    return v_arr, n_arr, tris.reshape(-1)


def make_cylinder(p0: np.ndarray, p1: np.ndarray, r0: float, r1: float, segs: int = 12) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    axis = p1 - p0
    h = float(np.linalg.norm(axis))
    if h < 1e-5:
        return make_uv_sphere(tuple(p0.tolist()), (r0, r0, r0), 8, 6)
    up = axis / h
    ref = np.array([1.0, 0.0, 0.0]) if abs(up[0]) < 0.9 else np.array([0.0, 0.0, 1.0])
    u = np.cross(up, ref)
    u /= np.linalg.norm(u)
    v = np.cross(up, u)
    verts, norms, idx = [], [], []
    for s in range(segs + 1):
        a = 2.0 * math.pi * s / segs
        ca, sa = math.cos(a), math.sin(a)
        dir_r = ca * u + sa * v
        verts.append(tuple((p0 + r0 * dir_r).tolist()))
        norms.append(tuple(dir_r.tolist()))
        verts.append(tuple((p1 + r1 * dir_r).tolist()))
        norms.append(tuple(dir_r.tolist()))
    for s in range(segs):
        k = s * 2
        idx.extend([k, k + 2, k + 1, k + 1, k + 2, k + 3])
    return np.array(verts, dtype=np.float32), np.array(norms, dtype=np.float32), np.array(idx, dtype=np.uint32)


def concat_geometry(parts: list[tuple[np.ndarray, np.ndarray, np.ndarray]]) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    vs, ns, ids = [], [], []
    offset = 0
    for v, n, i in parts:
        vs.append(v)
        ns.append(n)
        ids.append(i + offset)
        offset += len(v)
    return np.concatenate(vs, axis=0), np.concatenate(ns, axis=0), np.concatenate(ids, axis=0)


def encode_webp(path: pathlib.Path, max_side: int, quality: int) -> bytes:
    im = Image.open(path).convert("RGB")
    w, h = im.size
    if max(w, h) > max_side:
        scale = max_side / max(w, h)
        im = im.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, "WEBP", quality=quality, method=5)
    return buf.getvalue()


def pack_glb(gltf: dict, bin_data: bytes, out_path: pathlib.Path) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    while len(json_bytes) % 4:
        json_bytes += b" "
    bin_pad = (-len(bin_data)) % 4
    bin_chunk = bin_data + (b"\x00" * bin_pad)
    total = 12 + 8 + len(json_bytes) + 8 + len(bin_chunk)
    with out_path.open("wb") as f:
        f.write(struct.pack("<III", 0x46546C67, 2, total))
        f.write(struct.pack("<II", len(json_bytes), 0x4E4F534A))
        f.write(json_bytes)
        f.write(struct.pack("<II", len(bin_chunk), 0x004E4942))
        f.write(bin_chunk)


def bake_top_down(path: pathlib.Path, low: np.ndarray, high: np.ndarray, meshes: list[tuple]) -> None:
    """Orthographic camera along -Y, matching the editor's X-right, Z-down projection."""
    extent = (high - low)[[0, 2]]
    width, height = np.rint(extent / extent.max() * 256).astype(int)
    # Supersample twice along each axis. An independent width/depth preserves round bases.
    w, h = width * 2, height * 2
    depth = np.full(w * h, -np.inf)
    pixels = np.zeros((w * h, 4), dtype=np.uint8)
    light = np.array([-0.45, 0.8, -0.39])

    for pos, normal, indices, color, uv in meshes:
        screen = (pos[:, [0, 2]] - low[[0, 2]]) / extent * [w, h] - 0.5
        if uv is not None:
            texture = np.asarray(color.convert("RGB"), dtype=float) / 255
        faces = indices.reshape(-1, 3)
        # Vectorize the covered pixel tests in bounded batches, then shade only the front surface.
        for start in range(0, len(faces), 128):
            tris = faces[start:start + 128]
            points = screen[tris]
            x0, y0 = np.ceil(points.min(axis=1)).astype(int).T
            x1, y1 = np.floor(points.max(axis=1)).astype(int).T
            a, b, c = points.transpose(1, 0, 2)
            bx, by = (b - a).T
            cx, cy = (c - a).T
            det = bx * cy - by * cx
            span = x1 - x0 + 1
            counts = np.where(abs(det) > 1e-10, span * (y1 - y0 + 1), 0)
            ids = np.repeat(np.arange(len(tris)), counts)
            local = np.arange(len(ids)) - (np.cumsum(counts) - counts)[ids]
            x = x0[ids] + local % span[ids]
            y = y0[ids] + local // span[ids]
            dx, dy = x - a[ids, 0], y - a[ids, 1]
            u = (dx * cy[ids] - dy * cx[ids]) / det[ids]
            v = (dy * bx[ids] - dx * by[ids]) / det[ids]
            inside = (u >= 0) & (v >= 0) & (u + v <= 1)
            if not inside.any():
                continue
            pixel = (y[inside] * w + x[inside])
            tri = tris[ids[inside]]
            u, v = u[inside], v[inside]
            weights = np.column_stack([1 - u - v, u, v])
            z = (pos[tri, 1] * weights).sum(axis=1)
            np.maximum.at(depth, pixel, z)
            visible = depth[pixel] == z
            pixel, tri, weights = pixel[visible], tri[visible], weights[visible]
            normals = np.einsum("ij,ijk->ik", weights, normal[tri])
            intensity = 0.40 + 1.05 * np.maximum(0, (normals * light).sum(axis=1))
            if uv is None:
                albedo = color[:3]
            else:
                coords = np.einsum("ij,ijk->ik", weights, uv[tri]) % 1
                tx, ty = (coords * color.size).astype(int).T
                albedo = texture[ty, tx] ** 2.2
            lit = (albedo * intensity[:, None]) ** (1 / 2.2)
            pixels[pixel, :3] = np.rint(lit.clip(0, 1) * 255)
            pixels[pixel, 3] = 255

    path.parent.mkdir(parents=True, exist_ok=True)
    image = Image.fromarray(pixels.reshape(h, w, 4))
    image.resize((width, height), Image.Resampling.LANCZOS).save(path, "PNG")


def build_single_token(out: pathlib.Path, spec: tuple[str, str, str, str, str, bool], tex_cache: dict[tuple[str, int, int], bytes]) -> dict:
    tok_id, stem, group, color_file, zh_name, is_hooded = spec
    gltf_path = OUTFITS_SRC / "gltf" / f"{stem}.gltf"
    gltf = json.loads(gltf_path.read_text("utf-8"))
    bin_bytes = (OUTFITS_SRC / "gltf" / gltf["buffers"][0]["uri"]).read_bytes()

    skin = gltf["skins"][0]
    joints = skin["joints"]
    ibm = read_accessor(gltf, bin_bytes, skin["inverseBindMatrices"]).astype(np.float64)
    posed_world = compute_posed_world(gltf)
    skin_mats = np.stack([posed_world[j] @ ibm[k] for k, j in enumerate(joints)], axis=0)

    # Named joint world positions for placing head/neck/hands cleanly
    nodes = gltf["nodes"]
    jpos = {nodes[i].get("name", ""): posed_world[i][:3, 3].copy() for i in range(len(nodes))}

    # Collect & skin all outfit primitives into one merged static mesh
    all_pos, all_norm, all_uv, all_idx = [], [], [], []
    v_offset = 0
    for mesh in gltf["meshes"]:
        for prim in mesh["primitives"]:
            attrs = prim["attributes"]
            pos = read_accessor(gltf, bin_bytes, attrs["POSITION"]).astype(np.float64)
            nrm = read_accessor(gltf, bin_bytes, attrs["NORMAL"]).astype(np.float64)
            uv = read_accessor(gltf, bin_bytes, attrs["TEXCOORD_0"]).astype(np.float32)
            jidx = read_accessor(gltf, bin_bytes, attrs["JOINTS_0"]).astype(np.int64)
            wgt = read_accessor(gltf, bin_bytes, attrs["WEIGHTS_0"]).astype(np.float64)
            idx = read_accessor(gltf, bin_bytes, prim["indices"]).reshape(-1).astype(np.uint32)

            # Normalize weights defensively
            wsum = wgt.sum(axis=1, keepdims=True)
            wsum = np.where(wsum > 1e-8, wsum, 1.0)
            wgt = wgt / wsum

            # Linear Blend Skinning
            p_h = np.concatenate([pos, np.ones((len(pos), 1), dtype=np.float64)], axis=1)
            new_pos = np.zeros_like(pos)
            new_nrm = np.zeros_like(nrm)
            for c in range(4):
                wc = wgt[:, c:c + 1]
                mats = skin_mats[jidx[:, c]]  # (V, 4, 4)
                new_pos += wc * np.einsum("vij,vj->vi", mats[:, :3, :], p_h)
                new_nrm += wc * np.einsum("vij,vj->vi", mats[:, :3, :3], nrm)
            nlen = np.linalg.norm(new_nrm, axis=1, keepdims=True)
            nlen = np.where(nlen > 1e-8, nlen, 1.0)
            new_nrm = (new_nrm / nlen).astype(np.float32)

            all_pos.append(new_pos.astype(np.float32))
            all_norm.append(new_nrm)
            all_uv.append(uv)
            all_idx.append(idx + v_offset)
            v_offset += len(pos)

    outfit_pos = np.concatenate(all_pos, axis=0)
    outfit_nrm = np.concatenate(all_norm, axis=0)
    outfit_uv = np.concatenate(all_uv, axis=0)
    outfit_idx = np.concatenate(all_idx, axis=0)

    # Lift outfit so boots rest squarely on top of the circular miniature plinth (top at y = 0.055)
    plinth_h = 0.055
    min_y = float(outfit_pos[:, 1].min())
    lift = (plinth_h - 0.005) - min_y
    outfit_pos[:, 1] += lift
    for k in jpos:
        jpos[k][1] += lift

    # Sculpted head, neck, forearms & hands filler so no outfit ever looks like floating hollow clothing
    head_p = jpos.get("Head", np.array([0.0, 1.56, -0.04]))
    neck_p = jpos.get("neck_01", np.array([0.0, 1.48, -0.05]))
    if is_hooded:
        # Deep shadowed silhouette inside the ranger hood + neck fill
        filler_parts = [
            make_uv_sphere((float(head_p[0]), float(head_p[1] + 0.085), float(head_p[2] + 0.015)), (0.095, 0.118, 0.105), 16, 12),
            make_cylinder(neck_p - np.array([0, 0.05, 0]), head_p + np.array([0, 0.02, 0.005]), 0.062, 0.056, 12),
        ]
        # Dark gloved wrist/hand connectors
        for side in ("l", "r"):
            la = jpos.get(f"lowerarm_{side}")
            hp = jpos.get(f"hand_{side}")
            if la is not None and hp is not None:
                filler_parts.append(make_cylinder(la, hp, 0.036, 0.030, 10))
            if hp is not None:
                filler_parts.append(make_uv_sphere((float(hp[0]), float(hp[1] - 0.01), float(hp[2] + 0.005)), (0.042, 0.048, 0.038), 10, 8))
        body_color = [0.055, 0.045, 0.040, 1.0]
        body_rough = 0.94
    else:
        # Warm carved-wood mannequin head, neck, forearms & hands for peasant townsfolk (linear RGB!)
        filler_parts = [
            make_uv_sphere((float(head_p[0]), float(head_p[1] + 0.105), float(head_p[2] + 0.018)), (0.096, 0.122, 0.106), 18, 12),
            make_cylinder(neck_p - np.array([0, 0.06, 0]), head_p + np.array([0, 0.04, 0.006]), 0.060, 0.052, 12),
        ]
        for side in ("l", "r"):
            la = jpos.get(f"lowerarm_{side}")
            hp = jpos.get(f"hand_{side}")
            if la is not None and hp is not None:
                # Start slightly inside the rolled sleeve cuff and taper smoothly to the wrist
                arm_dir = hp - la
                start = la - arm_dir * 0.25
                filler_parts.append(make_cylinder(start, hp, 0.046, 0.034, 12))
                # Round elbow cap inside sleeve
                filler_parts.append(make_uv_sphere((float(la[0]), float(la[1]), float(la[2])), (0.044, 0.044, 0.044), 10, 8))
            if hp is not None:
                if stem == "Male_Peasant":
                    # This tunic is the only outfit without modeled gloves. Follow the hand bones.
                    knuckle = jpos[f"middle_01_{side}"]
                    filler_parts.append(make_cylinder(hp, knuckle, 0.034, 0.040))
                    filler_parts.append(make_uv_sphere(tuple(knuckle), (0.034, 0.032, 0.045), 12, 8))
                    for finger in ("thumb", "index", "middle", "ring", "pinky"):
                        start = jpos[f"{finger}_01_{side}"]
                        end = jpos[f"{finger}_04_leaf_{side}"]
                        if finger == "thumb":
                            filler_parts.append(make_cylinder(hp, start, 0.023, 0.016, 8))
                        filler_parts.append(make_cylinder(start, end, 0.016, 0.010, 8))
                        filler_parts.append(make_uv_sphere(tuple(end), (0.010, 0.010, 0.010), 8, 4))
                else:
                    filler_parts.append(make_uv_sphere(tuple(hp), (0.032, 0.036, 0.032), 10, 8))
        body_color = [0.36, 0.23, 0.14, 1.0]
        body_rough = 0.78

    # Reuse the dark bronze finish for the hair and the inset eyes of the carved townsfolk.
    dark_parts = [make_beveled_plinth(radius=0.34, height=plinth_h, segs=32)]
    if not is_hooded:
        def detail(x, y, z, radii):
            return make_uv_sphere(tuple(head_p + np.array([x, y, z])), radii, 14, 10)
        dark_parts.extend([
            detail(0, 0.18, -0.003, (0.104, 0.066, 0.116)),
            detail(0, 0.12, -0.045, (0.101, 0.098, 0.066)),
            detail(-0.033, 0.114, 0.115, (0.012, 0.008, 0.008)),
            detail(0.033, 0.114, 0.115, (0.012, 0.008, 0.008)),
        ])
        if stem == "Female_Peasant":
            dark_parts.append(detail(0, 0.182, -0.125, (0.065, 0.063, 0.060)))
        filler_parts.extend([
            detail(0, 0.087, 0.12, (0.016, 0.022, 0.018)),
            detail(-0.091, 0.099, 0.023, (0.015, 0.028, 0.018)),
            detail(0.091, 0.099, 0.023, (0.015, 0.028, 0.018)),
        ])
    filler_pos, filler_nrm, filler_idx = concat_geometry(filler_parts)
    plinth_pos, plinth_nrm, plinth_idx = concat_geometry(dark_parts)

    # Embed 512px WebP textures directly inside the GLB BIN chunk (100% self-contained!)
    tex_dir = OUTFITS_SRC / "Textures" / group
    prefix = "T_Ranger" if group == "Ranger" else "T_Peasant"

    def get_tex(fname: str, max_side: int, q: int) -> bytes:
        key = (str(tex_dir / fname), max_side, q)
        if key not in tex_cache:
            tex_cache[key] = encode_webp(tex_dir / fname, max_side, q)
        return tex_cache[key]

    base_bytes = get_tex(color_file, 512, 82)
    norm_bytes = get_tex(f"{prefix}_Normal.png", 512, 84)
    orm_bytes = get_tex(f"{prefix}_ORM.png", 512, 80)

    # Pack BIN buffer cleanly with 4-byte alignment
    bin_buf = bytearray()
    buffer_views: list[dict] = []
    accessors: list[dict] = []

    def push_bytes(data: bytes, target: int | None = None) -> int:
        while len(bin_buf) % 4:
            bin_buf.append(0)
        offset = len(bin_buf)
        bin_buf.extend(data)
        bv = {"buffer": 0, "byteOffset": offset, "byteLength": len(data)}
        if target is not None:
            bv["target"] = target
        idx = len(buffer_views)
        buffer_views.append(bv)
        return idx

    def push_arr(arr: np.ndarray, comp_type: int, acc_type: str, target: int, with_minmax: bool = False) -> int:
        bv_idx = push_bytes(arr.tobytes(), target)
        acc: dict = {
            "bufferView": bv_idx,
            "componentType": comp_type,
            "count": int(arr.shape[0]),
            "type": acc_type,
        }
        if with_minmax:
            acc["min"] = [float(x) for x in arr.min(axis=0)]
            acc["max"] = [float(x) for x in arr.max(axis=0)]
        a_idx = len(accessors)
        accessors.append(acc)
        return a_idx

    # Outfit geometry accessors
    o_pos_acc = push_arr(outfit_pos.astype(np.float32), 5126, "VEC3", 34962, with_minmax=True)
    o_nrm_acc = push_arr(outfit_nrm.astype(np.float32), 5126, "VEC3", 34962)
    o_uv_acc = push_arr(outfit_uv.astype(np.float32), 5126, "VEC2", 34962)
    o_idx_acc = push_arr(outfit_idx.astype(np.uint32), 5125, "SCALAR", 34963)

    # Filler geometry accessors
    f_pos_acc = push_arr(filler_pos.astype(np.float32), 5126, "VEC3", 34962, with_minmax=True)
    f_nrm_acc = push_arr(filler_nrm.astype(np.float32), 5126, "VEC3", 34962)
    f_idx_acc = push_arr(filler_idx.astype(np.uint32), 5125, "SCALAR", 34963)

    # Plinth geometry accessors
    b_pos_acc = push_arr(plinth_pos.astype(np.float32), 5126, "VEC3", 34962, with_minmax=True)
    b_nrm_acc = push_arr(plinth_nrm.astype(np.float32), 5126, "VEC3", 34962)
    b_idx_acc = push_arr(plinth_idx.astype(np.uint32), 5125, "SCALAR", 34963)

    # Embedded image bufferViews
    bv_base = push_bytes(base_bytes)
    bv_norm = push_bytes(norm_bytes)
    bv_orm = push_bytes(orm_bytes)

    out_gltf = {
        "asset": {
            "version": "2.0",
            "generator": "sceneweave-build-quaternius-tokens",
            "copyright": "Quaternius (CC0 1.0 Universal)",
        },
        "scene": 0,
        "scenes": [{"name": tok_id, "nodes": [0]}],
        "nodes": [{"name": tok_id, "mesh": 0}],
        "meshes": [
            {
                "name": f"{tok_id}-mesh",
                "primitives": [
                    {
                        "attributes": {"POSITION": o_pos_acc, "NORMAL": o_nrm_acc, "TEXCOORD_0": o_uv_acc},
                        "indices": o_idx_acc,
                        "material": 0,
                    },
                    {
                        "attributes": {"POSITION": f_pos_acc, "NORMAL": f_nrm_acc},
                        "indices": f_idx_acc,
                        "material": 1,
                    },
                    {
                        "attributes": {"POSITION": b_pos_acc, "NORMAL": b_nrm_acc},
                        "indices": b_idx_acc,
                        "material": 2,
                    },
                ],
            }
        ],
        "materials": [
            {
                "name": f"MI_{group}",
                "pbrMetallicRoughness": {
                    "baseColorTexture": {"index": 0},
                    "metallicRoughnessTexture": {"index": 2},
                    "metallicFactor": 1.0,
                    "roughnessFactor": 1.0,
                },
                "normalTexture": {"index": 1, "scale": 0.85},
                "occlusionTexture": {"index": 2, "strength": 0.65},
                "doubleSided": True,
            },
            {
                "name": "MI_Mannequin",
                "pbrMetallicRoughness": {
                    "baseColorFactor": body_color,
                    "metallicFactor": 0.0,
                    "roughnessFactor": body_rough,
                },
            },
            {
                "name": "MI_DarkBronze",
                "pbrMetallicRoughness": {
                    "baseColorFactor": [0.09, 0.078, 0.068, 1.0],
                    "metallicFactor": 0.18,
                    "roughnessFactor": 0.72,
                },
            },
        ],
        "samplers": [{"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497}],
        "images": [
            {"bufferView": bv_base, "mimeType": "image/webp", "name": f"{group}_BaseColor"},
            {"bufferView": bv_norm, "mimeType": "image/webp", "name": f"{group}_Normal"},
            {"bufferView": bv_orm, "mimeType": "image/webp", "name": f"{group}_ORM"},
        ],
        "extensionsUsed": ["EXT_texture_webp"],
        "extensionsRequired": ["EXT_texture_webp"],
        "textures": [{"sampler": 0, "extensions": {"EXT_texture_webp": {"source": i}}} for i in range(3)],
        "buffers": [{"byteLength": len(bin_buf)}],
        "bufferViews": buffer_views,
        "accessors": accessors,
    }

    rel = f"models/token-{tok_id}.glb"
    out_path = out / rel
    pack_glb(out_gltf, bytes(bin_buf), out_path)

    all_v = np.concatenate([outfit_pos, filler_pos, plinth_pos], axis=0)
    mn = all_v.min(axis=0)
    mx = all_v.max(axis=0)
    sz_mm = {
        "width": max(1, round(float(mx[0] - mn[0]) * 1000)),
        "depth": max(1, round(float(mx[2] - mn[2]) * 1000)),
        "height": max(1, round(float(mx[1] - mn[1]) * 1000)),
    }
    thumbnail = f"thumbnails/token-{tok_id}.png"
    base_color = out_gltf["materials"][2]["pbrMetallicRoughness"]["baseColorFactor"]
    bake_top_down(out / thumbnail, mn, mx, [
        (plinth_pos, plinth_nrm, plinth_idx, base_color, None),
        (filler_pos, filler_nrm, filler_idx, body_color, None),
        (outfit_pos, outfit_nrm, outfit_idx, Image.open(io.BytesIO(base_bytes)), outfit_uv),
    ])
    print(f"  {rel:38s} {out_path.stat().st_size/1024:6.1f} KB | sizeMm={sz_mm}")
    return {
        "id": f"quaternius-token-{tok_id}",
        "name": zh_name,
        "group": "奇幻角色（CC0）",
        "file": rel,
        "thumbnail": thumbnail,
        "license": "CC0-1.0",
        "sizeMm": sz_mm,
        "baseFootprintMm": 680,
    }


def build_tokens(out: pathlib.Path) -> list[dict]:
    tex_cache: dict[tuple[str, int, int], bytes] = {}
    print(f"[tokens] Building {len(TOKEN_SPECS)} CC0 fantasy miniatures and top-down PNGs...")
    return [build_single_token(out, spec, tex_cache) for spec in TOKEN_SPECS]
