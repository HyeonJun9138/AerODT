"""Fit directional colour interpolation on masked photographs of static campus surfaces."""

import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image
import torch

from .campus_capture import verify_dataset


LABELS = (5, 6, 10)
DIRECTIONS = ((1, 0), (0, 1), (1, 1), (1, -1))
REACH = 4


def examples(directory, rows, seed):
    rng = np.random.default_rng(seed)
    collected = [[] for _ in range(6)]
    for row in rows:
        stem = directory / "frames" / row["stem"]
        with Image.open(stem.with_suffix(".png")) as image:
            labels = np.asarray(image)[..., 1] & 15
        photo = stem.with_suffix(".native.jpg" if row.get("native") else ".jpg")
        with Image.open(photo) as image:
            rgb = np.asarray(image.convert("RGB"))
        scale = rgb.shape[0] / labels.shape[0]
        for label in LABELS:
            y, x = np.nonzero(labels == label)
            if not len(x):
                continue
            choice = rng.integers(len(x), size=192)
            x = ((x[choice] + rng.random(len(choice))) * scale).astype(int)
            y = ((y[choice] + rng.random(len(choice))) * scale).astype(int)
            pitch = rng.choice([1, 2, 3, 5, 7, 10], len(x))
            lens = rgb.shape[0]//2
            lx, ly = x % lens, y % lens
            valid = (lx >= 4*pitch) & (lx < lens-4*pitch) & (ly >= 4*pitch) & (ly < lens-4*pitch)
            x, y, pitch = x[valid], y[valid], pitch[valid]
            if not len(x):
                continue
            # Independently hide runs of texels on both sides of the target. Directions
            # crossing another surface are unavailable, like the chart boundaries at runtime.
            dl, dr = rng.integers(1, REACH+1, (2, len(x), 4))
            availability = rng.random((len(x), 4)) > rng.uniform(.05, .6, (len(x), 1))
            left, right = [], []
            for i, (dx, dy) in enumerate(DIRECTIONS):
                for sign, steps, output in ((-1, dl, left), (1, dr, right)):
                    xx = x + sign*dx*steps[:, i]*pitch
                    yy = y + sign*dy*steps[:, i]*pitch
                    availability[:, i] &= labels[(yy/scale).astype(int), (xx/scale).astype(int)] == label
                    output.append(rgb[yy, xx])
            good = availability.any(1)
            if not good.any():
                continue
            a = np.stack(left, 1)[good].astype(np.float32)/255
            b = np.stack(right, 1)[good].astype(np.float32)/255
            dlv, drv = dl[good].astype(np.float32), dr[good].astype(np.float32)
            metric = np.array([1, 1, np.sqrt(2), np.sqrt(2)], np.float32)
            weight = drv/(dlv+drv)
            interp = weight[..., None]*a + (1-weight[..., None])*b
            # Each candidate is either a bracketed interpolation or an observed endpoint.
            # The per-candidate score is shared between axes, including rotated walls.
            edge = np.abs(a-b).mean(2)
            dist = (dlv+drv)*metric
            features, colors, inv_dist = [], [], []
            zeros = np.zeros_like(edge)
            for value, distance, endpoint in ((interp, dist/2, zeros), (a, dlv*metric, zeros+1), (b, drv*metric, zeros+1)):
                features.append(np.stack((endpoint, edge*4, distance/REACH, (np.abs(dlv-drv)/(dlv+drv)),
                                          endpoint*edge*4, distance*edge, np.broadcast_to(metric-1, edge.shape)), 2))
                colors.append(value)
                inv_dist.append(1/distance if len(colors)>1 else np.zeros_like(distance))
            packed = (np.concatenate(features, 1), np.concatenate(colors, 1), np.tile(availability[good], (1, 3)),
                      rgb[y[good], x[good]].astype(np.float32)/255, np.concatenate(inv_dist, 1), np.full(good.sum(), label))
            for group, values in zip(collected, packed):
                group.append(values)
    return [torch.from_numpy(np.concatenate(group)).contiguous() for group in collected]


def predict(weights, data):
    features, colors, mask, _, _, _ = data
    logits = (features*weights).sum(-1).masked_fill(~mask, -1e6)
    return (logits.softmax(1).unsqueeze(-1)*colors).sum(1)


