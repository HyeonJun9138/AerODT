"""Train the generative view's network on recorded flights (generative_view_capture.py, then _precompute.py).

    python -m intelligence.training.drone_urban.generative_view_training <dataset> <output> --mode fm
    python -m intelligence.training.drone_urban.generative_view_training <dataset> <output> --mode meanflow --start <checkpoint>

Time runs as in MeanFlow: z_t = (1 - t) x + t e, the picture at t = 0, noise at t = 1, the velocity v = e - x.
fm        the velocity at t (flow matching): many small steps draw a picture.
meanflow  the mean velocity from t back to r, taught by the MeanFlow identity u = v - (t - r) du/dt with the
          total derivative taken forward along v: one step draws a picture.
"""
import argparse
import copy
import json
from pathlib import Path
import time

import numpy as np
import torch
from torch.func import jvp
from torch.utils.data import DataLoader, Dataset

from . import generative_view_model as network
from .generative_view_model import GenerativeView, draw

LATENT_SCALE = .18215  # the autoencoder's latents are brought to about unit size


class Flights(Dataset):
    """Runs of consecutive exposures: C context frames, then K frames to draw (and `lead` frames before them)."""

    def __init__(self, folder, pattern, context, chunk, scene, lens_pool=1, lead=0):
        self.context, self.chunk, self.pool, self.lead = context, chunk, lens_pool, lead
        self.runs, self.items = [], []
        # A run counts once it is sealed and precomputed.
        for run in sorted(path.parent for path in Path(folder).glob(f"{pattern}/latents_{scene}.npy")):
            if not all((run / name).exists() for name in ("run.json", "features.npy", "motion.npy")):
                continue
            latents = np.load(run / f"latents_{scene}.npy")
            self.runs.append(dict(name=run.name, features=run / "features.npy", latents=latents,
                                  motion=np.load(run / "motion.npy")))
            self.items += [(len(self.runs) - 1, start) for start in range(len(latents) - lead - context - chunk + 1)]
        if not self.items:
            raise ValueError(f"No precomputed run matches {pattern} in {folder}")
        self.opened = {}

    def __len__(self):
        return len(self.items)

    def features(self, index, first, last):
        if index not in self.opened:
            self.opened[index] = np.load(self.runs[index]["features"], mmap_mode="r")
        return pooled(torch.from_numpy(np.ascontiguousarray(self.opened[index][first:last])), self.pool)

    def __getitem__(self, item):
        index, start = self.items[item]
        run, end = self.runs[index], start + self.lead + self.context + self.chunk
        return (torch.from_numpy(run["latents"][start:end].astype(np.float32)) * LATENT_SCALE,
                self.features(index, start + self.context, end), torch.from_numpy(run["motion"][start:end]))

    def __getstate__(self):
        return dict(self.__dict__, opened={})


def pooled(features, pool):
    """Lens tokens (K, lenses, side*side, width) averaged pool by pool."""
    if pool == 1:
        return features
    frames, lenses, tokens, width = features.shape
    side = round(tokens ** .5)
    grid = features.float().reshape(frames * lenses, side, side, width).permute(0, 3, 1, 2)
    grid = torch.nn.functional.avg_pool2d(grid, pool)
    return grid.flatten(2).transpose(1, 2).reshape(frames, lenses, -1, width).half()


def flow_times(count, share, device, mean=-.4, spread=1.):
    """t >= r, both logit-normal. For `share` of the samples r < t (a mean velocity); for the rest r = t."""
    a, b = (torch.sigmoid(torch.randn(count, device=device) * spread + mean) for _ in range(2))
    t, r = torch.maximum(a, b), torch.minimum(a, b)
    return t, torch.where(torch.rand(count, device=device) < share, r, t)


def weighted(error, power, floor=1e-3):
    """MeanFlow's adaptive weight: each sample's squared error divided by (its own size + floor)^power."""
    square = error.pow(2).flatten(1).mean(1)
    if power == 0:
        return square.mean()
    return (square / (square.detach() + floor).pow(power)).mean()


def answer(model, context, context_time, features, motion):
    """The network as a function of the frames to draw and one (r, t) per sample: what the derivative is taken of."""
    held = context.shape[1]

    def function(z, r, t):
        batch, drawn = z.shape[:2]
        full_t = torch.cat([context_time, t[:, None].expand(batch, drawn)], 1)
        full_r = torch.cat([context_time, r[:, None].expand(batch, drawn)], 1)
        return model(torch.cat([context, z], 1), full_t, full_r, features, motion)[:, held:]
    return function


