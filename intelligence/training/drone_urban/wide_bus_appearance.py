"""Verify high-altitude bus proposals using the RGB already captured by each lens."""

import math

import numpy as np
from PIL import Image

from .bus_proposals import box_iou


def bus_regions(score, anchors, geometry, lens, grid, *, hfov_deg):
    if lens == 0:
        return []
    groups = anchors // (grid * grid)
    valid = ((groups == 1) | (groups == 3) | (groups == 4))
    candidates = np.flatnonzero(valid & np.isfinite(geometry).all(axis=1) & (score >= .032))
    if not len(candidates):
        return []

    cells, g, kind, quality = anchors[candidates], geometry[candidates], groups[candidates], score[candidates]
    center = (np.column_stack((cells % grid, cells // grid % grid)) + g[:, :2].clip(0, 1)) / grid
    extent = np.exp(g[:, 2:4].clip(-4, 4)) / 32
    bounds = np.column_stack((center - extent / 2, center + extent / 2)).clip(0, 1)
    span = bounds[:, 2:] - bounds[:, :2]
    slant = np.exp(g[:, 6].clip(-4, 5)) / extent.max(axis=1)
    width_per_depth = 2 * math.tan(math.radians(hfov_deg) / 2)
    off_axis = np.square((center - .5) * width_per_depth).sum(axis=1)
    length = span.max(axis=1) * slant * width_per_depth / np.sqrt(1 + off_axis)
    buses = (kind == 4)
    selected = np.flatnonzero(buses & (slant >= 13) & (slant <= 70) & (length >= 2.8) &
                              (length <= 26) & (span.min(axis=1) >= .0045))
    if not len(selected):
        return []

    boxes = bounds[selected]
    overlap = np.maximum(0, np.minimum(boxes[:, None, 2:], bounds[None, :, 2:]) -
                         np.maximum(boxes[:, None, :2], bounds[None, :, :2])).prod(axis=-1)
    area = span.prod(axis=1)
    support = quality * overlap / np.maximum(1e-9, area[selected, None] + area - overlap)

    def strongest(mask):
        return np.where(mask[None, :], support, 0).max(axis=1)

    # The common and altitude heads can nominate different pixels for the same bus.
    # Their overlap and competing car and van scores inform the RGB verifier.
    stock = strongest(buses & (candidates < 112))
    altitude = strongest(buses & (candidates >= 136))
    location = center[selected] * 2 - 1
    visible_scale = np.log(span[selected] * 448) / 4
    edge = np.minimum(boxes[:, :2], 1 - boxes[:, 2:]).min(axis=1)
    features = np.column_stack((quality[selected], stock, altitude, strongest(kind == 1), strongest(kind == 3),
                                location, np.full(len(selected), lens == 1), np.log(slant[selected]) / 4,
                                visible_scale, length[selected] / 10, edge))
    order = np.argsort(-(quality[selected] + .65 * np.minimum(stock, altitude) + .01 * length[selected]),
                       kind="stable")
    return [(int(candidates[selected[i]]), boxes[i], features[i]) for i in order]


def bus_rgb_patch(image, bounds):
    width, height = image.size
    left, top, right, bottom = bounds
    cx, cy = (left + right) * width / 2, (top + bottom) * height / 2
    dx, dy = .64 * (right - left) * width, .64 * (bottom - top) * height
    return np.asarray(image.transform((24, 24), Image.Transform.EXTENT,
                                      (cx - dx, cy - dy, cx + dx, cy + dy), Image.Resampling.BILINEAR))


def verify_wide_buses(engine, tiles, scores, anchors, geometry, grid, settings):
    locations, images, metrics = [], [], []
    for lens, (score, indices, g) in enumerate(zip(scores, anchors, geometry)):
        regions = bus_regions(score, indices, g, lens, grid, hfov_deg=settings["lens_hfov_deg"][lens])
        if not regions:
            continue
        image = Image.fromarray(tiles[lens])
        picked = []
        for index, bounds, features in regions:
            if any(box_iou(bounds, previous) > .60 for previous in picked):
                continue
            picked.append(bounds)
            locations.append((lens, index))
            images.append(bus_rgb_patch(image, bounds))
            metrics.append(features)
            if len(picked) == settings["proposals_per_lens"]:
                break
    if not locations:
        return scores

    logits, = engine.run(None, {"rgb": np.asarray(images, dtype=np.float32),
                                "features": np.asarray(metrics, dtype=np.float32)})
    probability = 1 / (1 + np.exp(-logits.clip(-24, 24)))
    confirmed = np.isfinite(logits) & (probability >= settings["minimum_probability"])
    if not confirmed.any():
        return scores
    lens, index = np.asarray(locations)[confirmed].T
    verified = scores.copy()
    verified[lens, index] = np.maximum(scores[lens, index], .16 + .38 * probability[confirmed])
    return verified
