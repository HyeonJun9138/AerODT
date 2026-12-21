"""Draw a recorded flight with the generative view's network and set it beside the flight scene it should match.

    python -m intelligence.training.drone_urban.generative_view_rollout <checkpoint> <run folder> <output folder> [--steps 1]

The network is given the lens features and the motion of each exposure and, after the first frames, only the frames
it drew itself, as it would be in a flight. Written: a film of the lenses, the drawn scene and the recorded scene
side by side, and the figures (how close the drawn scene is, how it holds over the flight, how long a frame takes).
"""
import argparse
import json
from pathlib import Path
import time

import imageio
import numpy as np
from PIL import Image, ImageDraw, ImageFont
import torch
import torch.nn.functional as F

from .generative_view_model import GenerativeView, draw
from .generative_view_precompute import AUTOENCODER, PRETRAINED, scene_picture
from .generative_view_training import pooled

FONT = "C:/Windows/Fonts/malgunbd.ttf"


def network(checkpoint, device="cuda", live=False):
    """The network of a checkpoint with its averaged weights, or with the weights of its last step (`live`)."""
    saved = torch.load(checkpoint, map_location=device)
    definition = saved["definition"]
    model = GenerativeView(**{key: definition[key] for key in ("size", "channels", "latent", "patch", "feature_width",
                                                              "lens_tokens", "lenses", "motion", "longest")})
    model.load_state_dict(saved["model" if live else "ema"])
    return model.to(device).eval(), definition, saved["step"]


def likeness(a, b):
    """Structural similarity of two batches of pictures in 0..1 (the usual 11-pixel Gaussian window)."""
    grid = torch.arange(11, dtype=torch.float32, device=a.device) - 5
    line = torch.exp(-grid ** 2 / (2 * 1.5 ** 2))
    window = (line[:, None] * line[None, :] / line.sum() ** 2).expand(3, 1, 11, 11)
    blur = lambda x: F.conv2d(x, window, groups=3)
    ma, mb = blur(a), blur(b)
    va, vb, cross = blur(a * a) - ma ** 2, blur(b * b) - mb ** 2, blur(a * b) - ma * mb
    score = ((2 * ma * mb + .01 ** 2) * (2 * cross + .03 ** 2)) / ((ma ** 2 + mb ** 2 + .01 ** 2) * (va + vb + .03 ** 2))
    return score.flatten(1).mean(1)


@torch.no_grad()
def traffic_figures(pictures, recorded, empty, autoencoder, limit=.1):
    """How much of the traffic is drawn where it is.

    The traffic of a frame is where the recorded scene differs from the same flight's scene with nobody on the road
    (road users, fliers and their shadows). A drawn picture shows traffic where it differs from that empty scene,
    both taken through the autoencoder so that its blur is not counted. `ceiling` is the recorded scene itself
    through the autoencoder: the most a drawn picture can score.
    """
    def through(batch):
        return torch.cat([(autoencoder.decode(autoencoder.encode(batch[i:i + 16].half() * 2 - 1).latent_dist.mean)
                           .sample.float().clamp(-1, 1) / 2 + .5) for i in range(0, len(batch), 16)])

    def differs(a, b):
        return F.avg_pool2d((a - b).abs().amax(1, keepdim=True), 3, 1, 1) > limit

    bare, kept = through(empty), through(recorded)
    there = differs(recorded, empty)
    near = F.max_pool2d(there.float(), 5, 1, 2) > 0
    busy = there.flatten(1).sum(1) >= 40  # frames with something to show
    out = {}
    for name, shown in (("drawn", pictures), ("ceiling", kept)):
        seen = differs(shown, bare)
        both = (seen & there).flatten(1).sum(1).float()
        either = (seen | there).flatten(1).sum(1).float().clamp(min=1)
        square = (((shown - recorded) ** 2).mean(1, keepdim=True) * near).flatten(1).sum(1) / near.flatten(1).sum(1).clamp(min=1)
        out[name] = dict(overlap=float((both / either)[busy].mean()),
                         found=float((both / there.flatten(1).sum(1).clamp(min=1))[busy].mean()),
                         right=float(((seen & near).flatten(1).sum(1) / seen.flatten(1).sum(1).clamp(min=1))[busy].mean()),
                         psnr_db=float((-10 * torch.log10(square[busy].clamp(min=1e-8))).mean()))
    out["frames_with_traffic"] = int(busy.sum())
    out["share_of_picture"] = float(there.float().mean())
    return out