@torch.no_grad()
def along(function, z, r, t, v):
    """du/dt along the path: v du/dz + du/dt, by a forward-mode derivative. It is used as a fixed target."""
    network.ATTENTION["fused"] = False
    try:
        return jvp(function, (z, r, t), (v, torch.zeros_like(r), torch.ones_like(t)))[1].float()
    finally:
        network.ATTENTION["fused"] = True


def loss(model, batch, args, device):
    latents, features, motion = (value.to(device, non_blocking=True) for value in batch)
    held, drawn = args.context, args.chunk
    with torch.autocast("cuda", dtype=torch.bfloat16, cache_enabled=False):
        if args.self_context > 0:
            # The network draws the chunk before, and the last of its own frames stand as context for some samples:
            # in a flight it only ever sees what it drew itself.
            use = torch.rand(latents.shape[0], device=device) < args.self_context
            if use.any():
                clean = torch.zeros(int(use.sum()), held, device=device)
                own = draw(model, latents[use, :held], clean, features[use, :drawn], motion[use, :held + drawn],
                           steps=args.self_steps, mean=args.mode == "meanflow")
                latents = latents.clone()
                latents[use, drawn:drawn + held] = own[:, drawn - held:]
            latents, features, motion = latents[:, drawn:], features[:, drawn:], motion[:, drawn:]
        context, x = latents[:, :held], latents[:, held:]
        count = x.shape[0]
        wide = lambda value: value.view(count, 1, 1, 1, 1)
        # Context that is a little noisy, and now and then pure noise: the first frames of a flight have no
        # picture before them, and later ones only pictures with the network's own faults.
        level = torch.rand(count, device=device) * args.context_noise
        level = torch.where(torch.rand(count, device=device) < .5, level, torch.zeros_like(level))
        level = torch.where(torch.rand(count, device=device) < args.cold_start, torch.ones_like(level), level)
        context = (1 - wide(level)) * context + wide(level) * torch.randn_like(context)
        context_time = level[:, None].expand(count, held)
        if args.no_lenses:
            features = torch.zeros_like(features)
        noise = torch.randn_like(x)
        t, r = flow_times(count, 0. if args.mode == "fm" else args.share, device)
        z, v = (1 - wide(t)) * x + wide(t) * noise, noise - x
        function = answer(model, context, context_time, features, motion)
        if args.mode == "fm":
            return weighted(function(z, t, t).float() - v, 0.)
        # Where r = t the derivative's term vanishes, so it is taken for the samples with r < t alone.
        slope, apart = torch.zeros_like(x), t > r
        if apart.any():
            part = answer(model, context[apart], context_time[apart], features[apart], motion[apart])
            slope[apart] = along(part, z[apart], r[apart], t[apart], v[apart])
        return weighted(function(z, r, t).float() - (v - wide(t - r) * slope), args.power)


