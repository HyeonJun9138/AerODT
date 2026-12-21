"""Calibrated HITNet stereo for static surfaces. Coordinates are east, up and south in metres."""

import hashlib
import threading

import numpy as np


MODEL_NAME = "hitnet_eth3d_240x320.onnx"
MODEL_SHA256 = "3b89b2d06b3d391f8e3add3ff18bb2f70a6168fed5d01331571a1870c187a71c"
MODEL_ID = "hitnet-eth3d-240x320"
MODEL_ARCHIVE = "https://s3.ap-northeast-2.wasabisys.com/pinto-model-zoo/142_HITNET/resources.tar.gz"
MODEL_MEMBER = "eth3d/saved_model_240x320/model_float32.onnx"
SIDE, MASK = 320, 64
PAIR_BYTES = 2 * ((2 * SIDE) ** 2 + (2 * MASK) ** 2)
HEIGHT, WIDTH, FOCAL = 240, 320, 145.0
Y, X = np.indices((HEIGHT, WIDTH), dtype=np.float32)
U, V = (X - (WIDTH - 1) / 2) / FOCAL, (Y - (HEIGHT - 1) / 2) / FOCAL
UP = np.array([0.0, 1.0, 0.0], dtype=np.float32)
STATIC = np.ones(256, dtype=bool)
STATIC[[1, 2, 3, 4, 8, 9, 11, 12, 13, 14]] = False


def unit(a):
    return a / max(float(np.linalg.norm(a)), 1e-8)


def calibrated_views(meta):
    pose = np.asarray(meta["poses"], dtype=np.float64)
    rig = meta["rig"]
    mounts = rig["mounts"]
    half = float(rig["hfov_deg"]) * np.pi / 360
    if (
        pose.shape != (2, 7)
        or not np.isfinite(pose).all()
        or np.abs(pose[:, :3]).max() > 100000
        or not 0 <= pose[1, 6] - pose[0, 6] <= 3
        or len(mounts) != 4
        or not 1.2 < half < 2.0
    ):
        raise ValueError("Invalid stereo pose or rig")
    axes = np.array([m["direction_frd"] for m in mounts], dtype=np.float32)
    top = np.array([m["image_up_frd"] for m in mounts], dtype=np.float32)
    offsets = np.array([m["offset_frd_m"] for m in mounts], dtype=np.float32)
    if (
        any(a.shape != (4, 3) or not np.isfinite(a).all() for a in (axes, top, offsets))
        or np.abs(offsets).max() > 2
        or not np.allclose(np.linalg.norm(axes, axis=1), 1, atol=0.002)
        or not np.allclose(np.linalg.norm(top, axis=1), 1, atol=0.002)
        or np.max(np.abs((top * axes).sum(1))) > 0.002
    ):
        raise ValueError("Invalid lens calibration")
    views = []
    for e, h, n, heading, pitch, roll, _ in pose:
        yaw, p, r = np.radians([heading, pitch, roll])
        c, s = np.cos(yaw), np.sin(yaw)
        forward = np.array([s * np.cos(p), np.sin(p), -c * np.cos(p)])
        right = np.array([c, 0.0, s])
        down = np.cross(forward, right)
        transform = np.stack(
            [forward, right * np.cos(r) + down * np.sin(r), down * np.cos(r) - right * np.sin(r)]
        ).astype(np.float32)
        centers = np.array([e, h, -n], dtype=np.float32) + offsets @ transform
        views.append((centers, axes @ transform, top @ transform, np.cross(axes, top) @ transform))
    return views, half, pose