def assess(weights, data):
    _, colors, mask, truth, inverse, _ = data
    inverse = inverse * mask
    nearest = colors[torch.arange(len(truth)), inverse.argmax(1)]
    baseline = (colors*(inverse/inverse.sum(1, keepdim=True)).unsqueeze(-1)).sum(1)
    scores = {}
    for name, color in (("learned", predict(weights, data)), ("inverse_distance", baseline), ("nearest", nearest)):
        error = (color-truth)*255
        scores[name] = dict(mae=float(error.abs().mean()), p90=float(torch.quantile(error.abs().mean(1), .9)),
                            psnr_db=float(-10*torch.log10((error/255).square().mean().clamp_min(1e-12))))
    return dict(samples=len(truth), **scores)


def train(directory, output, report):
    rows = json.loads((directory/"frames.json").read_text("utf8"))
    capture_sha256 = verify_dataset(directory, rows)
    by_split = {s:[r for r in rows if r["split"] == s] for s in ("train", "val", "test")}
    blocks = {s:sorted({r["block"] for r in v}) for s,v in by_split.items()}
    if set(blocks["train"]) & (set(blocks["val"]) | set(blocks["test"])) or set(blocks["val"]) & set(blocks["test"]):
        raise ValueError("Repeated geographic block across splits")
    torch.set_num_threads(3)
    datasets = {s:examples(directory, v, 61204+i) for i,(s,v) in enumerate(by_split.items())}
    model = dict(schema_version=1, kind="masked_directional_material", reach=REACH, labels={}, dataset=directory.name,
                 capture_sha256=capture_sha256)
    metrics = {}
    for label in LABELS:
        parts = {s:[v[data[-1]==label] for v in data] for s,data in datasets.items()}
        weights = torch.zeros(7, requires_grad=True)
        optimizer = torch.optim.Adam([weights], lr=.075)
        batches = torch.Generator().manual_seed(392+label)
        best, best_weights = float("inf"), weights.detach().clone()
        for step in range(500):
            indices = torch.randint(len(parts["train"][0]), (768,), generator=batches)
            batch = [v[indices] for v in parts["train"]]
            error = predict(weights, batch) - batch[3]
            loss = error.abs().mean() + .7*error.square().mean() + 1e-6*weights.square().sum()
            optimizer.zero_grad()
            loss.backward()
            optimizer.step()
            if step % 25 == 24:
                with torch.no_grad():
                    score = (predict(weights, parts["val"])-parts["val"][3]).abs().mean().item()
                    if score < best:
                        best, best_weights = score, weights.detach().clone()
        metrics[str(label)] = {s:assess(best_weights, parts[s]) for s in ("val","test")}
        val = metrics[str(label)]["val"]
        model["labels"][str(label)] = {"weights":[round(x, 6) for x in best_weights.tolist()],
                                       "validation_p90_rgb":round(val["learned"]["p90"], 3)}
    evidence = dict(dataset=directory.name, frame_counts={s:len(v) for s,v in by_split.items()},
                    native_atlases=sum(bool(r.get("native")) for r in rows), blocks=blocks, metrics=metrics)
    for group in metrics.values():
        for split in ("val","test"):
            result = group[split]
            if result["learned"]["mae"] >= min(result[b]["mae"] for b in ("nearest","inverse_distance")):
                report.write_text(json.dumps(evidence, indent=2)+"\n", "utf8")
                raise RuntimeError("Candidate failed independent RGB baseline")
    model["independent_test"] = {
        "exposures": len(by_split["test"]), "blocks": len(blocks["test"]),
        "materials": {label: {"samples": result["test"]["samples"], **{
            name: round(result["test"][name]["mae"], 3) for name in ("learned","inverse_distance","nearest")
        }} for label, result in metrics.items()}
    }
    payload = json.dumps(model, indent=2)+"\n"
    output.write_text(payload, "utf8")
    evidence["model_sha256"] = hashlib.sha256(output.read_bytes()).hexdigest()
    report.write_text(json.dumps(evidence, indent=2)+"\n", "utf8")
    print(json.dumps({k:v["test"] for k,v in metrics.items()}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("dataset", "output", "report"):
        parser.add_argument(arg, type=Path)
    args = parser.parse_args()
    train(args.dataset, args.output, args.report)
