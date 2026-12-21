"""What is on the ground under the drone (인지 정보), and where that layout lies on the map (관계): the second way of
placing a view for the visual position fix, beside the learned matcher (matcher.py).

1. A small segmentation network reads the down lens's north-up ground view and says, pixel by pixel, which of the
   vector map's layers is there (roads, walks, parking, kerbs, dividers, marks, green, water, buildings, trees;
   semantic_map.LAYERS). It learns from the recorded flights, the truth being the vector map's own layers at the
   drone's true place, and from pseudo views of the whole campus (the aerial photograph, cut to a lens's footprint).
2. The layout it sees is laid over the vector map around where the drone thinks it is and scored at every offset
   (normalised cross-correlation of the layers, weighted by how common each is): where the kerbs, marks, trees and
   the shore line up with the map's. A softmax of the scores is the likelihood the particle filter takes.

    python -m intelligence.training.drone_urban.visual_fix.perceive train <data folder> <out folder> [--steps 6000]
    python -m intelligence.training.drone_urban.visual_fix.perceive evaluate <data folder> <checkpoint>
"""
import argparse
import json
import math
import time
from pathlib import Path

import numpy as np
import torch
from torch import nn
import torch.nn.functional as F

from . import matcher as mm
from .semantic_map import LAYERS


class Segmenter(nn.Module):
    """A small U-Net: (B, 4, s, s) ground view and mask in 0..1 to (B, layers, s, s) logits."""

    def __init__(self, layers=len(LAYERS), width=32):
        super().__init__()
        self.definition = dict(layers=layers, width=width)
        c = width
        self.d1 = nn.Sequential(mm.block(4, c), mm.block(c, c))
        self.d2 = nn.Sequential(mm.block(c, 2 * c, 2), mm.Residual(2 * c))
        self.d3 = nn.Sequential(mm.block(2 * c, 4 * c, 2), mm.Residual(4 * c), mm.Residual(4 * c, 2))
        self.d4 = nn.Sequential(mm.block(4 * c, 4 * c, 2), mm.Residual(4 * c, 2), mm.Residual(4 * c, 4))
        self.u3 = mm.block(8 * c, 4 * c)
        self.u2 = mm.block(6 * c, 2 * c)
        self.u1 = mm.block(3 * c, c)
        self.out = nn.Conv2d(c, layers, 1)

    def forward(self, x):
        a = self.d1(x)
        b = self.d2(a)
        c = self.d3(b)
        d = self.d4(c)
        up = lambda t, ref: F.interpolate(t, size=ref.shape[-2:], mode="bilinear", align_corners=False)
        c = self.u3(torch.cat([up(d, c), c], 1))
        b = self.u2(torch.cat([up(c, b), b], 1))
        a = self.u1(torch.cat([up(b, a), a], 1))
        return self.out(a)


def labelled_batch(material, index, rng, train=True, pseudo=.5):
    """Views (B, 4, s, s), their true layers (B, L, s, s) in 0..1 and masks (B, 1, s, s)."""
    s = material.views.shape[1]
    views, labels = [], []
    for i in index:
        made = material.pseudo_view(rng) if train and rng.random() < pseudo else None
        if made is not None:
            view, x, y = made
        else:
            view = np.asarray(material.views[i])
            x, y = material.pixel(i)
        x0, y0 = int(round(x - (s - 1) / 2)), int(round(y - (s - 1) / 2))
        truth = np.zeros((s, s, len(LAYERS)), np.uint8)
        h, w = material.layers.shape[:2]
        a0, b0, a1, b1 = max(0, x0), max(0, y0), min(w, x0 + s), min(h, y0 + s)
        if a1 > a0 and b1 > b0:
            truth[b0 - y0:b1 - y0, a0 - x0:a1 - x0] = material.layers[b0:b1, a0:a1]
        v = mm.spoil(view, rng) if train else np.concatenate([view[..., :3] / 255., (view[..., 3:] > 127)], 2).astype(np.float32)
        views.append(v.transpose(2, 0, 1))
        labels.append(truth.transpose(2, 0, 1))
    views = torch.from_numpy(np.stack(views))
    return views, torch.from_numpy(np.stack(labels)).float() / 255, views[:, 3:4]


