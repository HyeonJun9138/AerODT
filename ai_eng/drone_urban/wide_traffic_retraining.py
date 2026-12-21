"""Retrain the six-lens traffic detector on fully labelled flight views and measure it by class and range.

Photos are the 448 px lens tiles written by wide_traffic_capture.py (a .jpg beside a .json of visible instances).
An instance that is too far or too small to be a target is left out of the loss instead of being taught as
background, and every measurement here leaves a detection on such an instance uncounted.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import copy
import hashlib
import json
import math
from pathlib import Path
import time

import cv2
import numpy as np
import torch
from torch import nn
from torch.nn import functional as F
from torchvision.models import MobileNet_V3_Small_Weights, mobilenet_v3_small

from .street_instances import StreetCentres

LABELS = (1, 2, 3, 11, 12, 13, 4, 9, 10, 15)
LABEL_WEIGHTS = {3: 1.65, 4: .85, 9: 1.35, 10: 1.5, 11: 1.5, 12: 1.25, 13: .85, 15: 1.5}
SIDE, STRIDE = 448, 4
GRID = SIDE // STRIDE
BEARINGS = (0, 0, -math.pi / 2, math.pi / 2, 0, math.pi)
VEHICLES = (2, 11, 12)
FAMILIES = ((1, 9, 10, 15), (2, 11, 12), (3, 13), (4,))
FAMILY = {label: tuple(LABELS.index(member) for member in family) for family in FAMILIES for label in family}
FAMILY_OF = np.array([next(i for i, family in enumerate(FAMILIES) if label in family) for label in LABELS])
RANGE_LIMIT_M = {label: 106 if label == 4 else 64 for label in LABELS}
RANGE_BANDS_M = (10, 20, 30, 45, 64)
PEAKS = 112


class Photo:
    __slots__ = ("name", "jpeg", "lens", "cells", "values", "classes", "boxes", "radii", "ranges", "parked",
                 "ignored", "supervised")


def read_photo(path):
    meta = json.loads(path.read_bytes())
    annotated = meta.get("annotated_labels", LABELS[:6])
    photo = Photo()
    photo.name, photo.lens = path.stem, meta["lens"]
    photo.jpeg = np.frombuffer(path.with_suffix(".jpg").read_bytes(), np.uint8)
    photo.supervised = np.asarray([label in annotated for label in LABELS], bool)
    cells, values, classes, boxes, radii, ranges, parked, ignored = [], [], [], [], [], [], [], []
    for obj in meta["targets"]:
        if obj["label"] not in LABELS:
            continue
        left, top, right, bottom = obj["box"]
        w, h = right - left, bottom - top
        label = LABELS.index(obj["label"])
        if (not obj.get("projection_valid", True) or obj["range"] > RANGE_LIMIT_M[obj["label"]]
                or min(w, h) * SIDE < 1.6 or obj["pixels"] < 6):
            ignored.append((left, top, right, bottom, label))
            continue
        u, v = (left + right) / 2, (top + bottom) / 2
        ix, iy = min(GRID - 1, int(u * GRID)), min(GRID - 1, int(v * GRID))
        direction = obj["heading"] - BEARINGS[meta["lens"]]
        dx, dy = np.clip((np.asarray(obj["uv"]) - [u, v]) / [w, h], -1.3, 1.3)
        cells.append((iy, ix))
        values.append([u * GRID - ix, v * GRID - iy, math.log(w * 32), math.log(h * 32), dx, dy,
                       math.log(obj["range"] * max(w, h)), math.sin(direction), math.cos(direction),
                       min(1, obj["pixels"] / (448 ** 2 * w * h)), math.sin(2 * direction), math.cos(2 * direction)])
        classes.append(label)
        boxes.append(obj["box"])
        radii.append(max(0, min(5, int(min(w, h) * GRID * .24))))
        ranges.append(obj["range"])
        parked.append(bool(obj.get("parked")))
    photo.cells = np.asarray(cells, int).reshape(-1, 2)
    photo.values = np.asarray(values, np.float32).reshape(-1, 12)
    photo.classes = np.asarray(classes, int)
    photo.boxes = np.asarray(boxes, np.float32).reshape(-1, 4)
    photo.radii = np.asarray(radii, int)
    photo.ranges = np.asarray(ranges, np.float32)
    photo.parked = np.asarray(parked, bool)
    photo.ignored = np.asarray(ignored, np.float32).reshape(-1, 5)
    return photo


def read_split(folders, split, workers=12):
    files = [path for folder in folders for path in sorted(Path(folder).glob(split + "_*.json"))]
    with ThreadPoolExecutor(workers) as pool:
        return list(pool.map(read_photo, files))


def rgb_of(photo):
    return cv2.cvtColor(cv2.imdecode(photo.jpeg, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)


def training_sample(photo, flip):
    """The picture, its class peaks and the cells where a miss is not counted, mirrored when asked."""
    rgb = rgb_of(photo)
    heat = np.zeros((len(LABELS), GRID, GRID), np.float32)
    counted = np.ones((len(LABELS), GRID, GRID), np.float32)
    cells, values = photo.cells.copy(), photo.values.copy()
    if flip:
        rgb = rgb[:, ::-1]
        cells[:, 1] = GRID - 1 - cells[:, 1]
        values[:, 0] = 1 - values[:, 0]
        values[:, 4] *= -1
        values[:, 7] *= -1
        values[:, 10] *= -1
    for (iy, ix), label, radius in zip(cells, photo.classes, photo.radii):
        x1, x2 = max(0, ix - radius), min(GRID, ix + radius + 1)
        y1, y2 = max(0, iy - radius), min(GRID, iy + radius + 1)
        ys, xs = np.ogrid[y1:y2, x1:x2]
        peak = np.exp(-((ys - iy) ** 2 + (xs - ix) ** 2) / (2 * max(.5, (2 * radius + 1) / 6) ** 2)).astype(np.float32)
        patch = heat[label, y1:y2, x1:x2]
        np.maximum(patch, peak, out=patch)
    for left, top, right, bottom, label in photo.ignored:
        if flip:
            left, right = 1 - right, 1 - left
        x1, x2 = max(0, int(left * GRID) - 1), min(GRID, int(right * GRID) + 2)
        y1, y2 = max(0, int(top * GRID) - 1), min(GRID, int(bottom * GRID) + 2)
        counted[list(FAMILY[LABELS[int(label)]]), y1:y2, x1:x2] = 0
    return np.ascontiguousarray(rgb), heat, counted, cells[:, 0] * GRID + cells[:, 1], values


def detection_loss(net, batch, device):
    rgb, heat, counted, locations, values, classes, supervised = batch
    rgb = torch.from_numpy(rgb).to(device).permute(0, 3, 1, 2) / 255
    count = len(rgb)
    rgb = (rgb * torch.empty((count, 3, 1, 1), device=device).uniform_(.82, 1.17)
           + torch.empty((count, 1, 1, 1), device=device).uniform_(-.045, .055)).clamp_(0, 1)
    heat = torch.from_numpy(heat).to(device)
    counted = torch.from_numpy(counted).to(device)
    with torch.autocast(device_type=device.type, enabled=device.type == "cuda", dtype=torch.float16):
        logits, geo = net(rgb.contiguous(memory_format=torch.channels_last))
    prob = logits.float().sigmoid().clamp(1e-5, 1 - 1e-5)
    positive = heat.eq(1)
    balance = prob.new_tensor([LABEL_WEIGHTS.get(label, 1.) for label in LABELS])[None, :, None, None]
    annotated = torch.from_numpy(supervised).to(device)[:, :, None, None]
    focal = -((prob.log() * (1 - prob).square() * positive
               + torch.log1p(-prob) * prob.square() * (1 - heat).pow(4) * ~positive * counted)
              * balance * annotated).sum() / (positive & annotated).sum().clamp(min=1)
    if not len(locations):
        return focal
    actual = geo.float().permute(0, 2, 3, 1).reshape(-1, geo.shape[1])[torch.from_numpy(locations).to(device)]
    truth = torch.from_numpy(values).to(device)
    label_ids = torch.tensor(LABELS, device=device)[torch.from_numpy(classes).to(device)]
    vehicle = (label_ids == 2) | (label_ids == 11) | (label_ids == 12)
    error = F.smooth_l1_loss(actual, truth, reduction="none", beta=.12)
    # Pixels on a cropped bumper or a distant roof are weak nose evidence. They still count for centre,
    # range and the unsigned body axis.
    pixels = (truth[:, 2:4].exp() / 32).prod(1) * SIDE ** 2 * truth[:, 9]
    legible = (pixels / 200).sqrt().clamp(.35, 1.)
    error[:, 7:9] *= (vehicle * legible * torch.where(label_ids == 12, 1.55, 1.12))[:, None]
    error[:, 10:12] *= (vehicle * (.55 + .45 * legible))[:, None]
    weights = error.new_tensor([1., 1., 1.5, 1.5, 2., 2., 3., .65, .65, .15, .46, .46])
    return focal + (error * weights).sum(1).mean()


def batch_of(photos, indices, rng, pool):
    samples = list(pool.map(lambda pair: training_sample(photos[pair[0]], pair[1]),
                            [(int(i), rng.random() < .5) for i in indices]))
    locations = np.concatenate([sample[3] + j * GRID * GRID for j, sample in enumerate(samples)])
    return (np.stack([s[0] for s in samples]), np.stack([s[1] for s in samples]), np.stack([s[2] for s in samples]),
            locations, np.concatenate([s[4] for s in samples]),
            np.concatenate([photos[int(i)].classes for i in indices]),
            np.stack([photos[int(i)].supervised for i in indices]))


class TrafficCentres(nn.Module):
    """The street centre network with a wider neck, a deeper head and the stem's own detail at the output stride."""

    def __init__(self, lateral=48, width=64, depth=3, detail=True):
        super().__init__()
        backbone = mobilenet_v3_small(weights=MobileNet_V3_Small_Weights.IMAGENET1K_V1).features
        self.stem = backbone[0]
        self.stages = nn.ModuleList(backbone[a:b] for a, b in ((1, 2), (2, 4), (4, 9), (9, 12)))
        self.lateral = nn.ModuleList(nn.Conv2d(c, lateral, 1) for c in (16, 24, 48, 96))
        self.detail = nn.Sequential(nn.PixelUnshuffle(2), nn.Conv2d(64, lateral, 1)) if detail else None
        layers, channels = [], lateral
        for _ in range(depth):
            layers += [nn.Conv2d(channels, width, 3, padding=1, bias=False), nn.BatchNorm2d(width), nn.ReLU()]
            channels = width
        self.refine = nn.Sequential(*layers)
        self.heat = nn.Conv2d(width, len(LABELS), 1)
        self.geometry = nn.Conv2d(width, 12, 1)
        nn.init.constant_(self.heat.bias, -3.5)
        self.register_buffer("mean", torch.tensor([.485, .456, .406]).view(1, 3, 1, 1))
        self.register_buffer("std", torch.tensor([.229, .224, .225]).view(1, 3, 1, 1))

    def features(self, x):
        x = fine = self.stem((x - self.mean) / self.std)
        layers = []
        for stage, lateral in zip(self.stages, self.lateral):
            x = stage(x)
            layers.append(lateral(x))
        top = layers[-1]
        for low in reversed(layers[:-1]):
            top = low + F.interpolate(top, scale_factor=2, mode="bilinear", align_corners=False)
        if self.detail is not None:
            top = top + self.detail(fine)
        return self.refine(top)

    def forward(self, x):
        features = self.features(x)
        return self.heat(features), self.geometry(features)


