"""Where on the map is the ground the down lens sees? A learned matcher for the visual position fix.

Two small encoders turn the camera's north-up ground view (dataset.py, RGB and the mask of what the lens saw) and a
window of the map around where the drone thinks it is into features at a quarter of the map's resolution; the camera's
features, slid over the map's, score every offset in the window (a correlation, as template matching does), and a
softmax of the scores is the likelihood of each position. The map is either the aerial photograph (`photo`) or the
vector map's layers (`layers`: roads, walks, kerbs, marks, the lake, buildings, trees; semantic_map.py), the
structure a drone can carry when the photograph would look nothing like what it sees (another season, another light).

Learning: the window's centre is put up to `--reach` metres from the truth at random, and the camera's view is
spoiled as a real camera's would be against an old map: its heading turned by a few degrees, its scale by a few per
cent (altitude), its light and colour changed, blurred, noised, and parts of it hidden (the road users, the shadows
the map does not have). The loss is the cross entropy of the score map against a small Gaussian at the true offset.

    python -m intelligence.training.drone_urban.visual_fix.matcher train <data folder> <out folder> --map photo|layers [--steps 20000]
    python -m intelligence.training.drone_urban.visual_fix.matcher evaluate <data folder> <checkpoint> [--reach 40]
"""
import argparse
import json
import math
import time
from pathlib import Path

import cv2
import numpy as np
import torch
from torch import nn
import torch.nn.functional as F

from .record_flights import MARGIN, UNSEEN, in_box

STRIDE = 4


def block(cin, cout, stride=1):
    return nn.Sequential(nn.Conv2d(cin, cout, 3, stride, 1, bias=False), nn.BatchNorm2d(cout), nn.ReLU(inplace=True))


class Residual(nn.Module):
    def __init__(self, width, dilation=1):
        super().__init__()
        self.body = nn.Sequential(nn.Conv2d(width, width, 3, 1, dilation, dilation, bias=False), nn.BatchNorm2d(width),
                                  nn.ReLU(inplace=True), nn.Conv2d(width, width, 3, 1, dilation, dilation, bias=False),
                                  nn.BatchNorm2d(width))

    def forward(self, x):
        return F.relu(x + self.body(x))


class Encoder(nn.Module):
    """Features at a quarter of the input's resolution, unit length at every position."""

    def __init__(self, channels, width=96, out=64):
        super().__init__()
        self.net = nn.Sequential(block(channels, 32), block(32, 48, 2), Residual(48), block(48, width, 2),
                                 Residual(width), Residual(width, 2), Residual(width, 4), Residual(width),
                                 nn.Conv2d(width, out, 1))

    def forward(self, x):
        return F.normalize(self.net(x), dim=1)


class Matcher(nn.Module):
    def __init__(self, map_channels, out=64):
        super().__init__()
        self.definition = dict(map_channels=map_channels, out=out)
        self.camera = Encoder(4, out=out)
        self.map = Encoder(map_channels, out=out)
        self.log_scale = nn.Parameter(torch.tensor(math.log(10.)))

    def forward(self, view, window):
        """view (B, 4, s, s) in 0..1 with the mask last; window (B, C, S, S) in 0..1. Scores (B, P, P) of the view's
        top-left at every STRIDE-pixel step of the window, P = (S - s) / STRIDE + 1."""
        camera, ground = self.camera(view), self.map(window)
        seen = F.avg_pool2d(view[:, 3:4], STRIDE)
        camera = camera * seen / seen.sum((2, 3), keepdim=True).clamp_min(1.).sqrt()
        b, c, h, w = camera.shape
        scores = F.conv2d(ground.reshape(1, b * c, *ground.shape[2:]), camera, groups=b)
        return scores[0] * self.log_scale.exp()


# ---- learning material -------------------------------------------------------------------------------------------

