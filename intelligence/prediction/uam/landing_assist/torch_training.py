"""Trains the two deck-wide networks (``bev_net.py``) with torch and writes them out as plain arrays.

Run as a script by an interpreter that has torch (the web environment does not; ``learning.py`` looks
for one under data/workspace/environment and starts this in it):

    python torch_training.py --data <dataset folder> --out <model folder> --bev-epochs 14 --flow-epochs 30

The dataset folder holds one ``.npz`` an approach (written by ``solutions.aam.flight_simulation.landing_assist.dataset``)
and ``split.json`` naming which are held back. Progress goes to stdout as one JSON object a line.
The file imports nothing of the repository but ``bev_net.py``, by path, to check at the end that its
numpy forward gives what torch gives for the trained weights.
"""
from __future__ import annotations

import argparse
import copy
import importlib.util
import json
import math
import sys
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("bev_net", HERE / "bev_net.py")
bev_net = importlib.util.module_from_spec(spec)
sys.modules["bev_net"] = bev_net
spec.loader.exec_module(bev_net)

GRID = bev_net.GRID
MEASURED, FRESH, SEEN = 1, 2, 4
F_RETURNS, F_PERSISTENCE, F_ELEVATED, F_VEHICLE_HEIGHT, F_VEHICLE_DISTANCE, F_AGE = 0, 2, 3, 13, 14, 15


def say(**row):
    print(json.dumps(row, ensure_ascii=False), flush=True)


# ---- data
class Frames:
    """Every gathered frame of a set of approaches, on the training device."""

    def __init__(self, files, device):
        parts = {k: [] for k in ("features", "masks", "label_occ", "label_class", "truth_height", "memory_height",
                                 "memory_probability")}
        static = None
        for path in files:
            with np.load(path) as data:
                for key in parts:
                    parts[key].append(data[key])
                if static is None:
                    static = {k: data[k] for k in ("known", "deck", "prior_height", "centers")}
        self.count = int(sum(len(p) for p in parts["masks"]))
        cat = lambda key: torch.from_numpy(np.concatenate(parts[key])).to(device)
        self.features = cat("features")                      # (n, cells, 18) half
        self.masks = cat("masks")
        self.label_occ = cat("label_occ")
        self.label_class = cat("label_class")
        self.truth_height = cat("truth_height")
        self.memory_height = cat("memory_height")
        self.memory_probability = cat("memory_probability")
        centers = static["centers"].astype(np.float32)
        self.known = torch.from_numpy(static["known"].astype(np.float32)).to(device)
        self.deck = torch.from_numpy(static["deck"].astype(np.float32)).to(device)
        self.prior = torch.from_numpy(static["prior_height"].astype(np.float32) / 50.).to(device)
        self.radial = torch.from_numpy(np.hypot(centers[:, 0], centers[:, 1]) / 32.).to(device)

    def statistics(self):
        """Mean and spread of each feature over the measured cells."""
        total = torch.zeros(self.features.shape[2], dtype=torch.float64, device=self.features.device)
        square = torch.zeros_like(total)
        count = 0
        for start in range(0, self.count, 256):
            f = self.features[start:start + 256].float()
            m = (self.masks[start:start + 256] & MEASURED) > 0
            picked = f[m].double()
            total += picked.sum(0); square += (picked * picked).sum(0); count += len(picked)
        mean = total / max(count, 1)
        scale = torch.sqrt(torch.clamp(square / max(count, 1) - mean * mean, min=0.))
        scale[scale < 1e-6] = 1.
        return mean.float(), scale.float()

    def image(self, planes):
        return torch.stack(planes, dim=1).reshape(planes[0].shape[0], len(planes), GRID, GRID)

    def bev_batch(self, index, mean, scale):
        f = self.features[index].float()
        masks = self.masks[index]
        measured, fresh, seen = (((masks & bit) > 0).float() for bit in (MEASURED, FRESH, SEEN))
        standard = (f - mean) / scale * measured[:, :, None]
        n = len(index)
        extra = [measured, fresh, seen, self.known.expand(n, -1), self.deck.expand(n, -1), self.radial.expand(n, -1),
                 f[:, :, F_VEHICLE_HEIGHT], f[:, :, F_VEHICLE_DISTANCE]]
        x = torch.cat([standard.permute(0, 2, 1), torch.stack(extra, dim=1)], dim=1).reshape(n, -1, GRID, GRID)
        occ = self.label_occ[index].float()
        cls = self.label_class[index].long()
        height = torch.clamp(self.truth_height[index].float() / 10., max=5.) / bev_net.HEIGHT_SCALE_M
        valid = measured * self.deck
        return x, occ, cls, height, valid

    def flow_batch(self, index):
        f = self.features[index].float()
        masks = self.masks[index]
        measured, fresh, seen = (((masks & bit) > 0).float() for bit in (MEASURED, FRESH, SEEN))
        n = len(index)
        planes = [self.memory_height[index].float() / 25., self.memory_probability[index].float() / 255.,
                  f[:, :, F_PERSISTENCE] * measured, f[:, :, F_ELEVATED] * measured, f[:, :, F_RETURNS] / 5. * measured,
                  measured, fresh, seen, f[:, :, F_AGE] / 2., self.prior.expand(n, -1), self.deck.expand(n, -1),
                  self.radial.expand(n, -1), f[:, :, F_VEHICLE_HEIGHT], f[:, :, F_VEHICLE_DISTANCE]]
        condition = self.image(planes)
        height = torch.clamp(self.truth_height[index].float() / 10., max=9.)
        target = 2. * height / (height + bev_net.HEIGHT_HALF_M) - 1.
        return condition, target.reshape(n, 1, GRID, GRID), fresh.reshape(n, 1, GRID, GRID)