class FineCentres(nn.Module):
    """The pretrained backbone run at twice the resolution: its first layer keeps every pixel of the lens.

    A far pedestrian is a few pixels wide. Here the output stride is fed by the backbone's third block and two
    coarser levels instead of its first block alone, and a small added level restores the wide view a near bus needs.
    """

    def __init__(self, lateral=48, width=64, depth=2):
        super().__init__()
        backbone = mobilenet_v3_small(weights=MobileNet_V3_Small_Weights.IMAGENET1K_V1).features
        backbone[0][0].stride = (1, 1)
        self.stem = nn.Sequential(backbone[0], backbone[1])
        self.stages = nn.ModuleList((backbone[2:4], backbone[4:9], backbone[9:12]))
        self.context = nn.Sequential(
            nn.Conv2d(96, 96, 3, stride=2, padding=1, groups=96, bias=False), nn.Conv2d(96, 128, 1, bias=False),
            nn.BatchNorm2d(128), nn.ReLU(),
            nn.Conv2d(128, 128, 3, padding=1, groups=128, bias=False), nn.Conv2d(128, 128, 1, bias=False),
            nn.BatchNorm2d(128), nn.ReLU())
        self.lateral = nn.ModuleList(nn.Conv2d(c, lateral, 1) for c in (24, 48, 96, 128))
        self.detail = nn.Sequential(nn.PixelUnshuffle(2), nn.Conv2d(64, lateral, 1))
        layers, channels = [], lateral
        for _ in range(depth):
            layers += [nn.Conv2d(channels, width, 3, padding=1, bias=False), nn.BatchNorm2d(width), nn.ReLU()]
            channels = width
        self.refine = nn.Sequential(*layers)
        self.heat = nn.Conv2d(width, len(LABELS), 1)
        self.geometry = nn.Conv2d(width, 12, 1)
        nn.init.constant_(self.heat.bias, -3.5)
        self.register_buffer("mean", torch.tensor([.485, .456, .406]).view(1, 3, 1, 1))
        self.register_buffer("std", torch.tensor([.229, .224, .225]).view(1, 3, 1, 1))

    def features(self, x):
        x = fine = self.stem((x - self.mean) / self.std)
        layers = []
        for stage, lateral in zip(self.stages, self.lateral):
            x = stage(x)
            layers.append(lateral(x))
        layers.append(self.lateral[3](self.context(x)))
        top = layers[-1]
        for low in reversed(layers[:-1]):
            top = low + F.interpolate(top, scale_factor=2, mode="bilinear", align_corners=False)
        return self.refine(top + self.detail(fine))

    def forward(self, x):
        features = self.features(x)
        return self.heat(features), self.geometry(features)