def train(args):
    torch.manual_seed(0)
    material = mm.Material(args.data, "layers", args.holdout_north)
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    device = "cuda"
    model = Segmenter().to(device)
    opt = torch.optim.AdamW(model.parameters(), lr=args.rate, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=args.rate, total_steps=args.steps, pct_start=.05)
    # Rare layers (kerbs, marks, dividers, trees) count for more, or the network learns to say "road" everywhere.
    share = material.layers[::8, ::8].reshape(-1, len(LAYERS)).astype(np.float32).mean(0) / 255
    weight = torch.tensor(np.clip(share.max() / np.maximum(share, 1e-4), 1, 30) ** .5, dtype=torch.float32, device=device)
    settings = dict(vars(args), weight=weight.tolist(), layers=LAYERS)
    (out / "settings.json").write_text(json.dumps(settings, indent=1) + "\n", encoding="utf8")
    import threading, queue
    batches = queue.Queue(maxsize=6)

    def fill(seed):
        local = np.random.default_rng(seed)
        while True:
            batches.put(labelled_batch(material, local.choice(material.train_index, args.batch), local, pseudo=args.pseudo))
    for k in range(args.loaders):
        threading.Thread(target=fill, args=(500 + k,), daemon=True).start()
    began, recent = time.time(), []
    with (out / "log.jsonl").open("a", encoding="utf8") as log:
        for step in range(1, args.steps + 1):
            views, labels, mask = (t.to(device) for t in batches.get())
            logits = model(views)
            loss = (F.binary_cross_entropy_with_logits(logits, labels, reduction="none") * weight[None, :, None, None] * mask).sum() / mask.sum().clamp_min(1) / len(LAYERS)
            opt.zero_grad(set_to_none=True)
            loss.backward()
            opt.step()
            sched.step()
            recent.append(float(loss))
            if step % 100 == 0:
                row = dict(step=step, loss=float(np.mean(recent)), steps_per_s=step / (time.time() - began))
                log.write(json.dumps(row) + "\n")
                log.flush()
                recent = []
                if step % 1000 == 0:
                    print(json.dumps(row), flush=True)
            if step % 2000 == 0 or step == args.steps:
                torch.save(dict(model=model.state_dict(), definition=model.definition, settings=settings, step=step), out / "checkpoint.pt")
    print(json.dumps(evaluate_model(model, material, device)), flush=True)


@torch.no_grad()
def evaluate_model(model, material, device, count=800, seed=3):
    """Intersection over union of each layer on test views (where the lens saw)."""
    model.eval()
    rng = np.random.default_rng(seed)
    index = rng.choice(material.test_index, min(count, len(material.test_index)), replace=False)
    inter, union = np.zeros(len(LAYERS)), np.zeros(len(LAYERS))
    for start in range(0, len(index), 32):
        views, labels, mask = labelled_batch(material, index[start:start + 32], rng, train=False)
        pred = (torch.sigmoid(model(views.to(device))).cpu() > .5).float() * mask
        truth = (labels > .5).float() * mask
        inter += (pred * truth).sum((0, 2, 3)).numpy()
        union += ((pred + truth) > 0).float().sum((0, 2, 3)).numpy()
    model.train()
    return {name: round(float(i / max(u, 1)), 3) for name, i, u in zip(LAYERS, inter, union)}


def load(checkpoint, device="cuda"):
    saved = torch.load(checkpoint, map_location=device)
    model = Segmenter(**saved["definition"]).to(device).eval()
    model.load_state_dict(saved["model"])
    return model, saved