def train(args):
    device = "cuda"
    output = Path(args.output)
    output.mkdir(parents=True, exist_ok=True)
    torch.manual_seed(args.seed)
    torch.backends.cuda.matmul.allow_tf32 = True
    torch.backends.cudnn.allow_tf32 = True
    data = Flights(args.dataset, args.runs, args.context, args.chunk, args.scene, args.lens_pool,
                   lead=args.chunk if args.self_context > 0 else 0)
    loader = DataLoader(data, batch_size=args.batch, shuffle=True, num_workers=args.workers, drop_last=True,
                        pin_memory=True, persistent_workers=args.workers > 0)
    latents, features, _ = data[0]
    model = GenerativeView(args.size, latent=tuple(latents.shape[-2:]), lens_tokens=features.shape[2],
                           lenses=features.shape[1], feature_width=features.shape[3]).to(device)
    step = 0
    if args.start:
        saved = torch.load(args.start, map_location=device)
        model.load_state_dict(saved["ema"])
        if args.resume:
            model.load_state_dict(saved["model"])
            step = saved["step"]
    ema = copy.deepcopy(model).eval().requires_grad_(False)
    if args.start:
        ema.load_state_dict(saved["ema"])
    optimiser = torch.optim.AdamW(model.parameters(), lr=args.rate, weight_decay=0., betas=(.9, .99))
    warm = torch.optim.lr_scheduler.LambdaLR(optimiser, lambda done: min(1., (done + 1) / args.warmup))
    settings = dict(vars(args), dataset=str(args.dataset), output=str(output), start=args.start and str(args.start))
    definition = dict(model.definition, context=args.context, chunk=args.chunk, scene=args.scene, lens_pool=args.lens_pool,
                      latent_scale=LATENT_SCALE, mode=args.mode)
    (output / "settings.json").write_text(json.dumps(settings, indent=1) + "\n", encoding="utf8")
    print(f"runs {len(data.runs)} | samples {len(data)} | parameters {sum(p.numel() for p in model.parameters()) / 1e6:.1f}M "
          f"| lens tokens {features.shape[1] * features.shape[2]} | mode {args.mode}", flush=True)

    def save(name):
        torch.save(dict(ema=ema.state_dict(), model=model.state_dict(), definition=definition, settings=settings, step=step),
                   output / name)

    began, recent = time.time(), []
    first = step
    torch.cuda.reset_peak_memory_stats()
    with (output / "log.jsonl").open("a", encoding="utf8") as log:
        while step < args.steps:
            for batch in loader:
                optimiser.zero_grad(set_to_none=True)
                total = 0.
                # A batch taken in parts keeps the memory of the forward-mode derivative down; the step is the same.
                for part in zip(*(value.chunk(args.parts) for value in batch)):
                    value = loss(model, part, args, device) / args.parts
                    value.backward()
                    total += float(value.detach())
                norm = torch.nn.utils.clip_grad_norm_(model.parameters(), 1.)
                optimiser.step()
                warm.step()
                with torch.no_grad():
                    # The average follows closely at first: a long average of the first steps is no network at all.
                    hold = min(args.ema, (1 + step - first) / (10 + step - first))
                    for kept, live in zip(ema.parameters(), model.parameters()):
                        kept.lerp_(live, 1 - hold)
                recent.append(total)
                step += 1
                if step % 100 == 0:
                    spent = time.time() - began
                    row = dict(step=step, loss=float(np.mean(recent)), grad=float(norm), steps_per_s=(step - first) / spent,
                               minutes=spent / 60, peak_gb=torch.cuda.max_memory_allocated() / 2 ** 30)
                    log.write(json.dumps(row) + "\n")
                    log.flush()
                    if step % 500 == 0:
                        print(json.dumps(row), flush=True)
                    recent = []
                if step % args.save_every == 0 or step == args.steps:
                    save("checkpoint.pt")
                if step in args.keep:
                    save(f"checkpoint_{step}.pt")
                if step >= args.steps:
                    break


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("dataset", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--runs", default="train_*", help="Runs to train on, as a folder pattern.")
    parser.add_argument("--mode", choices=["fm", "meanflow"], default="fm")
    parser.add_argument("--size", default="S")
    parser.add_argument("--scene", default="256x144", help="Which precomputed flight scene size to draw.")
    parser.add_argument("--context", type=int, default=2, help="Frames already drawn that are shown to the network.")
    parser.add_argument("--chunk", type=int, default=4, help="Frames drawn at once.")
    parser.add_argument("--lens-pool", type=int, default=1, help="Average the 16 by 16 lens tokens this many by this many.")
    parser.add_argument("--share", type=float, default=.25, help="MeanFlow: the share of samples with r < t.")
    parser.add_argument("--power", type=float, default=1., help="MeanFlow: the power of the adaptive weight.")
    parser.add_argument("--context-noise", type=float, default=0., help="The most noise mixed into the context frames.")
    parser.add_argument("--cold-start", type=float, default=0., help="The share of samples whose context is pure noise.")
    parser.add_argument("--self-context", type=float, default=0., help="The share of samples whose context the network drew.")
    parser.add_argument("--self-steps", type=int, default=1, help="Evaluations used to draw that context.")
    parser.add_argument("--no-lenses", action="store_true", help="Comparison: draw from the frames before alone.")
    parser.add_argument("--batch", type=int, default=32)
    parser.add_argument("--parts", type=int, default=1, help="Take each batch in this many parts.")
    parser.add_argument("--rate", type=float, default=2e-4)
    parser.add_argument("--warmup", type=int, default=1000)
    parser.add_argument("--steps", type=int, default=40000)
    parser.add_argument("--ema", type=float, default=.9995)
    parser.add_argument("--start", type=Path, help="A checkpoint whose averaged weights to start from.")
    parser.add_argument("--resume", action="store_true", help="Go on from --start: its live weights and step count.")
    parser.add_argument("--save-every", type=int, default=2500)
    parser.add_argument("--keep", type=int, nargs="*", default=[], help="Steps to keep a checkpoint of their own.")
    parser.add_argument("--workers", type=int, default=6)
    parser.add_argument("--seed", type=int, default=0)
    train(parser.parse_args())