def network(kind):
    if kind == "fine":
        return FineCentres()
    if kind == "fine-slim":
        return FineCentres(lateral=32, width=48)
    if kind == "small":
        net = StreetCentres()
        net.heat = nn.Conv2d(48, len(LABELS), 1)
        net.geometry = nn.Conv2d(48, 12, 1)
        nn.init.constant_(net.heat.bias, -3.5)
        return net
    if kind == "wide":
        return TrafficCentres()
    if kind == "wide-plain":
        return TrafficCentres(detail=False)
    raise ValueError("Unknown network " + kind)


class Peaks(nn.Module):
    """Six uint8 lens tiles in, the strongest class peaks with their geometry out: the deployed graph."""

    def __init__(self, net):
        super().__init__()
        self.net = net

    def forward(self, tiles):
        logits, geometry = self.net(tiles.permute(0, 3, 1, 2).float() / 255)
        heat = logits.sigmoid()
        heat = heat * (heat == F.max_pool2d(heat, 3, 1, 1))
        scores, ids = heat.flatten(1).topk(PEAKS)
        where = (ids % (GRID * GRID)).unsqueeze(1).expand(-1, geometry.shape[1], -1)
        return scores, ids, geometry.flatten(2).gather(2, where).transpose(1, 2)


def overlaps(box, others):
    inter = np.maximum(0, np.minimum(others[:, 2:], box[2:]) - np.maximum(others[:, :2], box[:2])).prod(1)
    return inter / np.maximum(1e-9, (others[:, 2:] - others[:, :2]).prod(1) + (box[2:] - box[:2]).prod() - inter)