class LayoutFix:
    """The likelihood over a window around a prior from what the segmenter sees, laid over the vector map."""

    # Weighed softly and never moving the filter by itself (localize.weigh): the layout of a road looks much the
    # same all along it.
    strong, reseeds = False, False

    def __init__(self, material, segmenter, weights, reach_m=40., device="cuda", sharpness=8.):
        self.material, self.model, self.device, self.sharpness = material, segmenter, device, sharpness
        self.weight = torch.tensor(weights, dtype=torch.float32, device=device).view(1, -1, 1, 1)
        reach = reach_m / material.metres
        self.view_size = material.views.shape[1]
        self.window = int(self.view_size + 2 * math.ceil(reach / mm.STRIDE) * mm.STRIDE)

    @torch.no_grad()
    def likelihood(self, view, prior):
        m = self.material
        x, y = m.frame.pixel(*prior) - m.origin
        wx, wy = int(np.floor(x - self.window / 2)), int(np.floor(y - self.window / 2))
        h, w = m.layers.shape[:2]
        win = np.zeros((self.window, self.window, len(LAYERS)), np.uint8)
        a0, b0, a1, b1 = max(0, wx), max(0, wy), min(w, wx + self.window), min(h, wy + self.window)
        if a1 > a0 and b1 > b0:
            win[b0 - wy:b1 - wy, a0 - wx:a1 - wx] = m.layers[b0:b1, a0:a1]
        v = np.concatenate([view[..., :3] / 255., (view[..., 3:] > 127)], 2).astype(np.float32).transpose(2, 0, 1)
        v = torch.from_numpy(v)[None].to(self.device)
        seen = torch.sigmoid(self.model(v)) * v[:, 3:4]
        mapped = torch.from_numpy(np.ascontiguousarray(win.transpose(2, 0, 1)))[None].to(self.device).float() / 255
        # At the matcher's stride: average-pool both by 4, centre each layer of the seen layout, weigh rare layers up.
        seen = F.avg_pool2d(seen, mm.STRIDE)
        mask = F.avg_pool2d(v[:, 3:4], mm.STRIDE)
        mapped = F.avg_pool2d(mapped, mm.STRIDE)
        mean = (seen * mask).sum((2, 3), keepdim=True) / mask.sum((2, 3), keepdim=True).clamp_min(1e-3)
        kernel = (seen - mean) * mask * self.weight
        kernel = kernel / kernel.flatten(1).norm(dim=1).clamp_min(1e-6).view(-1, 1, 1, 1)
        scores = F.conv2d(mapped, kernel)[0, 0]
        local = F.avg_pool2d(mapped.pow(2).sum(1, keepdim=True), kernel.shape[-1], stride=1)[0, 0].sqrt().clamp_min(1e-3)
        scores = scores / local
        p = torch.softmax(scores.reshape(-1) * self.sharpness, 0).reshape(scores.shape).cpu().numpy()
        cells = np.arange(p.shape[0]) * mm.STRIDE + (self.view_size - 1) / 2
        cx, cy = np.meshgrid(wx + cells, wy + cells)
        site = m.frame.site(cx + m.origin[0], cy + m.origin[1])
        return p, site[..., 0], site[..., 1]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    t = sub.add_parser("train")
    t.add_argument("data")
    t.add_argument("out")
    t.add_argument("--steps", type=int, default=6000)
    t.add_argument("--batch", type=int, default=16)
    t.add_argument("--rate", type=float, default=2e-3)
    t.add_argument("--pseudo", type=float, default=.5)
    t.add_argument("--loaders", type=int, default=4)
    t.add_argument("--holdout-north", type=float)
    e = sub.add_parser("evaluate")
    e.add_argument("data")
    e.add_argument("checkpoint")
    args = parser.parse_args()
    if args.command == "train":
        train(args)
    else:
        model, saved = load(args.checkpoint)
        material = mm.Material(args.data, "layers", saved["settings"].get("holdout_north"))
        print(json.dumps(evaluate_model(model, material, "cuda")))
