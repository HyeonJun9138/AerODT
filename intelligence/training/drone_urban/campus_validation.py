"""Area-held-out evaluation of calibrated fisheye radial distances and interval coverage."""

import math

import numpy as np
from PIL import Image, ImageDraw
import torch
from torch import nn
from torch.nn import functional as F

from .campus_capture import CLASSES, LOG_RANGE
from .metric_training import MetricCameraNet


def group_ids(labels):
    group = np.full(labels.shape, 2, dtype=np.uint8)
    group[labels == 5] = 1
    group[(labels == 6) | (labels == 7) | (labels == 10)] = 0
    return group


@torch.inference_mode()
def calibrate(model, loader, device):
    model.eval()
    groups = [[] for _ in range(3)]
    for im, pose, lens, _, code, _ in loader:
        logits, mean, scale = model(im.to(device).float() / 255, pose.to(device), lens.to(device))
        labels = logits.argmax(1)[:, ::4, ::4].cpu().numpy()
        target = code[:, ::4, ::4].numpy() / 4094
        valid = (target >= math.log(3) / LOG_RANGE) & (target < math.log(41) / LOG_RANGE)
        ratio = np.abs(target - mean[:, 0, ::4, ::4].cpu().numpy()) / scale[:, 0, ::4, ::4].cpu().numpy()
        which = group_ids(labels)
        for i in range(3):
            groups[i].append(ratio[valid & (which == i)])
    samples = [np.concatenate(v) for v in groups]

    def factor(v):
        n = len(v)
        return float(np.quantile(v, min(1, math.ceil(0.9 * (n + 1)) / n), method="higher"))

    pooled = factor(np.concatenate(samples))
    return {
        "nominal": 0.90,
        "groups": ["ground, road, water", "building", "other"],
        "sample_step_px": 4,
        "factors": [factor(v) if len(v) >= 80 else pooled for v in samples],
        "samples": [len(v) for v in samples],
    }


@torch.inference_mode()
def evaluate(model, loader, device, intervals=None, semantic=True, step=1):
    model.eval()
    count = len(CLASSES)
    confusion = np.zeros((count, count), np.int64)
    # Columns are pixels, absolute error, covered pixels and total interval width.
    classes = np.zeros((count, 4))
    bins = np.zeros((2, 4))
    quantiles = [[], []]
    for im, pose, lens, target, code, _ in loader:
        logits, mu, scale = model(im.to(device).float() / 255, pose.to(device), lens.to(device))
        labels = logits.argmax(1) if logits.ndim == 4 else logits
        pred = labels[:, ::step, ::step].cpu().numpy()
        zcode = code[:, ::step, ::step].numpy()
        y = target[:, ::step, ::step].numpy()
        mu = mu[:, 0, ::step, ::step].cpu().numpy()
        if semantic:
            valid = zcode > 0
            confusion += np.bincount(
                (y[valid].astype(np.int64) * count + pred[valid]).ravel(), minlength=count * count
            ).reshape(count, count)
        truth = np.expm1(zcode * (LOG_RANGE / 4094))
        estimated = np.expm1(mu * LOG_RANGE)
        valid = (y > 0) & (truth >= 2) & (truth < 40)
        true = truth[valid]
        err = np.abs(estimated[valid] - true)
        labels = y[valid]
        if intervals:
            delta = np.take(intervals["factors"], group_ids(pred)) * scale[:, 0, ::step, ::step].cpu().numpy()
            lo = np.expm1(np.maximum(0, mu - delta) * LOG_RANGE)[valid]
            hi = np.expm1(np.minimum(1, mu + delta) * LOG_RANGE)[valid]
            covered = (lo <= true) & (true <= hi)
            width = hi - lo
        else:
            covered = width = np.zeros(len(true), dtype=np.float32)
        bucket = (true >= 20).astype(np.uint8)
        for col, weights in enumerate((None, err, covered, width)):
            classes[:, col] += np.bincount(labels, weights=weights, minlength=count)
            bins[:, col] += np.bincount(bucket, weights=weights, minlength=2)
        for i in range(2):
            quantiles[i].append(err[bucket == i][::53])

    def scores(v):
        n, total, hits, span = v
        return {
            "pixels": int(n),
            "mae_m": float(total / n) if n else None,
            "coverage90": float(hits / n) if n and intervals else None,
            "mean_interval_width_m": float(span / n) if n and intervals else None,
        }

    by_range = {k: scores(v) for k, v in zip(("2–20", "20–40"), bins)}
    for row, values in zip(by_range.values(), quantiles):
        sample = np.concatenate(values)
        row["p90_error_sample_m"] = float(np.quantile(sample, 0.9)) if sample.size else None
    result = dict(range=by_range, by_class={c: scores(v) for c, v in zip(CLASSES, classes)}, pixel_step=step)
    if semantic:
        hits = confusion.diagonal()
        union = confusion.sum(0) + confusion.sum(1) - hits
        quality = np.divide(hits, union, out=np.zeros(count), where=union > 0)
        result.update(
            mean_iou=float(quality[confusion.sum(1) > 0].mean()),
            iou={c: float(v) if union[i] else None for i, (c, v) in enumerate(zip(CLASSES, quality))},
            semantic_pixels={c: int(n) for c, n in zip(CLASSES, confusion.sum(1))},
            confusion=confusion.tolist(),
        )
    return result


