"""The V-World photo-building tiles the drone simulator loaded (saved by the capture script, see README): every
feature's name, where it stands, its outline (convex hull), its lowest and highest point (heights as served, before
the map's lift) and, on request, its vertices.

    python -I vworld_tiles.py <folder of saved tiles> <out json>
"""
import json
import struct
import sys
from pathlib import Path

import numpy as np

A = 6378137.0
F = 1 / 298.257223563
E2 = F * (2 - F)


def geodetic(xyz):
    x, y, z = xyz[:, 0], xyz[:, 1], xyz[:, 2]
    lon = np.arctan2(y, x)
    p = np.hypot(x, y)
    lat = np.arctan2(z, p * (1 - E2))
    for _ in range(5):
        n = A / np.sqrt(1 - E2 * np.sin(lat) ** 2)
        h = p / np.cos(lat) - n
        lat = np.arctan2(z, p * (1 - E2 * n / (n + h)))
    n = A / np.sqrt(1 - E2 * np.sin(lat) ** 2)
    return np.degrees(lon), np.degrees(lat), p / np.cos(lat) - n


COMP = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
SIZE = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}


def accessor(g, binary, index):
    a = g["accessors"][index]
    v = g["bufferViews"][a["bufferView"]]
    dt = np.dtype(COMP[a["componentType"]])
    k = SIZE[a["type"]]
    start = v.get("byteOffset", 0) + a.get("byteOffset", 0)
    stride = v.get("byteStride") or dt.itemsize * k
    raw = np.frombuffer(binary, np.uint8, count=stride * (a["count"] - 1) + dt.itemsize * k, offset=start)
    arr = np.lib.stride_tricks.as_strided(raw, (a["count"], dt.itemsize * k), (stride, 1)).copy().view(dt).reshape(a["count"], k)
    q = a.get("extensions", {}).get("WEB3D_quantized_attributes")
    if a.get("normalized") and dt.kind in "iu":
        arr = arr.astype(float) / np.iinfo(dt).max
    if q:
        m = np.array(q["decodeMatrix"], float).reshape(k + 1, k + 1).T
        arr = arr.astype(float) @ m[:k, :k].T + m[:k, k]
    return arr.astype(float)


def node_matrix(g, mesh_index):
    parents = {c: i for i, n in enumerate(g.get("nodes", [])) for c in n.get("children", [])}
    def local(n):
        return np.array(n["matrix"], float).reshape(4, 4).T if "matrix" in n else np.eye(4)
    for i, n in enumerate(g["nodes"]):
        if n.get("mesh") == mesh_index:
            m = local(n)
            while i in parents:
                i = parents[i]
                m = local(g["nodes"][i]) @ m
            return m
    return np.eye(4)


def read(path, keep=None):
    d = path.read_bytes()
    if d[:4] != b"b3dm":
        return []
    _, _, _, ftj, ftb, btj, btb = struct.unpack("<4sIIIIII", d[:28])
    ft = json.loads(d[28:28 + ftj] or b"{}")
    bt = json.loads(d[28 + ftj + ftb:28 + ftj + ftb + btj] or b"{}")
    glb = d[28 + ftj + ftb + btj + btb:]
    jl = struct.unpack("<I", glb[12:16])[0]
    g = json.loads(glb[20:20 + jl])
    binary = glb[20 + jl + 8:]
    rtc = np.array(ft.get("RTC_CENTER") or g.get("extensions", {}).get("CESIUM_RTC", {}).get("center") or [0, 0, 0], float)
    rows = {}
    for mi, mesh in enumerate(g["meshes"]):
        m = node_matrix(g, mi)
        # Cesium turns a b3dm's glTF from y-up to z-up; the tile's own root matrix undoes it.
        full = np.array([[1, 0, 0, 0], [0, 0, -1, 0], [0, 1, 0, 0], [0, 0, 0, 1]], float) @ m
        for prim in mesh["primitives"]:
            pos = accessor(g, binary, prim["attributes"]["POSITION"])
            bid = prim["attributes"].get("_BATCHID")
            ids = accessor(g, binary, bid)[:, 0].astype(int) if bid is not None else np.zeros(len(pos), int)
            xyz = pos @ full[:3, :3].T + full[:3, 3] + rtc
            lon, lat, h = geodetic(xyz)
            for b in np.unique(ids):
                s = ids == b
                rows.setdefault(int(b), []).append(np.column_stack([lon[s], lat[s], h[s]]))
    out = []
    names = bt.get("MODEL_NAME") or []
    tds = bt.get("TD_ID") or []
    for b, parts in rows.items():
        p = np.vstack(parts)
        lowest = p[p[:, 2] <= p[:, 2].min() + .05]
        try:
            from scipy.spatial import ConvexHull
            flat = np.unique(np.round(p[:, :2], 7), axis=0)
            hull = flat[ConvexHull(flat).vertices].round(7).tolist() if len(flat) >= 3 else flat.tolist()
        except Exception:
            hull = []
        out.append({"tile": path.name, "batch": b, "name": names[b] if b < len(names) else None,
                    "td": tds[b] if b < len(tds) else None, "vertices": len(p),
                    "lon": float(p[:, 0].mean()), "lat": float(p[:, 1].mean()),
                    "west": float(p[:, 0].min()), "east": float(p[:, 0].max()),
                    "south": float(p[:, 1].min()), "north": float(p[:, 1].max()),
                    "base": float(p[:, 2].min()), "top": float(p[:, 2].max()),
                    "base_lon": float(lowest[:, 0].mean()), "base_lat": float(lowest[:, 1].mean()), "hull": hull,
                    **({"points": p.tolist()} if keep and (names[b] if b < len(names) else None) in keep else {})})
    return out


def main(folder, out, keep=None):
    rows = []
    for f in sorted(Path(folder).iterdir()):
        try:
            got = read(f, keep)
            for r in got:
                r["lod"] = 0 if "texture_far" in f.name else 1 if "texture_overview" in f.name else 2
            rows += got
        except Exception as error:
            print("skip", f.name, error)
    if out:
        Path(out).write_text(json.dumps(rows), encoding="utf-8")
    print("features", len(rows))
    return rows


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
