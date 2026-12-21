"""Build optical training examples from labelled, geographically partitioned fisheye captures."""
import json
import math

import cv2
import numpy as np
from PIL import Image

from .campus_capture import level_vectors, rays, unpack_truth, verify_dataset
from .street_range_geometry import lens_pixel

LABELS = (1, 2, 3, 9, 11, 12)
SIDE = 320
STRIDE = 4


def instance_targets(path, pose, rig):
    with Image.open(path) as source:
        depth, labels, identities = unpack_truth(source.convert("RGB"))
    size = depth.shape[0] // 2
    directions = rays(size)
    parts, boxes = {}, []
    for camera, mount in enumerate(rig["mounts"]):
        y, x = divmod(camera, 2)
        region = np.s_[y*size:(y+1)*size, x*size:(x+1)*size]
        ids, kinds, code = identities[region], labels[region], depth[region]
        visible = (ids > 0) & np.isin(kinds, LABELS) & (code > 0) & (code < 4094)
        for idx in np.unique(ids[visible]):
            py, px = np.nonzero(visible & (ids == idx))
            key = (int(idx), int(kinds[py[0], px[0]]))
            distance = np.expm1(code[py, px].astype(float) * math.log(129) / 4094)
            body = directions[camera, py, px] * distance[:, None] + mount["offset_frd_m"]
            parts.setdefault(key, []).append(body)
            if len(py) >= 6 and min(np.ptp(px)+1, np.ptp(py)+1) >= 2:
                box = np.array([px.min(), py.min(), px.max()+1, py.max()+1]) / size
                boxes.append((camera, key, box))
    rotation = level_vectors(np.eye(3), pose["pitch_deg"], pose["roll_deg"])
    surfaces = {}
    for key, observations in parts.items():
        points = np.concatenate(observations) @ rotation
        if len(points) < 12:
            continue
        lo, hi = np.percentile(points, [2, 98], axis=0)
        centre = (lo+hi) / 2
        transverse = np.array([-centre[1], centre[0]]) / max(.01, np.linalg.norm(centre[:2]))
        width = np.diff(np.percentile(points[:, :2] @ transverse, [2, 98]))[0]
        surfaces[key] = (centre @ rotation.T, hi[2]-lo[2], width)
    result = [[] for _ in range(4)]
    half = np.deg2rad(rig["hfov_deg"] / 2)
    for camera, key, box in boxes:
        if key not in surfaces:
            continue
        centre, height, width = surfaces[key]
        mount = rig["mounts"][camera]
        ray = centre - mount["offset_frd_m"]
        distance = np.linalg.norm(ray)
        if not .6 <= distance <= 32:
            continue
        mid = (box[:2] + box[2:]) / 2
        extent = box[2:] - box[:2]
        uv = lens_pixel(ray, mount, half)
        shift = (uv-mid) / extent
        # A tiny fragment at the lens rim can identify an object while leaving its shape unresolved.
        ranged = bool(max(abs(shift)) <= .85 and min(width, height) > .035 and np.linalg.norm(uv-.5) < .50)
        result[camera].append([LABELS.index(key[1]), *mid, *extent, *np.clip(shift, -.85, .85),
                               distance, max(.035,height), max(.035,width), int(ranged)])
    return result


def prepare(folder, split, rig, seed):
    records = json.loads((folder/"frames.json").read_bytes())
    checksum = verify_dataset(folder, records)
    definition = json.loads((folder/"campus_capture.json").read_bytes())
    if definition["calibration"] != rig:
        raise ValueError("Camera optics differ from the training rig")
    rows = [r for r in records if r["split"] == split and
            (split != "val" or int(r["block"].split("_")[1]) < 3)]
    if split not in ("train", "val") or not rows:
        raise ValueError("Choose a populated training or calibration split")
    rng = np.random.default_rng(seed)
    images, targets = [], []
    counts = np.zeros(len(LABELS), dtype=int)
    for row in rows:
        base = folder/"frames"/row["stem"]
        per_lens = instance_targets(base.with_suffix(".png"), row["pose"], rig)
        jpg = cv2.imdecode(np.frombuffer(base.with_suffix(".jpg").read_bytes(), np.uint8), cv2.IMREAD_COLOR)
        size = jpg.shape[0]//2
        for camera, objects in enumerate(per_lens):
            if split == "train" and not objects and rng.random() > .18:
                continue
            y, x = divmod(camera, 2)
            tile = jpg[y*size:(y+1)*size,x*size:(x+1)*size]
            images.append(cv2.cvtColor(cv2.resize(tile,(SIDE,SIDE),interpolation=cv2.INTER_AREA),cv2.COLOR_BGR2RGB))
            targets.append(np.asarray(objects,np.float32).reshape(-1,11))
            for obj in objects:
                counts[obj[0]] += 1
    return images, targets, dict(dataset=folder.name, sha256=checksum, split=split,
                                 exposures=len(rows), lenses=len(images), objects=counts.tolist(),
                                 blocks=sorted({r["block"] for r in rows}))