def decode(scores, ids, geometry, floor=.06):
    """Peaks as the receiver keeps them: in range, strongest first, without a second box on the same body."""
    order = np.argsort(-scores)
    scores, ids, geometry = scores[order], ids[order], geometry[order]
    keep = scores >= floor
    scores, ids, geometry = scores[keep], ids[keep], geometry[keep]
    kinds = ids // (GRID * GRID)
    centres = (np.stack([ids % GRID, ids // GRID % GRID], -1) + geometry[:, :2].clip(0, 1)) / GRID
    extent = np.exp(geometry[:, 2:4].clip(-4, 4)) / 32
    boxes = np.concatenate([centres - extent / 2, centres + extent / 2], axis=1).clip(0, 1)
    ranges = np.exp(geometry[:, 6].clip(-4, 5)) / extent.max(axis=1)
    near = (ranges >= .2) & (ranges <= np.where(kinds == LABELS.index(4), 106, 70))
    scores, kinds, boxes, geometry, ranges = scores[near], kinds[near], boxes[near], geometry[near], ranges[near]
    inter = np.clip(np.minimum(boxes[:, None, 2:], boxes[None, :, 2:]) - np.maximum(boxes[:, None, :2], boxes[None, :, :2]),
                    0, None).prod(2)
    area = (boxes[:, 2:] - boxes[:, :2]).prod(1)
    shared = inter / np.maximum(1e-9, area[:, None] + area[None, :] - inter)
    family = FAMILY_OF[kinds]
    limit = np.where(kinds[:, None] == kinds[None, :], .42, np.where(family[:, None] == family[None, :], .69, 1.))
    hidden, found = np.zeros(len(scores), bool), []
    for i in range(len(scores)):
        if not hidden[i]:
            found.append(i)
            hidden |= shared[i] > limit[i]
    return [(int(kinds[i]), float(scores[i]), boxes[i], geometry[i], float(ranges[i])) for i in found]


@torch.inference_mode()
def predict(wrapper, photos, device, size=24):
    results = []
    for start in range(0, len(photos), size):
        group = photos[start:start + size]
        tiles = torch.from_numpy(np.stack([rgb_of(photo) for photo in group])).to(device)
        scores, ids, geometry = (x.cpu().numpy() for x in wrapper(tiles))
        results.extend(decode(scores[j], ids[j], geometry[j]) for j in range(len(group)))
    return results


def measure(photos, results, thresholds=None):
    """Per class: average precision, the working point, recall by range and what a found instance is worth."""
    cases = [[] for _ in LABELS]
    truths = np.zeros(len(LABELS), int)
    matched = [[] for _ in LABELS]            # (score, true range, range error, parked, nose error, axis error)
    by_range = [[] for _ in LABELS]           # (true range, parked, best matching score or 0, other class found)
    for photo, found in zip(photos, results):
        used = {}
        truths += np.bincount(photo.classes[photo.supervised[photo.classes]], minlength=len(LABELS)) if len(photo.classes) else 0
        for kind, score, box, g, distance in found:
            if not photo.supervised[kind]:
                continue
            best = None
            if len(photo.boxes):
                iou = overlaps(box, photo.boxes)
                best = next((int(i) for i in np.argsort(-iou) if photo.classes[i] == kind and i not in used
                             and iou[i] >= .30), None)
            if best is not None:
                used[best] = score
                truth = photo.values[best]
                nose = axis = None
                if LABELS[kind] in VEHICLES:
                    true_yaw = math.atan2(truth[7], truth[8])
                    nose = (math.hypot(g[7], g[8]), math.degrees(abs(math.remainder(math.atan2(g[7], g[8]) - true_yaw, math.tau))))
                    turned = .5 * math.atan2(g[10], g[11]) if math.hypot(g[10], g[11]) > .32 else math.atan2(g[7], g[8])
                    axis = math.degrees(abs(math.remainder(turned - true_yaw, math.pi)))
                matched[kind].append((score, float(photo.ranges[best]), distance - float(photo.ranges[best]),
                                      bool(photo.parked[best]), nose, axis))
                cases[kind].append((score, True))
                continue
            if len(photo.ignored):
                family = [row for row in photo.ignored if int(row[4]) in FAMILY[LABELS[kind]]]
                centre = (box[:2] + box[2:]) / 2
                if any(row[0] <= centre[0] <= row[2] and row[1] <= centre[1] <= row[3] for row in family) or (
                        family and overlaps(box, np.asarray(family)[:, :4]).max() >= .2):
                    continue
            cases[kind].append((score, False))
        for i, kind in enumerate(photo.classes):
            if not photo.supervised[kind]:
                continue
            other = 0.
            if i not in used and found:
                iou = overlaps(photo.boxes[i], np.stack([row[2] for row in found]))
                other = max((found[j][1] for j in np.flatnonzero(iou >= .30)
                             if found[j][0] != kind and found[j][0] in FAMILY[LABELS[kind]]), default=0.)
            by_range[kind].append((float(photo.ranges[i]), bool(photo.parked[i]), used.get(i, 0.), other))
    report, chosen = {}, []
    for index, label in enumerate(LABELS):
        rows = sorted(cases[index], reverse=True)
        hits = np.cumsum([hit for _, hit in rows]) if rows else np.zeros(0)
        precision = hits / np.arange(1, len(rows) + 1) if rows else np.zeros(0)
        recall = hits / max(1, truths[index]) if rows else np.zeros(0)
        # Area under the precision envelope: one figure that does not depend on a threshold.
        envelope = np.maximum.accumulate(precision[::-1])[::-1] if rows else precision
        average = float(np.sum(np.diff(np.concatenate(([0.], recall))) * envelope)) if rows else 0.
        best, entry = -1, {}
        for cut in ([thresholds[index]] if thresholds is not None else np.arange(.12, .77, .025)):
            kept = [hit for score, hit in rows if score >= cut]
            tp = sum(kept)
            p, r = tp / max(1, len(kept)), tp / max(1, truths[index])
            # Repeatable measurements first: a false alarm costs more than a miss.
            beta = .28 if label in (4, 9, 10, 15) else .5
            value = (1 + beta) * p * r / max(1e-4, beta * p + r)
            if value > best:
                best, entry = value, dict(threshold=round(float(cut), 3), truth=int(truths[index]), tp=int(tp),
                                          fp=len(kept) - int(tp), precision=round(p, 4), recall=round(r, 4))
        cut = entry["threshold"]
        chosen.append(cut)
        entry["average_precision"] = round(average, 4)
        seen = np.asarray(by_range[index], np.float32).reshape(-1, 4)
        bands, low = {}, 0
        for high in RANGE_BANDS_M if label != 4 else (20, 45, 106):
            inside = seen[(seen[:, 0] >= low) & (seen[:, 0] < high)]
            if len(inside):
                bands[f"{low}-{high}"] = dict(truth=len(inside), recall=round(float((inside[:, 2] >= cut).mean()), 3),
                                              any_score=round(float((inside[:, 2] > 0).mean()), 3),
                                              other_class=round(float(((inside[:, 2] < cut) & (inside[:, 3] >= cut)).mean()), 3))
            low = high
        entry["by_range_m"] = bands
        if label == 2 and len(seen):
            for name, flag in (("parked", 1), ("moving", 0)):
                inside = seen[seen[:, 1] == flag]
                if len(inside):
                    entry[name] = dict(truth=len(inside), recall=round(float((inside[:, 2] >= cut).mean()), 3),
                                       median_score=round(float(np.median(inside[:, 2])), 3))
        good = [row for row in matched[index] if row[0] >= cut]
        if good:
            errors = np.abs([row[2] for row in good])
            relative = errors / np.asarray([row[1] for row in good])
            entry["range_error"] = dict(median_m=round(float(np.median(errors)), 2), p90_m=round(float(np.percentile(errors, 90)), 2),
                                        median_share=round(float(np.median(relative)), 3),
                                        bias_m=round(float(np.median([row[2] for row in good])), 2))
            if label in VEHICLES:
                sure = [row[4][1] for row in good if row[4][0] >= .52]
                entry["heading"] = dict(matched=len(good), confident=len(sure),
                                        reversed=round(sum(x > 90 for x in sure) / len(sure), 4) if sure else None,
                                        nose_median_deg=round(float(np.median(sure)), 2) if sure else None,
                                        axis_median_deg=round(float(np.median([row[5] for row in good])), 2))
        report[str(label)] = entry
    return report, chosen


def summary(report):
    return " ".join(f"{label}:{entry['average_precision']:.3f}" for label, entry in report.items())


def mean_precision(report):
    return float(np.mean([entry["average_precision"] for entry in report.values() if entry["truth"] >= 20]))


def load_weights(net, path):
    state = torch.load(path, map_location="cpu", weights_only=True)
    net.load_state_dict(state)
    return net


def export(net, path, device):
    wrapper = Peaks(net).eval()
    sample = torch.zeros(6, SIDE, SIDE, 3, dtype=torch.uint8, device=device)
    torch.onnx.export(wrapper, sample, path, input_names=["tiles"], output_names=["scores", "indices", "geometry"],
                      opset_version=17)
    return hashlib.sha256(path.read_bytes()).hexdigest()


def train(folders, out, steps, size, kind, checkpoint=None, every=2000, rate=.0012, seed=8471):
    torch.manual_seed(seed)
    rng = np.random.default_rng(seed)
    torch.set_num_threads(4)
    cv2.setNumThreads(1)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    started = time.time()
    photos = read_split(folders, "train")
    validation = read_split(folders, "val")
    if not photos or not validation:
        raise ValueError("Training and validation photos are required")
    print("photos", len(photos), len(validation), device, round(time.time() - started), "s", flush=True)
    # A photo with a rarer class is drawn more often; none is drawn less than once in its turn.
    rare = np.array([LABELS.index(label) for label in (3, 9, 10, 13, 15)])
    weight = np.array([1. + .8 * min(3, np.isin(photo.classes, rare).sum()) for photo in photos])
    weight /= weight.sum()
    net = network(kind)
    if checkpoint:
        load_weights(net, checkpoint)
    net.to(device, memory_format=torch.channels_last)
    average = copy.deepcopy(net).eval().requires_grad_(False)
    body = [p for name, p in net.named_parameters() if name.startswith(("stem.", "stages."))]
    head = [p for name, p in net.named_parameters() if not name.startswith(("stem.", "stages."))]
    scale = .4 if checkpoint else 1.
    opt = torch.optim.AdamW([{"params": body, "lr": .6 * rate * scale}, {"params": head, "lr": rate * scale}],
                            weight_decay=.0002)
    warm = min(400, steps // 10)
    schedule = torch.optim.lr_scheduler.LambdaLR(opt, lambda i: (i + 1) / warm if i < warm else
                                                 .04 + .96 * .5 * (1 + math.cos(math.pi * (i - warm) / max(1, steps - warm))))
    scaler = torch.cuda.amp.GradScaler(enabled=device.type == "cuda")
    out.mkdir(parents=True, exist_ok=True)
    best, history, running = -1., [], []
    with ThreadPoolExecutor(8) as pool:
        for i in range(steps):
            net.train()
            batch = batch_of(photos, rng.choice(len(photos), size=size, p=weight), rng, pool)
            opt.zero_grad(set_to_none=True)
            loss = detection_loss(net, batch, device)
            scaler.scale(loss).backward()
            scaler.unscale_(opt)
            torch.nn.utils.clip_grad_norm_(net.parameters(), 8.)
            previous = scaler.get_scale()
            scaler.step(opt)
            scaler.update()
            if scaler.get_scale() >= previous:
                schedule.step()
            decay = min(.9985, (1 + i) / (10 + i))
            with torch.no_grad():
                for old, new in zip(average.parameters(), net.parameters()):
                    old.lerp_(new, 1 - decay)
                for old, new in zip(average.buffers(), net.buffers()):
                    old.copy_(new)
            running.append(float(loss))
            if (i + 1) % 200 == 0:
                print("step", i + 1, round(float(np.mean(running)), 3), round(time.time() - started), "s", flush=True)
                running = []
            if (i + 1) % every == 0 or i + 1 == steps:
                report, _ = measure(validation, predict(Peaks(average).eval(), validation, device))
                score = mean_precision(report)
                history.append(dict(step=i + 1, mean_average_precision=round(score, 4), by_class=summary(report)))
                print("validation", i + 1, round(score, 4), summary(report), flush=True)
                torch.save(average.state_dict(), out / "last.pt")
                if score > best:
                    best = score
                    torch.save(average.state_dict(), out / "wide_traffic.pt")
    (out / "training.json").write_text(json.dumps(dict(network=kind, steps=steps, batch=size, train_images=len(photos),
                                                       validation_images=len(validation), folders=[str(f) for f in folders],
                                                       checkpoint=str(checkpoint) if checkpoint else None,
                                                       history=history), indent=2) + "\n", encoding="utf8")


def evaluate(folders, weights, kind, out, splits=("val", "test"), thresholds=None, device=None):
    device = torch.device(device or ("cuda" if torch.cuda.is_available() else "cpu"))
    net = load_weights(network(kind), weights).to(device).eval()
    wrapper = Peaks(net).eval()
    report = {}
    for split in splits:
        photos = read_split(folders, split)
        if not photos:
            continue
        result, chosen = measure(photos, predict(wrapper, photos, device), thresholds)
        if split == "val" and thresholds is None:
            thresholds = chosen
        report[split] = dict(images=len(photos), mean_average_precision=round(mean_precision(result), 4), classes=result)
        print(split, len(photos), round(mean_precision(result), 4), summary(result), flush=True)
    report["thresholds"] = thresholds
    if out:
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf8")
    return report


def package(folders, weights, kind, out, recipe=None, device=None):
    """Write the deployed graph and its registry: thresholds fitted on validation, then measured on the test photos."""
    device = torch.device(device or ("cuda" if torch.cuda.is_available() else "cpu"))
    out.mkdir(parents=True, exist_ok=True)
    digest = export(load_weights(network(kind), weights).to(device).eval(), out / "wide_traffic.onnx", device)
    report = evaluate(folders, weights, kind, None, device=device)
    cuts = report["thresholds"]
    # Answers under the birth threshold still extend an object that is already followed.
    lower = [round(1 / (1 + math.exp(TRACKING_MARGIN.get(label, .33) - math.log(cut / (1 - cut)))), 3)
             for label, cut in zip(LABELS, cuts)]
    brief = lambda classes: {label: {name: entry[name] for name in ("threshold", "truth", "tp", "fp", "precision", "recall",
                                                                     "average_precision", "by_range_m")}
                             for label, entry in classes.items()}
    heading = {}
    for label in VEHICLES:
        found = report["test"]["classes"][str(label)].get("heading")
        if found:
            heading[str(label)] = dict(matched=found["matched"], confident=found["confident"], reversed_fraction=found["reversed"],
                                       nose_median_deg=found["nose_median_deg"], axis_median_deg=found["axis_median_deg"])
    training = weights.with_name("training.json")
    trained = json.loads(training.read_bytes()) if training.is_file() else {}
    registry = dict(version=3, side=SIDE, stride=STRIDE, labels=list(LABELS), thresholds=cuts, sha256=digest, network=kind,
                    train_images=trained.get("train_images"), validation_images=report["val"]["images"],
                    test_images=report["test"]["images"], steps=trained.get("steps"),
                    split="Camera positions on separate road sections with buffers between them", box_iou=.30,
                    validation=brief(report["val"]["classes"]), test=brief(report["test"]["classes"]),
                    heading_test=heading, tracking_thresholds=lower, training_recipe=recipe or {})
    (out / "wide_traffic.json").write_text(json.dumps(registry, indent=2) + "\n", encoding="utf8")
    return report


TRACKING_MARGIN = {1: .47, 2: .47, 11: .47, 12: .47, 13: .47, 3: .21}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--data", type=Path, action="append", required=True, help="A folder of split_*.jpg and .json photos.")
    parser.add_argument("--network", choices=("small", "wide", "wide-plain", "fine", "fine-slim"), default="small")
    parser.add_argument("--steps", type=int, default=30000)
    parser.add_argument("--batch", type=int, default=16)
    parser.add_argument("--rate", type=float, default=.0012)
    parser.add_argument("--checkpoint", type=Path, help="Weights to continue from.")
    parser.add_argument("--evaluate", type=Path, help="Measure these weights instead of training; the report is the output.")
    parser.add_argument("--splits", default="val,test")
    parser.add_argument("--export", type=Path, help="With --evaluate: also write the deployed graph here.")
    parser.add_argument("--package", type=Path, help="Write the graph and registry of these weights into the output folder.")
    parser.add_argument("--device", choices=("cuda", "cpu"), help="Where to measure; training always takes the GPU when there is one.")
    args = parser.parse_args()
    if args.package:
        report = package(args.data, args.package, args.network, args.output, device=args.device)
        (args.output / "evaluation.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf8")
    elif args.evaluate:
        evaluate(args.data, args.evaluate, args.network, args.output, tuple(args.splits.split(",")), device=args.device)
        if args.export:
            device = torch.device(args.device or ("cuda" if torch.cuda.is_available() else "cpu"))
            print(export(load_weights(network(args.network), args.evaluate).to(device).eval(), args.export, device))
    else:
        train(args.data, args.output, args.steps, args.batch, args.network, args.checkpoint, rate=args.rate)
