"""Joint RGB semantic segmentation and metric radial range on a calibrated fisheye."""

import json
import math
import random

import numpy as np
import torch
from PIL import Image, ImageDraw
from torch import nn
from torch.nn import functional as F
from torch.utils.data import DataLoader, Dataset

from .capture import CLASSES, CONDITIONS, RIG, ROOT
from .training import UrbanSegmenter

LOG_RANGE = math.log(129.0)
PALETTE = np.array(
    [[0, 0, 0], [236, 107, 155], [244, 164, 50], [77, 172, 250], [87, 202, 115]], dtype=np.uint8
)


class MetricFrames(Dataset):
    def __init__(self, directory, rows, split):
        self.directory = directory / split
        self.rows = [r for r in rows if r["split"] == split]
        self.augment = split == "train"
        self.cache = {}

    def __len__(self):
        return len(self.rows)

    def __getitem__(self, index):
        row = self.rows[index]
        if index not in self.cache:
            stem = self.directory / row["stem"]
            with Image.open(stem.with_suffix(".jpg")) as rgb, Image.open(
                stem.with_suffix(".png")
            ) as cls, Image.open(stem.with_suffix(".metric.png")) as truth:
                self.cache[index] = (
                    np.array(rgb.convert("RGB")),
                    np.array(cls),
                    np.array(truth.getchannel("L")),
                )
        rgb, label, depth = self.cache[index]
        if self.augment and random.random() < 0.5:
            rgb, label, depth = rgb[:, ::-1], label[:, ::-1], depth[:, ::-1]
        x = torch.from_numpy(rgb.copy()).permute(2, 0, 1).float().div_(255)
        if self.augment:
            x = (x * random.uniform(0.81, 1.17) + random.uniform(-0.05, 0.05)).clamp_(0, 1)
        return x, torch.from_numpy(label.copy()).long(), torch.from_numpy(depth.copy()).float() / 255, index


class MetricCameraNet(UrbanSegmenter):
    def __init__(self):
        super().__init__()
        self.output = nn.Conv2d(16, 6, 1)

    def forward(self, x):
        raw = super().forward(x)
        return raw[:, :5], raw[:, 5:6].sigmoid()


def lens_rays(size):
    model = json.loads(RIG.read_text(encoding="utf-8"))["models"]["camera"]["reality_cameras"]
    y, x = np.mgrid[:size, :size]
    x = (x + 0.5) * 2 / size - 1
    y = 1 - (y + 0.5) * 2 / size
    r = np.hypot(x, y)
    theta = r * np.deg2rad(model["hfov_deg"] / 2)
    rays = []
    for m in model["mounts"]:
        axis = np.array(m["direction_frd"])
        up = np.array(m["image_up_frd"])
        right = np.cross(axis, up)
        rays.append(
            np.cos(theta)[..., None] * axis
            + (np.sin(theta) / np.maximum(r, 1e-8))[..., None] * (x[..., None] * right + y[..., None] * up)
        )
    return rays


@torch.inference_mode()
def evaluate(model, loader, device, gallery=None):
    model.eval()
    matrices = np.zeros((3, 5, 5), np.int64)
    errors = np.zeros((5, 3))
    bins = np.zeros((3, 2), np.int64)
    samples = {}
    distance_sum = 0.0
    distance_pixels = 0
    rays = None
    for x, y, z, indices in loader:
        logits, d = model(x.to(device))
        predicted = logits.argmax(1).cpu().numpy()
        ranges = np.expm1(d[:, 0].cpu().numpy() * LOG_RANGE)
        true_ranges = np.expm1(z.numpy() * LOG_RANGE)
        if rays is None:
            rays = lens_rays(y.shape[1])
        for i, idx in enumerate(indices.tolist()):
            row = loader.dataset.rows[idx]
            condition = CONDITIONS.index(row["condition"])
            truth = y[i].numpy()
            pred = predicted[i]
            matrices[condition] += np.bincount((truth * 5 + pred).ravel(), minlength=25).reshape(5, 5)
            valid = (truth > 0) & (true_ranges[i] <= 40)
            distance_sum += float(np.abs(ranges[i] - true_ranges[i])[valid].sum())
            distance_pixels += int(valid.sum())
            if gallery is None:
                continue
            pitch, roll = np.deg2rad([row["pose"]["pitch_deg"], row["pose"]["roll_deg"]])
            vertical = rays[row["lens"]] @ [
                -np.sin(pitch),
                np.cos(pitch) * np.sin(roll),
                np.cos(pitch) * np.cos(roll),
            ]
            delta = np.abs(ranges[i] - true_ranges[i])
            for c in range(1, 5):
                valid = (truth == c) & (true_ranges[i] <= 40)
                errors[c] += [delta[valid].sum(), (delta * np.abs(vertical))[valid].sum(), valid.sum()]
            for j, (lo, hi) in enumerate([(0, 8), (8, 16), (16, 40)]):
                mask = (truth == 3) & (true_ranges[i] >= lo) & (true_ranges[i] < hi)
                bins[j] += [np.count_nonzero(mask & (pred == 3)), mask.sum()]
            if condition not in samples or len(np.unique(truth)) > samples[condition][0]:
                rgb = (x[i].permute(1, 2, 0).numpy() * 255).astype(np.uint8)
                samples[condition] = (
                    len(np.unique(truth)),
                    [
                        rgb,
                        PALETTE[truth],
                        np.where((pred > 0)[:, :, None], 0.6 * PALETTE[pred] + 0.4 * rgb, rgb).astype(
                            np.uint8
                        ),
                    ],
                )

    def score(matrix):
        tp = matrix.diagonal()
        union = matrix.sum(0) + matrix.sum(1) - tp
        iou = tp / np.maximum(union, 1)
        return dict(
            iou=dict(zip(CLASSES, iou.tolist())),
            foreground_miou=float(iou[1:].mean()),
            truth_pixels=dict(zip(CLASSES, matrix.sum(1).tolist())),
            confusion=matrix.tolist(),
        )

    result = score(matrices.sum(0))
    result["conditions"] = {c: score(m) for c, m in zip(CONDITIONS, matrices)}
    result["depth_mae_m"] = distance_sum / max(1, distance_pixels)
    if gallery is not None:
        totals = errors.sum(0)
        result.update(
            depth_mae_m=totals[0] / totals[2],
            height_mae_m=totals[1] / totals[2],
            range_by_class={
                c: dict(range_mae_m=e[0] / max(e[2], 1), height_mae_m=e[1] / max(e[2], 1), pixels=int(e[2]))
                for c, e in zip(CLASSES[1:], errors[1:])
            },
            bird_pixel_recall={
                k: dict(recall=a / max(b, 1), pixels=int(b))
                for k, (a, b) in zip(["0–8 m", "8–16 m", "16–40 m"], bins)
            },
        )
        sheet = Image.new("RGB", (768, 794), (26, 32, 39))
        draw = ImageDraw.Draw(sheet)
        for i, label in enumerate(["Camera RGB", "Ground truth", "Model prediction"]):
            draw.text((i * 256 + 5, 6), label, fill="white")
        for j, (_, images) in samples.items():
            for i, img in enumerate(images):
                sheet.paste(Image.fromarray(img).resize((256, 256)), (i * 256, 26 + j * 256))
        sheet.save(gallery)
    return result