@torch.no_grad()
def rollout(model, definition, run, first, count, steps, mean, cold=False, no_lenses=False, seed=0, device="cuda",
            doubt=0., taught=False):
    """Latents of `count` frames from exposure `first` on, each chunk drawn after the network's own frames.

    doubt: the share of noise mixed into the network's own frames before they are shown to it again as context,
    with their time set to match. It was taught context of that kind, and leans on its lenses instead.
    taught: a comparison in which every chunk is shown the recorded frames before it, as in training.
    """
    held, chunk, scale = definition["context"], definition["chunk"], definition["latent_scale"]
    features = np.load(run / "features.npy", mmap_mode="r")
    motion = torch.from_numpy(np.load(run / "motion.npy")).to(device)
    truth = np.load(run / f"latents_{definition['scene']}.npy")
    generator = torch.Generator(device).manual_seed(seed)
    shape = (1, held) + truth.shape[1:]
    if cold:
        context, context_time = torch.randn(shape, device=device, generator=generator), torch.ones(1, held, device=device)
    else:
        context = torch.from_numpy(truth[first - held:first].astype(np.float32)).to(device)[None] * scale
        context_time = torch.zeros(1, held, device=device)
    drawn, spent = [], []
    for start in range(first, first + count, chunk):
        tokens = pooled(torch.from_numpy(np.ascontiguousarray(features[start:start + chunk])), definition["lens_pool"])
        tokens = tokens.to(device)[None]
        if no_lenses:
            tokens = torch.zeros_like(tokens)
        noise = torch.randn((1, chunk) + truth.shape[1:], device=device, generator=generator)
        torch.cuda.synchronize()
        began = time.perf_counter()
        with torch.autocast("cuda", dtype=torch.bfloat16):
            z = draw(model, context, context_time, tokens, motion[None, start - held:start + chunk], steps, mean, noise)
        torch.cuda.synchronize()
        spent.append(time.perf_counter() - began)
        drawn.append(z[0])
        before = (torch.from_numpy(truth[start + chunk - held:start + chunk].astype(np.float32)).to(device)[None] * scale
                  if taught else z[:, -held:])
        context = (1 - doubt) * before + doubt * torch.randn(shape, device=device, generator=generator)
        context_time = torch.full((1, held), doubt, device=device)
    return torch.cat(drawn)[:count] / scale, spent


def title_bar(width, texts, height=40):
    bar = Image.new("RGB", (width, height), (245, 247, 250))
    pen, font = ImageDraw.Draw(bar), ImageFont.truetype(FONT, 22)
    for left, span, text in texts:
        pen.text((left + span / 2, height / 2), text, font=font, fill=(20, 28, 40), anchor="mm")
    return np.asarray(bar)