def rectified(atlas, mask, mount, basis, half):
    axis, top, right = mount

    def project(v):
        xyz = basis @ v
        return xyz[0] * U + xyz[1] * V + xyz[2]

    x, y, z = project(right), project(top), project(axis)
    radius = np.hypot(x, y)
    angle = np.arctan2(radius, z)
    k = (SIDE * 0.5 / half) * angle / np.maximum(radius, 1e-7)
    sx, sy = (SIDE - 1) * 0.5 + k * x, (SIDE - 1) * 0.5 - k * y
    valid = (angle < half * 0.96) & (sx >= 0) & (sx < SIDE - 1) & (sy >= 0) & (sy < SIDE - 1)
    ix, iy = np.clip(sx.astype(np.int32), 0, SIDE - 2), np.clip(sy.astype(np.int32), 0, SIDE - 2)
    dx, dy = sx - ix, sy - iy
    gray = (1 - dy) * ((1 - dx) * atlas[iy, ix] + dx * atlas[iy, ix + 1]) + dy * (
        (1 - dx) * atlas[iy + 1, ix] + dx * atlas[iy + 1, ix + 1]
    )
    gray = np.where(valid, gray, 0).astype(np.uint8)
    label = mask[
        np.clip(((sy + 0.5) * MASK / SIDE).astype(int), 0, MASK - 1),
        np.clip(((sx + 0.5) * MASK / SIDE).astype(int), 0, MASK - 1),
    ]
    return gray, valid & STATIC[label], label