def train_metric(directory, records, run, epochs, size, seed, progress):
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    torch.set_num_threads(3)
    device = "cuda" if torch.cuda.is_available() else "cpu"
    loaders = {
        s: DataLoader(MetricFrames(directory, records, s), batch_size=12, shuffle=s == "train")
        for s in ("train", "val", "test")
    }
    model = MetricCameraNet()
    # Reuse a semantic checkpoint only when its three layout sets are disjoint from this evaluation.
    registry = ROOT / "data/workspace/models/drone_urban/active.json"
    if registry.is_file():
        info = json.loads(registry.read_text(encoding="utf-8"))
        previous = run.parent / info["run_id"]
        prior = json.loads((previous / "evaluation.json").read_text(encoding="utf-8"))
        old = set().union(*prior["layouts"].values())
        test = {r["layout"] for r in records if r["split"] != "train"}
        if not old.intersection(test):
            weights = torch.load(previous / "best.pt", map_location="cpu", weights_only=True)
            last = model.output.state_dict()
            for key in ("weight", "bias"):
                last[key][:5] = weights["output." + key][:5]
                weights["output." + key] = last[key]
            model.load_state_dict(weights)
    model.to(device)
    opt = torch.optim.AdamW(model.parameters(), lr=0.0009)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, epochs, eta_min=0.00008)
    weights = torch.tensor([0.24, 2.6, 2.4, 6.0, 1.1], device=device)
    history = []
    best = -float("inf")
    selected_iou = 0
    for ep in range(1, epochs + 1):
        model.train()
        total = 0
        for x, y, z, _ in loaders["train"]:
            x, y, z = x.to(device), y.to(device), z.to(device)
            logits, d = model(x)
            probs = logits.softmax(1)
            one = F.one_hot(y, 5).permute(0, 3, 1, 2)
            dice = (2 * (probs * one).sum((0, 2, 3)) + 1) / ((probs + one).sum((0, 2, 3)) + 1)
            distance = F.smooth_l1_loss(d[:, 0], z, reduction="none", beta=0.035)
            per_class = (one * distance[:, None]).sum((0, 2, 3)) / one.sum((0, 2, 3)).clamp(min=1)
            loss = (
                F.cross_entropy(logits, y, weight=weights)
                + 0.65 * (1 - dice[1:].mean())
                + 3 * per_class.mean()
            )
            opt.zero_grad(set_to_none=True)
            loss.backward()
            opt.step()
            total += loss.item() * len(x)
        sched.step()
        validation = evaluate(model, loaders["val"], device)
        val = validation["foreground_miou"]
        quality = val - 0.05 * math.log1p(validation["depth_mae_m"])
        row = dict(
            epoch=ep,
            loss=total / len(loaders["train"].dataset),
            val_miou=val,
            val_depth_mae_m=validation["depth_mae_m"],
        )
        progress(row, device)
        history.append(row)
        if quality > best:
            best = quality
            selected_iou = val
            torch.save(model.state_dict(), run / "best.pt")
    model.load_state_dict(torch.load(run / "best.pt", map_location=device, weights_only=True))
    model.eval()
    test = evaluate(model, loaders["test"], device, run / "comparison.jpg")
    model.cpu()
    probe = loaders["test"].dataset[0][0][None]
    torch.onnx.export(
        model,
        probe,
        str(run / "model.onnx"),
        opset_version=17,
        input_names=["rgb"],
        output_names=["logits", "log_range_129"],
    )
    import onnxruntime as ort

    engine = ort.InferenceSession(str(run / "model.onnx"), providers=["CPUExecutionProvider"])
    outputs = engine.run(None, {"rgb": probe.numpy()})
    with torch.no_grad():
        ref = model(probe)
    for a, b in zip(ref, outputs):
        np.testing.assert_allclose(a.numpy(), b, atol=0.0003, rtol=0.0001)
    return dict(
        test=test,
        history=history,
        best_validation_miou=selected_iou,
        validation_quality=best,
        truth_revision=2,
        device=device,
        onnx_max_error=max(float(np.abs(a.numpy() - b).max()) for a, b in zip(ref, outputs)),
    )