# ---- the networks, layer for layer what bev_net.py runs
class Bev(nn.Module):
    def __init__(self):
        super().__init__()
        for name, cin, cout, k, stride in bev_net.BEV_LAYERS:
            setattr(self, name, nn.Conv2d(cin, cout, k, stride, k // 2))

    def forward(self, x):
        a = F.silu
        e1 = a(self.e1b(a(self.e1(x))))
        e2 = a(self.e2b(a(self.e2(e1))))
        e3 = a(self.e3b(a(self.e3(e2))))
        d2 = a(self.d2(a(self.d2r(torch.cat([F.interpolate(e3, scale_factor=2, mode="nearest"), e2], 1)))))
        d1 = a(self.d1(a(self.d1r(torch.cat([F.interpolate(d2, scale_factor=2, mode="nearest"), e1], 1)))))
        return self.occ(d1), self.cls(d1), self.hgt(d1)


class Flow(nn.Module):
    def __init__(self):
        super().__init__()
        for name, cin, cout, k, stride in bev_net.FLOW_LAYERS:
            setattr(self, name, nn.Conv2d(cin, cout, k, stride, k // 2))
        for name, channels in bev_net.FLOW_FILM:
            setattr(self, name, nn.Linear(2 * bev_net.TIME_FREQUENCIES, channels))

    def embedding(self, t):
        rates = (2. ** torch.arange(bev_net.TIME_FREQUENCIES, device=t.device, dtype=torch.float32)) * math.pi
        angles = t[:, None] * rates[None, :]
        return torch.cat([torch.sin(angles), torch.cos(angles)], dim=1)

    def forward(self, x, t, condition):
        a = F.silu
        emb = self.embedding(t)
        tplane = t[:, None, None, None].expand(-1, 1, GRID, GRID)
        inp = torch.cat([x, condition, tplane], dim=1)
        s1 = a(self.s1(inp))
        s1 = a(self.s1b(s1) + self.f1(emb)[:, :, None, None])
        s2 = a(self.s2(s1))
        s2 = a(self.s2b(s2) + self.f2(emb)[:, :, None, None])
        u1 = a(self.u1(a(self.u1r(torch.cat([F.interpolate(s2, scale_factor=2, mode="nearest"), s1], 1)))))
        u0 = a(self.u0(a(self.u0r(torch.cat([F.interpolate(u1, scale_factor=2, mode="nearest"), inp], 1)))))
        return self.out(u0)


def arrays(module):
    out = {}
    for name, layer in module.named_children():
        out[name + ".w"] = layer.weight.detach().cpu().numpy().astype(np.float32)
        out[name + ".b"] = layer.bias.detach().cpu().numpy().astype(np.float32)
    return out


def flip(tensors):
    """The deck seen in a mirror (left for right), for half of the batches."""
    return [t.flip(-2) if t.dim() == 4 else t for t in tensors]


def counts(probability, truth, valid):
    predicted = (probability >= .5) & (valid > 0)
    truth = (truth > .5) & (valid > 0)
    tp = int((predicted & truth).sum()); fp = int((predicted & ~truth).sum()); fn = int((~predicted & truth).sum())
    tn = int(((valid > 0) & ~predicted & ~truth).sum())
    return tp, fp, fn, tn


def rates(tp, fp, fn, tn):
    precision = tp / max(tp + fp, 1); recall = tp / max(tp + fn, 1)
    return {"precision": precision, "recall": recall, "f1": 2 * precision * recall / max(precision + recall, 1e-9),
            "false_alarm": fp / max(fp + tn, 1)}


def schedule(optimiser, step, steps, peak):
    warm = min(200, steps // 10)
    rate = peak * (step + 1) / warm if step < warm else peak * .5 * (1 + math.cos(math.pi * (step - warm) / max(steps - warm, 1)))
    for group in optimiser.param_groups:
        group["lr"] = rate


def train_bev(train, held, epochs, device, seed):
    torch.manual_seed(seed)
    net = Bev().to(device)
    mean, scale = train.statistics()
    optimiser = torch.optim.AdamW(net.parameters(), lr=2e-3, weight_decay=1e-4)
    batch = 48
    steps, step = epochs * math.ceil(train.count / batch), 0
    grid = lambda t: t.reshape(-1, 1, GRID, GRID)
    for epoch in range(epochs):
        net.train()
        order = torch.randperm(train.count, device=device)
        total, seen = 0., 0
        for start in range(0, train.count, batch):
            index = order[start:start + batch]
            x, occ, cls, height, valid = train.bev_batch(index, mean, scale)
            x, occ_g, cls_g, height_g, valid_g = x, grid(occ), cls.reshape(-1, GRID, GRID), grid(height), grid(valid)
            if torch.rand(()) < .5:
                x, occ_g, height_g, valid_g = flip([x, occ_g, height_g, valid_g]); cls_g = cls_g.flip(-2)
            schedule(optimiser, step, steps, 2e-3); step += 1
            out_occ, out_cls, out_hgt = net(x)
            weight = valid_g * (1. + 2. * occ_g)
            loss_occ = (F.binary_cross_entropy_with_logits(out_occ, occ_g, reduction="none") * weight).sum() / weight.sum().clamp(min=1.)
            there = (valid_g[:, 0] > 0) & (occ_g[:, 0] > .5) & (cls_g >= 0)
            if there.any():
                loss_cls = F.cross_entropy(out_cls.permute(0, 2, 3, 1)[there], cls_g[there])
                loss_hgt = F.l1_loss(out_hgt[:, 0][there], height_g[:, 0][there])
            else:
                loss_cls = loss_hgt = out_occ.sum() * 0.
            loss = loss_occ + .3 * loss_cls + .3 * loss_hgt
            optimiser.zero_grad(set_to_none=True); loss.backward()
            nn.utils.clip_grad_norm_(net.parameters(), 2.); optimiser.step()
            total += float(loss) * len(index); seen += len(index)
        row = {"stage": "bev", "epoch": epoch + 1, "epochs": epochs, "train_loss": total / max(seen, 1)}
        row.update(evaluate_bev(net, held, mean, scale))
        say(**row)
    return net, mean, scale


@torch.no_grad()
def evaluate_bev(net, held, mean, scale):
    net.eval()
    tally = np.zeros(4, np.int64)
    loss, weight_sum, right, labelled = 0., 0., 0, 0
    for start in range(0, held.count, 128):
        index = torch.arange(start, min(start + 128, held.count), device=held.features.device)
        x, occ, cls, _, valid = held.bev_batch(index, mean, scale)
        out_occ, out_cls, _ = net(x)
        occ_g, valid_g = occ.reshape(-1, 1, GRID, GRID), valid.reshape(-1, 1, GRID, GRID)
        loss += float((F.binary_cross_entropy_with_logits(out_occ, occ_g, reduction="none") * valid_g).sum())
        weight_sum += float(valid_g.sum())
        tally += np.array(counts(torch.sigmoid(out_occ), occ_g, valid_g))
        cls_g = cls.reshape(-1, GRID, GRID)
        there = (valid_g[:, 0] > 0) & (occ_g[:, 0] > .5) & (cls_g >= 0)
        if there.any():
            right += int((out_cls.argmax(1)[there] == cls_g[there]).sum()); labelled += int(there.sum())
    r = rates(*tally)
    return {"held_loss": loss / max(weight_sum, 1.), "held_f1": r["f1"], "held_recall": r["recall"],
            "held_false_alarm": r["false_alarm"], "held_class_accuracy": right / max(labelled, 1)}


def train_flow(train, held, epochs, device, seed):
    torch.manual_seed(seed + 1)
    net = Flow().to(device)
    optimiser = torch.optim.AdamW(net.parameters(), lr=1.5e-3, weight_decay=1e-5)
    batch = 64
    steps, step = epochs * math.ceil(train.count / batch), 0
    for epoch in range(epochs):
        net.train()
        order = torch.randperm(train.count, device=device)
        total, seen = 0., 0
        for start in range(0, train.count, batch):
            index = order[start:start + batch]
            condition, target, _ = train.flow_batch(index)
            if torch.rand(()) < .5:
                condition, target = flip([condition, target])
            schedule(optimiser, step, steps, 1.5e-3); step += 1
            loss = flow_loss(net, condition, target, train.deck)
            optimiser.zero_grad(set_to_none=True); loss.backward()
            nn.utils.clip_grad_norm_(net.parameters(), 2.); optimiser.step()
            total += float(loss) * len(index); seen += len(index)
        row = {"stage": "flow", "epoch": epoch + 1, "epochs": epochs, "train_loss": total / max(seen, 1)}
        row.update(evaluate_flow(net, held, quick=epoch + 1 < epochs))
        say(**row)
    return net


def flow_loss(net, condition, target, deck):
    n = len(target)
    noise = torch.randn_like(target)
    t = torch.rand(n, device=target.device)
    x = (1 - t)[:, None, None, None] * noise + t[:, None, None, None] * target
    predicted = net(x, t, condition)
    # Things are a few cells among thousands of empty ones and count a little more; the void off the deck less.
    # Only a little: a loss that favours "something there" teaches the model to draw things it has no reason to.
    weight = (.25 + .75 * deck.reshape(1, 1, GRID, GRID)) * (1. + 1. * (target > -.9).float())
    return ((predicted - (target - noise)) ** 2 * weight).sum() / weight.sum()


@torch.no_grad()
def sample(net, condition, steps=4, generator=None):
    x = torch.randn(len(condition), 1, GRID, GRID, device=condition.device, generator=generator)
    for k in range(steps):
        t = torch.full((len(condition),), k / steps, device=condition.device)
        x = x + net(x, t, condition) / steps
    code = torch.clamp(x, -1., bev_net.CODE_MAX)
    return bev_net.HEIGHT_HALF_M * (1. + code) / (1. - code)


@torch.no_grad()
def evaluate_flow(net, held, quick=True):
    """Held flow loss, and how well one draw fills the cells that are not fresh (against the truth)."""
    net.eval()
    generator = torch.Generator(device=held.features.device); generator.manual_seed(7)
    loss, batches = 0., 0
    tally = np.zeros(4, np.int64)
    stride = max(1, held.count // (600 if quick else 2400))
    index_all = torch.arange(0, held.count, stride, device=held.features.device)
    for start in range(0, len(index_all), 128):
        index = index_all[start:start + 128]
        condition, target, fresh = held.flow_batch(index)
        loss += float(flow_loss(net, condition, target, held.deck)); batches += 1
        drawn = sample(net, condition, generator=generator)
        truth = bev_net.HEIGHT_HALF_M * (1. + target) / (1. - target)
        blind = (1. - fresh) * held.deck.reshape(1, 1, GRID, GRID)
        tally += np.array(counts((drawn > bev_net.OCCUPIED_M).float(), (truth > bev_net.OCCUPIED_M).float(), blind))
    tp, fp, fn, tn = tally
    r = rates(tp, fp, fn, tn)
    return {"held_loss": loss / max(batches, 1), "held_blind_iou": tp / max(tp + fp + fn, 1),
            "held_blind_recall": r["recall"], "held_blind_precision": r["precision"]}


def parity(bev, mean, scale, flow, held):
    """The largest difference between torch and the numpy forward of bev_net.py, on held frames.

    Both on the CPU: that is where the server runs the numpy forward. (On random inputs far from any real
    frame the graphics card's own arithmetic differs from the CPU's by more than the two forwards do.)
    """
    cpu = torch.device("cpu")
    index = torch.arange(0, held.count, max(1, held.count // 6), device=held.features.device)[:6]
    x, *_ = held.bev_batch(index, mean, scale)
    x = x.to(cpu)
    with torch.no_grad():
        want = [o.numpy() for o in copy.deepcopy(bev).to(cpu)(x)]
    got = bev_net.BevNet(arrays(bev), mean.cpu().numpy(), scale.cpu().numpy()).forward(x.numpy())
    bev_diff = max(float(np.abs(a - b).max()) for a, b in zip(want, got))
    condition, target, _ = held.flow_batch(index)
    condition, target = condition.to(cpu), target.to(cpu)
    noise = torch.randn(target.shape, generator=torch.Generator().manual_seed(1))
    xt, t = .5 * noise + .5 * target, torch.full((len(index),), .5)
    with torch.no_grad():
        want = copy.deepcopy(flow).to(cpu)(xt, t, condition).numpy()
    net = bev_net.SceneFlow(arrays(flow))
    got = np.concatenate([net.velocity(xt[k:k + 1].numpy(), np.array([.5], np.float32), condition[k:k + 1].numpy())
                          for k in range(len(index))])
    return {"bev": bev_diff, "flow": float(np.abs(want - got).max())}


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--bev-epochs", type=int, default=14)
    parser.add_argument("--flow-epochs", type=int, default=30)
    parser.add_argument("--seed", type=int, default=1)
    args = parser.parse_args(argv)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    split = json.loads((args.data / "split.json").read_text(encoding="utf-8"))
    started = time.perf_counter()
    train = Frames([args.data / name for name in split["train"]], device)
    held = Frames([args.data / name for name in split["held"]], device)
    say(stage="loaded", device=str(device), name=torch.cuda.get_device_name(0) if device.type == "cuda" else "cpu",
        train_frames=train.count, held_frames=held.count, seconds=round(time.perf_counter() - started, 1))
    bev, mean, scale = train_bev(train, held, args.bev_epochs, device, args.seed)
    flow = train_flow(train, held, args.flow_epochs, device, args.seed)
    args.out.mkdir(parents=True, exist_ok=True)
    bev_net.save(args.out / "bev_net.npz", arrays(bev), mean=mean.cpu().numpy(), scale=scale.cpu().numpy())
    bev_net.save(args.out / "scene_flow.npz", arrays(flow))
    say(stage="done", parity=parity(bev, mean, scale, flow, held), device=str(device),
        bev=evaluate_bev(bev, held, mean, scale), flow=evaluate_flow(flow, held, quick=False),
        train_frames=train.count, held_frames=held.count, seconds=round(time.perf_counter() - started, 1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