class Material:
    """The views, poses and maps of dataset.py, and random spoiled pairs from them."""

    def __init__(self, folder, kind, holdout_north=None):
        folder = Path(folder)
        self.views = np.load(folder / "views.npy", mmap_mode="r")
        self.poses = np.load(folder / "poses.npy")
        self.frames = json.loads((folder / "frames.json").read_text(encoding="utf8"))
        self.info = json.loads((folder / "map.json").read_text(encoding="utf8"))
        self.kind = kind
        self.map = np.load(folder / ("map_photo.npy" if kind == "photo" else "map_layers.npy"), mmap_mode="r")
        # The photograph is also where views of the whole campus come from (pseudo views, below).
        self.photo = np.load(folder / "map_photo.npy", mmap_mode="r")
        self.layers = np.load(folder / "map_layers.npy", mmap_mode="r")
        self.holdout_north = holdout_north
        self.metres = self.info["metres"]
        from .geo import Frame
        self.frame = Frame(self.info["origin"])
        self.origin = np.array([self.info["x0"] * self.info["tile"], self.info["y0"] * self.info["tile"]])
        runs = self.frames["runs"]
        split = np.array([runs[int(i)]["split"] for i in self.poses[:, 7]])
        self.train_index = np.flatnonzero(split == "train")
        self.test_index = np.flatnonzero(split == "test")
        # Flights over a block of the campus no learning flight came near (record_flights.py UNSEEN).
        self.unseen_index = np.flatnonzero(split == "unseen")
        # Every learning flight weighs the same in a batch, however many exposures it has (the lakeside flights have
        # 1,300 each, the campus-wide ones 300, two and a half a second).
        counts = np.bincount(self.poses[self.train_index, 7].astype(int), minlength=len(runs))
        self.train_weight = 1. / counts[self.poses[self.train_index, 7].astype(int)]
        self.train_weight /= self.train_weight.sum()
        if holdout_north is not None:
            # A part of the course never learned from: every view north of it, of any flight, is for testing only.
            unseen = self.poses[:, 0] > holdout_north
            self.train_index = np.flatnonzero((split == "train") & ~unseen)
            self.test_index = np.flatnonzero(unseen)
            self.train_weight = np.full(len(self.train_index), 1. / len(self.train_index))

    def pixel(self, index):
        n, e = self.poses[index, 0], self.poses[index, 1]
        return self.frame.pixel(n, e) - self.origin

    def pseudo_view(self, rng, attempts=40):
        """A view of anywhere on the campus where the vector map has something (not only the one course the flights
        fly): the aerial photograph there, cut to the footprint of a random real view's lens, as (view s x s x 4 uint8,
        pixel x, y of its centre). Learning only the course, the matcher learned the course by heart and could not place
        a view of a part it had not seen (2026-12-13, the held-out north arm: 20 to 25 m off)."""
        s = self.views.shape[1]
        h, w = self.layers.shape[:2]
        for _ in range(attempts):
            x, y = rng.uniform(s, w - s), rng.uniform(s, h - s)
            site = self.frame.site(x + self.origin[0], y + self.origin[1])
            if self.holdout_north is not None and site[0] > self.holdout_north - 45:
                continue
            # Never the block no campus-wide learning flight comes near (record_flights.UNSEEN, with its margin): a
            # pseudo view there shows the matcher what that ground looks like on the map, and the unseen flights
            # would no longer test ground it never learned (2026-12-13: the morning's matchers drew pseudo views
            # there, and the afternoon's carried on from them).
            if in_box(site, UNSEEN, MARGIN):
                continue
            x0, y0 = int(round(x - (s - 1) / 2)), int(round(y - (s - 1) / 2))
            structure = np.asarray(self.layers[y0:y0 + s, x0:x0 + s]).max(2)
            if (structure > 127).mean() < .15:
                continue
            mask = np.asarray(self.views[rng.integers(len(self.views))])[..., 3]
            photo = np.asarray(self.photo[y0:y0 + s, x0:x0 + s])
            view = np.concatenate([photo * (mask[..., None] > 127), mask[..., None]], 2).astype(np.uint8)
            return view, x0 + (s - 1) / 2, y0 + (s - 1) / 2
        return None

    def window(self, x, y, size):
        """The map's size x size window with its top-left at integer pixel (x, y), channels first, 0..1."""
        h, w = self.map.shape[:2]
        out = np.zeros((size, size, self.map.shape[2]), np.uint8)
        x0, y0, x1, y1 = max(0, x), max(0, y), min(w, x + size), min(h, y + size)
        if x1 > x0 and y1 > y0:
            out[y0 - y:y1 - y, x0 - x:x1 - x] = self.map[y0:y1, x0:x1]
        return out