def lens_board(path, rig, height):
    """The six lenses as a board three across and two down: left, front, right above rear... as the aircraft sees."""
    side, columns = rig["side"], rig["columns"]
    atlas = Image.open(path).convert("RGB")
    tile = {name: atlas.crop(((i % columns) * side, (i // columns) * side, (i % columns + 1) * side, (i // columns + 1) * side))
            for i, name in enumerate(rig["lenses"])}
    cell = height // 2
    board = Image.new("RGB", (3 * cell, 2 * cell))
    for i, name in enumerate(("left", "front", "right", "up", "down", "rear")):
        board.paste(tile[name].resize((cell, cell), Image.BICUBIC), ((i % 3) * cell, (i // 3) * cell))
    return np.asarray(board)


@torch.no_grad()
def film(args):
    device = "cuda"
    model, definition, step = network(args.checkpoint, device, args.live)
    run, output = Path(args.run), Path(args.output)
    output.mkdir(parents=True, exist_ok=True)
    rig = json.loads((run / "run.json").read_bytes())
    rows = [json.loads(line) for line in (run / "meta.jsonl").open(encoding="utf8")]
    held, chunk = definition["context"], definition["chunk"]
    first = max(held, args.first)
    count = min(args.frames or len(rows), len(rows) - first) // chunk * chunk
    mean = definition["mode"] == "meanflow" if args.mean is None else args.mean
    latents, spent = rollout(model, definition, run, first, count, args.steps, mean, args.cold, args.no_lenses, args.seed, device,
                             args.doubt, args.taught)
    from diffusers import AutoencoderKL
    autoencoder = AutoencoderKL.from_pretrained(AUTOENCODER, torch_dtype=torch.float16, cache_dir=PRETRAINED).to(device).eval()
    size = tuple(int(value) for value in definition["scene"].split("x"))
    pictures, decode = [], []
    for start in range(0, count, chunk):
        torch.cuda.synchronize()
        began = time.perf_counter()
        back = autoencoder.decode(latents[start:start + chunk].half()).sample.float().clamp(-1, 1) / 2 + .5
        torch.cuda.synchronize()
        decode.append(time.perf_counter() - began)
        pictures.append(back)
    pictures = torch.cat(pictures)
    recorded = torch.stack([scene_picture(run / "frames" / f"{rows[first + i]['frame']:06d}_chase.jpg", size)
                            for i in range(count)]).to(device).float() / 255
    square = ((pictures - recorded) ** 2).flatten(1).mean(1)
    psnr = (-10 * torch.log10(square)).cpu().numpy()
    ssim = torch.cat([likeness(pictures[i:i + 64], recorded[i:i + 64]) for i in range(0, count, 64)]).cpu().numpy()
    third = count // 3
    # The first chunk of a run pays for start-up; it is left out of the time a frame takes.
    figures = dict(checkpoint=str(args.checkpoint), step=step, run=run.name, mode=definition["mode"], steps=args.steps,
                   mean_velocity=mean, cold_start=args.cold, lenses=not args.no_lenses, context_doubt=args.doubt, recorded_context=args.taught, frames=count,
                   first=first, live_weights=args.live,
                   psnr_db=float(psnr.mean()), ssim=float(ssim.mean()),
                   psnr_db_by_third=[float(psnr[i * third:(i + 1) * third].mean()) for i in range(3)],
                   network_ms_per_frame=1000 * float(np.mean(spent[1:])) / chunk,
                   decode_ms_per_frame=1000 * float(np.mean(decode[1:])) / chunk,
                   frames_per_s=chunk / float(np.mean(spent[1:]) + np.mean(decode[1:])),
                   exposure_interval_s=rig["interval_s"])
    if (run / "empty.json").exists():
        empty = torch.stack([scene_picture(run / "frames" / f"{rows[first + i]['frame']:06d}_empty.jpg", size)
                             for i in range(count)]).to(device).float() / 255
        figures["traffic"] = traffic_figures(pictures, recorded, empty, autoencoder)
    name = args.name or f"{run.name}_{definition['mode']}{step}_{args.steps}step"
    (output / f"{name}.json").write_text(json.dumps(figures, indent=1) + "\n", encoding="utf8")
    np.save(output / f"{name}_psnr.npy", psnr)
    print(json.dumps(figures), flush=True)
    # Pictures of single exposures: the drawn scene beside the recorded one.
    for index in args.stills or []:
        i = index - first
        Image.fromarray(np.concatenate([(pictures[i].permute(1, 2, 0) * 255).round().byte().cpu().numpy(),
                                        (recorded[i].permute(1, 2, 0) * 255).round().byte().cpu().numpy()], 1)
                        ).save(output / f"{name}_{index:06d}.png")
    if args.no_film:
        return
    show = 2 if size[0] <= 320 else 1
    width, height = size[0] * show, size[1] * show
    board_width = 3 * (height // 2)
    bar = title_bar(board_width + 2 * width, [(0, board_width, "드론 카메라 6대"), (board_width, width, "신경망 생성 화면"),
                                             (board_width + width, width, "실제 비행 장면")])
    large = lambda batch: (F.interpolate(batch, scale_factor=show, mode="bicubic").clamp(0, 1) if show > 1 else batch)
    with imageio.get_writer(output / f"{name}.mp4", fps=round(1 / rig["interval_s"] * args.speed, 2), quality=8,
                            macro_block_size=8) as writer:
        for start in range(0, count, 32):
            a = (large(pictures[start:start + 32]).permute(0, 2, 3, 1) * 255).round().byte().cpu().numpy()
            b = (large(recorded[start:start + 32]).permute(0, 2, 3, 1) * 255).round().byte().cpu().numpy()
            for i in range(len(a)):
                board = lens_board(run / "frames" / f"{rows[first + start + i]['frame']:06d}_lenses.jpg", rig["rig"], height)
                frame = np.concatenate([bar, np.concatenate([board, a[i], b[i]], 1)], 0)
                frame = frame[:frame.shape[0] // 8 * 8, :frame.shape[1] // 8 * 8]
                writer.append_data(frame)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("checkpoint", type=Path)
    parser.add_argument("run", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--steps", type=int, default=1, help="Evaluations of the network for each chunk of frames.")
    parser.add_argument("--mean", action=argparse.BooleanOptionalAction, help="Ask for mean velocities (default: as trained).")
    parser.add_argument("--first", type=int, default=30, help="The exposure the drawing starts after.")
    parser.add_argument("--frames", type=int, help="How many frames to draw (default: to the end of the run).")
    parser.add_argument("--cold", action="store_true", help="Start from noise instead of the recorded frames before.")
    parser.add_argument("--no-lenses", action="store_true", help="Comparison: hide the lens features from the network.")
    parser.add_argument("--doubt", type=float, default=0., help="Noise mixed into the network's own frames used as context.")
    parser.add_argument("--taught", action="store_true", help="Comparison: show every chunk the recorded frames before it.")
    parser.add_argument("--live", action="store_true", help="Use the weights of the last step instead of their average.")
    parser.add_argument("--no-film", action="store_true", help="Figures only.")
    parser.add_argument("--stills", type=int, nargs="*", help="Exposures to save as pictures (drawn beside recorded).")
    parser.add_argument("--speed", type=float, default=1., help="Film speed against the flight.")
    parser.add_argument("--name")
    parser.add_argument("--seed", type=int, default=0)
    film(parser.parse_args())