def third_view_agrees(points, tangent, cross, left, gy, gx, witness, half):
    """Reproject the recovered patch, including its orientation, into an independent exposure."""
    cameras, image, mask = witness
    centers, axes, tops, rights = cameras
    viewing = points[..., None, :] - centers
    alignment = np.einsum("...ik,ik->...i", viewing, axes) / np.maximum(
        np.linalg.norm(viewing, axis=-1), 0.001
    )
    cam = np.argmax(alignment, axis=2)
    valid = np.max(alignment, axis=2) > 0.12
    source = []
    observed = []
    for ox, oy in ((0, 0), (-3, 0), (3, 0), (0, -3), (0, 3), (-2, -2), (2, 2), (-2, 2), (2, -2)):
        rel = points + (ox / 8) * tangent + (oy / 8) * cross - centers[cam]
        x = (rel * rights[cam]).sum(2)
        y = (rel * tops[cam]).sum(2)
        z = (rel * axes[cam]).sum(2)
        radius = np.hypot(x, y)
        angle = np.arctan2(radius, z)
        scale = (SIDE * 0.5 / half) * angle / np.maximum(radius, 1e-6)
        sx = (SIDE - 1) * 0.5 + x * scale
        sy = (SIDE - 1) * 0.5 - y * scale
        valid &= (angle < half * 0.94) & (sx >= 0) & (sy >= 0) & (sx < SIDE - 1) & (sy < SIDE - 1)
        ix = np.clip(sx.astype(int), 0, SIDE - 2)
        iy = np.clip(sy.astype(int), 0, SIDE - 2)
        dx = sx - ix
        dy = sy - iy
        col = (cam % 2) * SIDE + ix
        row = (cam // 2) * SIDE + iy
        gray = (1 - dy) * ((1 - dx) * image[row, col] + dx * image[row, col + 1]) + dy * (
            (1 - dx) * image[row + 1, col] + dx * image[row + 1, col + 1]
        )
        valid &= STATIC[mask[(cam // 2) * MASK + iy * MASK // SIDE, (cam % 2) * MASK + ix * MASK // SIDE]]
        observed.append(gray)
        source.append(left[gy + oy, gx + ox])
    a, b = np.array(source, dtype=np.float32), np.array(observed, dtype=np.float32)
    delta = a - b
    ac = a - a.mean(0)
    bc = b - b.mean(0)
    energy = np.sqrt((ac**2).sum(0) * (bc**2).sum(0))
    error = np.abs(delta).mean(0)
    direct = valid & (error < 18) & (ac.std(0) > 3.5) & ((ac * bc).sum(0) > 0.68 * energy)
    return direct, valid & (error < 11)


def supported_neighbours(points, normals, seeds):
    """Validate existing disparities on smooth pavement against nearby optically verified tangent planes."""
    votes = np.zeros(seeds.shape, np.uint8)
    for du, dv in (
        (-2, 0),
        (2, 0),
        (0, -2),
        (0, 2),
        (-3, -3),
        (-3, 3),
        (3, -3),
        (3, 3),
        (-5, 0),
        (5, 0),
        (0, -5),
        (0, 5),
    ):
        other = np.roll(points, (dv, du), (0, 1))
        direction = np.roll(normals, (dv, du), (0, 1))
        ok = np.roll(seeds, (dv, du), (0, 1))
        if du > 0:
            ok[:, :du] = False
        if du < 0:
            ok[:, du:] = False
        if dv > 0:
            ok[:dv, :] = False
        if dv < 0:
            ok[dv:, :] = False
        delta = points - other
        ok &= (np.linalg.norm(delta, axis=2) < 1.8) & (np.abs((delta * direction).sum(2)) < 0.14)
        ok &= np.abs((normals * direction).sum(2)) > 0.92
        votes += ok
    return votes >= 3


def wall_planes(points, normals):
    """Finite, spatially connected upright faces. Never extrapolate a hidden footprint."""
    faces = []
    for _ in range(5):
        if len(points) < 18:
            break
        flat = points[:, [0, 2]]
        directions = normals[:, [0, 2]]
        candidates = np.linspace(0, len(points) - 1, min(len(points), 48), dtype=int)
        best = None
        for index in candidates:
            n = unit(directions[index])
            support = (np.abs((flat - flat[index]) @ n) < 0.24) & (np.abs(directions @ n) > 0.86)
            if best is None or support.sum() > best.sum():
                best = support
        if best.sum() < 18:
            break
        p = points[best]
        points, normals = points[~best], normals[~best]
        patch = p[:, [0, 2]]
        center = np.median(patch, axis=0)
        _, _, axes = np.linalg.svd(patch - center, full_matrices=False)
        along = (patch - center) @ axes[0]
        order = np.argsort(along)
        for group in np.split(order, np.flatnonzero(np.diff(along[order]) > 1.45) + 1):
            if len(group) < 14:
                continue
            lo, hi = np.quantile(along[group], [0.025, 0.975])
            bottom, top = np.quantile(p[group, 1], [0.035, 0.965])
            if hi - lo < 2 or top - bottom < 1.25:
                continue
            a, b = center + lo * axes[0], center + hi * axes[0]
            faces.append(np.round([a[0], bottom, a[1], b[0], b[1], top - bottom], 2).tolist())
    return faces


def ground_cells(points):
    bins = np.floor(points[:, [0, 2]]).astype(int)
    keys, group, counts = np.unique(bins, axis=0, return_inverse=True, return_counts=True)
    group = group.ravel()
    starts = np.cumsum(counts) - counts

    def medians(values):
        order = np.lexsort((values, group))
        return 0.5 * (values[order[starts + (counts - 1) // 2]] + values[order[starts + counts // 2]])

    heights = medians(points[:, 1])
    scatter = medians(np.abs(points[:, 1] - heights[group]))
    sigmas = medians(points[:, 3]) + scatter
    valid = (counts >= 3) & (scatter <= 0.42)
    return [
        [int(i), int(j), round(float(h), 3), round(float(s), 3)]
        for (i, j), h, s in zip(keys[valid], heights[valid], sigmas[valid])
    ]


class TerrainStereo:
    def __init__(self, path, session_factory=None, run=None):
        self.path = path
        self.session_factory = session_factory
        self.run = run
        self.session = None
        self.lock = threading.Lock()

    def disparity(self, left, right):
        if self.session is None:
            with self.lock:
                if self.session is None:
                    import onnxruntime as ort

                    raw = self.path.read_bytes()
                    if hashlib.sha256(raw).hexdigest() != MODEL_SHA256:
                        raise OSError("HITNet weights checksum mismatch")
                    if self.session_factory:
                        self.session = self.session_factory(raw)
                    else:
                        opt = ort.SessionOptions()
                        opt.intra_op_num_threads, opt.inter_op_num_threads = 3, 1
                        self.session = ort.InferenceSession(raw, opt, providers=["CPUExecutionProvider"])
        pair = np.stack((left, right))[None].astype(np.float32) / 255.0
        feeds = {"input": pair}
        result = self.run(self.session, feeds) if self.run else self.session.run(None, feeds)
        return result[0][0, :, :, 0]

    def surface(self, images, masks, cams, views, target, half, witness=None):
        mount = [tuple(a[c] for a in v) for c, v in zip(cams, views)]
        delta = mount[1][0] - mount[0][0]
        baseline = float(np.linalg.norm(delta))
        x = unit(delta)
        direction = target - x * np.dot(target, x)
        if baseline < 0.065 or np.linalg.norm(direction) < 0.35:
            return [], []
        z = unit(direction)
        basis = np.stack((x, np.cross(z, x), z))

        def tile(array, c, side):
            y, x = divmod(c, 2)
            return array[y * side : (y + 1) * side, x * side : (x + 1) * side]

        pair = [
            rectified(tile(a, c, SIDE), tile(m, c, MASK), v[1:], basis, half)
            for a, m, c, v in zip(images, masks, cams, mount)
        ]
        left, ok, labels = pair[0]
        right, other, _ = pair[1]
        disp = self.disparity(left, right)
        reverse = self.disparity(right[:, ::-1], left[:, ::-1])[:, ::-1]
        gy, gx = np.mgrid[8 : HEIGHT - 8 : 4, 8 : WIDTH - 8 : 4]
        d = disp[gy, gx]
        rx = np.rint(gx - np.nan_to_num(d)).astype(int).clip(2, WIDTH - 3)
        depth = FOCAL * baseline / np.maximum(d, 0.1)
        sigma = 0.055 + 0.45 * depth**2 / (FOCAL * baseline)
        good = (
            ok[gy, gx]
            & other[gy, rx]
            & (gx - d >= 3)
            & (d >= 1.6)
            & (depth >= 0.65)
            & (depth <= 38)
            & (sigma <= 1.15)
            & (np.abs(reverse[gy, rx] - d) < np.maximum(0.85, 0.04 * d))
        )
        # A mutually consistent network disparity also needs direct RGB evidence.
        photo = np.zeros_like(d)
        contrast = np.zeros_like(d)
        for ox, oy in ((0, 0), (-2, 0), (2, 0), (0, -2), (0, 2)):
            a = left[gy + oy, gx + ox].astype(np.float32)
            photo += np.abs(a - right[gy + oy, rx + ox])
            contrast = np.maximum(contrast, np.abs(a - left[gy, gx]))
        good &= photo < 5 * 24
        xyz = mount[0][0] + depth[..., None] * (
            U[gy, gx, None] * basis[0] + V[gy, gx, None] * basis[1] + basis[2]
        )
        p = xyz[1:-1, 1:-1]
        tangent = xyz[1:-1, 2:] - xyz[1:-1, :-2]
        cross = xyz[2:, 1:-1] - xyz[:-2, 1:-1]
        normal = np.cross(tangent, cross)
        norm = np.linalg.norm(normal, axis=2)
        normal /= np.maximum(norm[..., None], 1e-6)
        support = good[1:-1, 1:-1] & (good[1:-1, 2:] | good[1:-1, :-2]) & (good[2:, 1:-1] | good[:-2, 1:-1])
        support &= (
            (norm > 0.002) & (np.linalg.norm(tangent, axis=2) < 1.6) & (np.linalg.norm(cross, axis=2) < 1.6)
        )
        textured = contrast[1:-1, 1:-1] >= 4
        if witness is not None:
            direct, consistent = third_view_agrees(
                p, tangent, cross, left, gy[1:-1, 1:-1], gx[1:-1, 1:-1], witness, half
            )
            seeds = support & textured & direct
            support &= seeds | (consistent & supported_neighbours(p, normal, seeds))
        else:
            support &= textured
        vertical = np.abs(normal[:, :, 1])
        semantic = labels[gy, gx][1:-1, 1:-1]
        ground = support & (vertical > 0.66) & (p[:, :, 1] < mount[0][0][1] + 0.35) & (semantic != 5)
        samples = np.column_stack((p[ground], sigma[1:-1, 1:-1][ground]))
        walls = support & (vertical < 0.33) & ~np.isin(semantic, [6, 10])
        return samples, wall_planes(p[walls], normal[walls])

    def estimate(self, body, meta):
        views, half, pose = calibrated_views(meta)
        extra = meta.get("witness")
        expected = PAIR_BYTES + (PAIR_BYTES // 2 if extra is not None else 0)
        if len(body) != expected:
            raise ValueError("Wrong atlas size")
        offset = 2 * (2 * SIDE) ** 2
        images = np.frombuffer(body, np.uint8, count=offset).reshape(2, 2 * SIDE, 2 * SIDE)
        masks = np.frombuffer(body, np.uint8, count=2 * (2 * MASK) ** 2, offset=offset).reshape(
            2, 2 * MASK, 2 * MASK
        )
        witness = None
        if extra is not None:
            previous, _, check = calibrated_views({**meta, "poses": [extra, meta["poses"][1]]})
            if (
                check[0, 6] >= pose[0, 6]
                or min(np.linalg.norm(check[0, [0, 2]] - p[[0, 2]]) for p in pose) < 0.6
            ):
                raise ValueError("Witness must be an independently translated exposure")
            gray = np.frombuffer(body, np.uint8, count=(2 * SIDE) ** 2, offset=PAIR_BYTES).reshape(
                2 * SIDE, 2 * SIDE
            )
            mask = np.frombuffer(body, np.uint8, offset=PAIR_BYTES + (2 * SIDE) ** 2).reshape(
                2 * MASK, 2 * MASK
            )
            witness = previous[0], gray, mask
        flank = meta["flank"]
        if flank not in (-1, 1):
            raise ValueError("Invalid stereo view")
        shift = (pose[1] - pose[0])[[0, 2]] * [1, -1]
        distance = np.linalg.norm(shift)
        single = pose[0, 6] == pose[1, 6]
        if single and not np.array_equal(pose[0], pose[1]):
            raise ValueError("Simultaneous lenses require one exposure")
        if not single and not 0.55 <= distance <= 5:
            return {"model": MODEL_ID, "mode": "insufficient_parallax", "cells": [], "walls": []}
        ground = -UP
        if single:
            # Choose two calibrated pupils whose fields overlap below the aircraft.
            side = int(np.argmax(views[0][1][:, 0] * flank))
            down = int(np.argmax(views[0][1] @ ground))
            jobs = [([down, side], unit(ground + views[1][1][side]))]
        else:
            sideways = np.array([-shift[1], 0.0, shift[0]]) / distance
            # Both verges appear on every translated pair. Reverse the tilt on the
            # next pair to cover the nadir, the crest of a bank and upper facades.
            targets = [unit(ground - 0.62 * flank * sideways), unit(flank * sideways - 0.36 * UP)]
            jobs = [([int(np.argmax(v[1] @ target)) for v in views], target) for target in targets]
        chunks, faces = [], []
        for cams, target in jobs:
            points, walls = self.surface(images, masks, cams, views, target, half, witness)
            if len(points):
                chunks.append(points)
            faces.extend(walls)
        cells = ground_cells(np.concatenate(chunks)) if chunks else []
        return {
            "model": MODEL_ID,
            "mode": "rig" if single else "motion",
            "witnessed": witness is not None,
            "cells": cells,
            "walls": faces,
        }