def spoil(view, rng, heading_deg=2.5, scale=.03):
    """A camera ground view (s x s x 4, uint8) as a worse camera against an older map would give it."""
    s = view.shape[0]
    angle = rng.normal(0, heading_deg)
    zoom = 1 + rng.uniform(-scale, scale)
    matrix = cv2.getRotationMatrix2D(((s - 1) / 2, (s - 1) / 2), angle, zoom)
    out = cv2.warpAffine(view, matrix, (s, s), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT)
    rgb, mask = out[..., :3].astype(np.float32) / 255, out[..., 3:4].astype(np.float32) / 255
    mask = (mask > .5).astype(np.float32)
    # Light and colour: exposure, contrast, saturation, a cast, gamma.
    gray = rgb.mean(2, keepdims=True)
    rgb = gray + (rgb - gray) * rng.uniform(.5, 1.5)
    rgb = (rgb - .5) * rng.uniform(.6, 1.4) + .5 + rng.uniform(-.15, .15)
    rgb = rgb * (1 + rng.uniform(-.12, .12, 3))
    rgb = np.clip(rgb, 0, 1) ** rng.uniform(.7, 1.4)
    if rng.random() < .5:
        rgb = cv2.GaussianBlur(rgb, (0, 0), rng.uniform(.3, 1.6))
    rgb = rgb + rng.normal(0, rng.uniform(0, .04), rgb.shape)
    # What the map does not have: blotches (cars, people, shadows).
    for _ in range(rng.integers(0, 6)):
        cx, cy = rng.uniform(0, s, 2)
        axes = (int(rng.uniform(3, 18)), int(rng.uniform(3, 10)))
        colour = rng.uniform(0, 1, 3) if rng.random() < .6 else np.full(3, rng.uniform(0, .25))
        blot = np.zeros((s, s), np.uint8)
        cv2.ellipse(blot, (int(cx), int(cy)), axes, rng.uniform(0, 180), 0, 360, 1, -1)
        rgb[blot > 0] = rgb[blot > 0] * rng.uniform(0, .5) + colour * rng.uniform(.5, 1)
    rgb = np.clip(rgb, 0, 1) * mask
    return np.concatenate([rgb, mask], 2).astype(np.float32)


def batch(material, index, rng, reach_px, window, train=True, pseudo=0., appearance=0.):
    """A batch of (views, map windows, true offsets). With `appearance`, that share of the learning views is first
    changed as a real camera on another day would see it (appearance.py, a strength drawn evenly)."""
    s = material.views.shape[1]
    views, windows, targets = [], [], []
    for i in index:
        made = material.pseudo_view(rng) if train and rng.random() < pseudo else None
        if made is not None:
            view, x, y = made
        else:
            view = np.asarray(material.views[i])
            x, y = material.pixel(i)
        if train and appearance and rng.random() < appearance:
            from .appearance import LEVELS, appearance_change
            level = list(LEVELS)[int(rng.integers(len(LEVELS)))]
            view = appearance_change(view, level, np.random.default_rng(rng.integers(1 << 31)),
                                     np.random.default_rng(rng.integers(1 << 31)))
        view = spoil(view, rng) if train else np.concatenate([view[..., :3] / 255., (view[..., 3:] > 127)], 2).astype(np.float32)
        offset = rng.uniform(-reach_px, reach_px, 2)
        # The window's top-left (integer) and where the view's top-left truly is in it.
        wx, wy = int(np.floor(x + offset[0] - window / 2)), int(np.floor(y + offset[1] - window / 2))
        tx, ty = x - (s - 1) / 2 - wx, y - (s - 1) / 2 - wy
        win = material.window(wx, wy, window)
        views.append(view.transpose(2, 0, 1))
        windows.append(np.ascontiguousarray(win.transpose(2, 0, 1)))
        targets.append((tx / STRIDE, ty / STRIDE))
    return (torch.from_numpy(np.stack(views)), torch.from_numpy(np.stack(windows)), torch.tensor(targets, dtype=torch.float32))