def compare_legacy(active, previous, loaders, device):
    class LegacyRange(nn.Module):
        def __init__(self):
            super().__init__()
            self.model = MetricCameraNet()
            self.model.load_state_dict(
                torch.load(previous / "best.pt", map_location="cpu", weights_only=True)
            )

        def forward(self, x, pose, lens):
            side = x.shape[-1]
            if side != active["size"]:
                x = F.interpolate(
                    x, size=(active["size"], active["size"]), mode="bilinear", align_corners=False
                )
            logits, mu = self.model(x)
            if mu.shape[-1] != side:
                mu = F.interpolate(mu, size=(side, side), mode="bilinear", align_corners=False)
                logits = F.interpolate(logits, size=(side, side), mode="bilinear", align_corners=False)
            return logits, mu, None

    model = LegacyRange().to(device)
    return tuple(evaluate(model, loaders[split], device, semantic=False) for split in ("val", "test"))


@torch.inference_mode()
def write_gallery(model, dataset, device, file):
    size = 235
    sheet = Image.new("RGB", (4 * size, 3 * (size + 24) + 35), "#17232b")
    draw = ImageDraw.Draw(sheet)
    for col, label in enumerate(
        ["Fisheye RGB", "Visible range (0–40 m)", "Estimated range (0–40 m)", "Absolute error (0–10 m)"]
    ):
        draw.text((col * size + 5, 8), label, fill="white")

    def color(m, limit):
        t = np.clip(m / limit, 0, 1)
        return np.uint8(255 * np.stack((t, 0.13 + 0.72 * (1 - np.abs(2 * t - 1)), 1 - t), axis=-1))

    for n, condition in enumerate(("day", "overcast", "dusk")):
        i = next(i for i, r in enumerate(dataset.rows) if r["condition"] == condition)
        im, pose, lens, cls, code, _ = dataset[i * 4 + 2]
        _, mu, _ = model(
            im[None].to(device).float() / 255, pose[None].to(device), torch.tensor([lens], device=device)
        )
        z = np.expm1(code.numpy() * LOG_RANGE / 4094)
        estimate = np.expm1(mu[0, 0].cpu().numpy() * LOG_RANGE)
        valid = (cls.numpy() > 0) & (code.numpy() < 4094) & (z < 40)
        images = [im.permute(1, 2, 0).numpy()]
        for values, limit in [(z, 40), (estimate, 40), (abs(z - estimate), 10)]:
            image = color(values, limit)
            image[~valid] = [24, 30, 35]
            images.append(image)
        top = 35 + n * (size + 24)
        draw.text((5, top), condition, fill="white")
        for col, img in enumerate(images):
            sheet.paste(Image.fromarray(img).resize((size, size)), (col * size, top + 19))
    sheet.save(file, quality=90)