def to_device(windows, device, jitter=None):
    """The map windows (uint8, as batch() makes them) on the device in 0..1; with a generator `jitter`, each photograph
    window's contrast and brightness put a little off (the map photographed on another day)."""
    w = windows.to(device, non_blocking=True).float().div_(255)
    if jitter is not None:
        b = len(w)
        contrast = torch.from_numpy(jitter.uniform(.85, 1.15, (b, 1, 1, 1))).float().to(device)
        bright = torch.from_numpy(jitter.uniform(-.06, .06, (b, 1, 1, 1))).float().to(device)
        w = ((w - .5) * contrast + .5 + bright).clamp_(0, 1)
    return w


def target_map(targets, size, sigma=.8):
    """Gaussian targets (B, P, P) around each true (x, y) cell, summing to 1."""
    grid = torch.arange(size, dtype=torch.float32, device=targets.device)
    gx = torch.exp(-(grid[None] - targets[:, 0:1]) ** 2 / (2 * sigma ** 2))
    gy = torch.exp(-(grid[None] - targets[:, 1:2]) ** 2 / (2 * sigma ** 2))
    t = gy[:, :, None] * gx[:, None, :]
    return t / t.sum((1, 2), keepdim=True).clamp_min(1e-9)


def peak(scores):
    """Subcell (x, y) of each score map's peak: a quadratic fit around the best cell."""
    b, p, _ = scores.shape
    flat = scores.reshape(b, -1).argmax(1)
    y, x = flat // p, flat % p
    out = []
    for k in range(b):
        yy, xx = int(y[k]), int(x[k])
        s = scores[k]
        dx = dy = 0.
        if 0 < xx < p - 1:
            l, c, r = s[yy, xx - 1], s[yy, xx], s[yy, xx + 1]
            dx = float(.5 * (l - r) / (l - 2 * c + r)) if (l - 2 * c + r) < 0 else 0.
        if 0 < yy < p - 1:
            u, c, d = s[yy - 1, xx], s[yy, xx], s[yy + 1, xx]
            dy = float(.5 * (u - d) / (u - 2 * c + d)) if (u - 2 * c + d) < 0 else 0.
        out.append((xx + max(-.5, min(.5, dx)), yy + max(-.5, min(.5, dy))))
    return torch.tensor(out)


def train(args):
    torch.manual_seed(0)
    rng = np.random.default_rng(0)
    material = Material(args.data, args.map, args.holdout_north)
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    device = "cuda"
    model = Matcher(material.map.shape[2]).to(device)
    if args.init:
        model.load_state_dict(torch.load(args.init, map_location=device)["model"])
    opt = torch.optim.AdamW(model.parameters(), lr=args.rate, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=args.rate, total_steps=args.steps, pct_start=.05)
    scaler = torch.cuda.amp.GradScaler()
    reach = args.reach / material.metres
    window = int(material.views.shape[1] + 2 * math.ceil(reach / STRIDE) * STRIDE)
    settings = dict(vars(args), window=window, reach_px=reach, metres=material.metres, view=material.views.shape[1],
                    train_views=len(material.train_index), test_views=len(material.test_index),
                    unseen_views=len(material.unseen_index))
    (out / "settings.json").write_text(json.dumps(settings, indent=1) + "\n", encoding="utf8")
    print(json.dumps(settings), flush=True)
    import threading, queue
    batches = queue.Queue(maxsize=6)

    def fill(seed):
        local = np.random.default_rng(seed)
        while True:
            index = local.choice(material.train_index, args.batch, p=material.train_weight if args.balance else None)
            batches.put(batch(material, index, local, reach, window, pseudo=args.pseudo, appearance=args.appearance_train))
    for k in range(args.loaders):
        threading.Thread(target=fill, args=(1000 + k,), daemon=True).start()
    began, recent = time.time(), []
    with (out / "log.jsonl").open("a", encoding="utf8") as log:
        for step in range(1, args.steps + 1):
            views, windows, targets = batches.get()
            windows = to_device(windows, device, rng if material.kind == "photo" else None)
            views, targets = views.to(device), targets.to(device)
            with torch.autocast("cuda", dtype=torch.float16):
                scores = model(views, windows)
            scores = scores.float()
            p = scores.shape[-1]
            loss = -(target_map(targets, p) * F.log_softmax(scores.reshape(len(scores), -1), 1).reshape(scores.shape)).sum((1, 2)).mean()
            opt.zero_grad(set_to_none=True)
            scaler.scale(loss).backward()
            scaler.unscale_(opt)
            torch.nn.utils.clip_grad_norm_(model.parameters(), 5.)
            scaler.step(opt)
            scaler.update()
            sched.step()
            with torch.no_grad():
                found = peak(scores.detach().cpu())
                error = (found - targets.cpu()).norm(dim=1) * STRIDE * material.metres
            recent.append((float(loss), float(error.median()), float((error < 2).float().mean())))
            if step % 100 == 0:
                mean = np.mean(recent, 0)
                row = dict(step=step, loss=mean[0], median_m=mean[1], within_2m=mean[2], scale=float(model.log_scale.exp()),
                           steps_per_s=step / (time.time() - began), minutes=(time.time() - began) / 60)
                log.write(json.dumps(row) + "\n")
                log.flush()
                recent = []
                if step % 1000 == 0:
                    print(json.dumps(row), flush=True)
            if step % 2000 == 0 or step == args.steps:
                torch.save(dict(model=model.state_dict(), definition=model.definition, settings=settings, step=step), out / "checkpoint.pt")
    for name, index in (("test", material.test_index), ("unseen", material.unseen_index)):
        if len(index):
            print(json.dumps(dict(split=name, **evaluate_model(model, material, reach, window, device, index=index))), flush=True)


@torch.no_grad()
def evaluate_model(model, material, reach, window, device, count=1500, seed=7, index=None):
    model.eval()
    rng = np.random.default_rng(seed)
    index = material.test_index if index is None else index
    index = rng.choice(index, min(count, len(index)), replace=False)
    errors = []
    for start in range(0, len(index), 32):
        views, windows, targets = batch(material, index[start:start + 32], rng, reach, window, train=False)
        scores = model(views.to(device), to_device(windows, device)).float().cpu()
        errors.append((peak(scores) - targets).norm(dim=1) * STRIDE * material.metres)
    errors = torch.cat(errors).numpy()
    model.train()
    return dict(test_views=len(errors), median_m=float(np.median(errors)), within_1m=float((errors < 1).mean()),
                within_2m=float((errors < 2).mean()), within_5m=float((errors < 5).mean()), p95_m=float(np.quantile(errors, .95)))


def load(checkpoint, device="cuda"):
    saved = torch.load(checkpoint, map_location=device)
    model = Matcher(**saved["definition"]).to(device).eval()
    model.load_state_dict(saved["model"])
    return model, saved


def evaluate(args):
    model, saved = load(args.checkpoint)
    material = Material(args.data, saved["settings"]["map"], saved["settings"].get("holdout_north"))
    reach = args.reach / material.metres
    window = int(material.views.shape[1] + 2 * math.ceil(reach / STRIDE) * STRIDE)
    for name, index in (("test", material.test_index), ("unseen", material.unseen_index)):
        if len(index):
            print(json.dumps(dict(split=name, **evaluate_model(model, material, reach, window, "cuda", count=args.count, index=index))))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    t = sub.add_parser("train")
    t.add_argument("data")
    t.add_argument("out")
    t.add_argument("--map", choices=("photo", "layers"), required=True)
    t.add_argument("--steps", type=int, default=20000)
    t.add_argument("--batch", type=int, default=24)
    t.add_argument("--rate", type=float, default=1e-3)
    t.add_argument("--reach", type=float, default=40., help="Metres from the truth the window's centre may be.")
    t.add_argument("--loaders", type=int, default=6, help="Threads making batches.")
    t.add_argument("--holdout-north", type=float, help="Learn nothing north of this site north (m): test there.")
    t.add_argument("--pseudo", type=float, default=0., help="Share of each batch made of pseudo views of the whole "
                   "campus from the aerial photograph (Material.pseudo_view).")
    t.add_argument("--init", help="Carry on from this checkpoint's matcher.")
    t.add_argument("--balance", action="store_true", help="Every learning flight weighs the same in a batch.")
    t.add_argument("--appearance-train", type=float, default=0., help="Share of the learning views first changed as a "
                   "real camera on another day would see them (appearance.py).")
    e = sub.add_parser("evaluate")
    e.add_argument("data")
    e.add_argument("checkpoint")
    e.add_argument("--reach", type=float, default=40.)
    e.add_argument("--count", type=int, default=1500)
    args = parser.parse_args()
    {"train": train, "evaluate": evaluate}[args.command](args)
