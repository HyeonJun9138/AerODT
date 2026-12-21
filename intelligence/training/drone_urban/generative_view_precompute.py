"""Turn recorded flights into what the generative view trains on: lens features, flight scene latents and motion.

For every sealed run of generative_view_capture.py, beside its frames:
    features.npy          (N, 6, 256, 384) float16  frozen DINOv2-small tokens of the six lenses, 16 by 16 a lens
    latents_<w>x<h>.npy   (N, 4, h/8, w/8) float16  SD VAE latent means of the flight scene, before scaling
    motion.npy            (N, 7) float32            metres forward, to the left and up and degrees turned since the
                                                     exposure before, then pitch and roll (degrees) and height (m)

    python -m intelligence.training.drone_urban.generative_view_precompute <dataset folder> [--scene 256x144 320x176]

The lens encoder stands where the driving network's vision encoder stands in the system this follows: the picture is
generated from what the cameras' features say, not from the scene. Encoder and autoencoder are used as published
(facebook/dinov2-small, stabilityai/sd-vae-ft-mse) and are kept under data/workspace/models/drone_urban/pretrained.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import math
from pathlib import Path

import numpy as np
from PIL import Image
import torch
import torch.nn.functional as F

ROOT = Path(__file__).resolve().parents[3]
PRETRAINED = ROOT / "data/workspace/models/drone_urban/pretrained/huggingface"
ENCODER, AUTOENCODER = "facebook/dinov2-small", "stabilityai/sd-vae-ft-mse"
LENS_SIDE, GRID = 448, 16  # 32 by 32 patches of 14 pixels, averaged two by two
MEAN = torch.tensor([.485, .456, .406]).view(1, 3, 1, 1)
STD = torch.tensor([.229, .224, .225]).view(1, 3, 1, 1)


def lens_tiles(path, rig):
    """The six lenses of one exposure as (6, 3, side, side) bytes, in the order the rig names them."""
    side, columns = rig["side"], rig["columns"]
    atlas = np.asarray(Image.open(path).convert("RGB"))
    tiles = [atlas[(i // columns) * side:(i // columns + 1) * side, (i % columns) * side:(i % columns + 1) * side]
             for i in range(len(rig["lenses"]))]
    return torch.from_numpy(np.stack(tiles)).permute(0, 3, 1, 2)


def scene_picture(path, size):
    """The flight scene at the training size (w, h): reduced, then cropped evenly to a height the autoencoder takes."""
    w, h = size
    image = Image.open(path).convert("RGB")
    reduced = round(image.height * w / image.width)
    image = image.resize((w, reduced), Image.BICUBIC)
    top = (reduced - h) // 2
    if top < 0:
        raise ValueError("The flight scene is wider than the training size allows")
    return torch.from_numpy(np.asarray(image.crop((0, top, w, top + h)))).permute(2, 0, 1)


def motion(rows):
    """What the aircraft did between exposures, in its own axes, and how it is held: one row of seven per exposure."""
    out = np.zeros((len(rows), 7), np.float32)
    for i, row in enumerate(rows):
        pose = row["pose"]
        out[i, 4:] = pose["pitch_deg"], pose["roll_deg"], pose["altitude_m"]
        if i == 0:
            continue
        before = rows[i - 1]["pose"]
        north, east = pose["north_m"] - before["north_m"], pose["east_m"] - before["east_m"]
        bearing = math.radians(before["heading_deg"])
        out[i, :4] = (north * math.cos(bearing) + east * math.sin(bearing),
                      north * math.sin(bearing) - east * math.cos(bearing),
                      pose["altitude_m"] - before["altitude_m"],
                      (pose["heading_deg"] - before["heading_deg"] + 180) % 360 - 180)
    return out


@torch.no_grad()
def precompute(folder, scenes, batch=12, device="cuda"):
    from diffusers import AutoencoderKL
    from transformers import AutoModel
    encoder = AutoModel.from_pretrained(ENCODER, torch_dtype=torch.float16, cache_dir=PRETRAINED).to(device).eval()
    autoencoder = AutoencoderKL.from_pretrained(AUTOENCODER, torch_dtype=torch.float16, cache_dir=PRETRAINED).to(device).eval()
    mean, std = MEAN.to(device), STD.to(device)
    pool = ThreadPoolExecutor(8)
    for run in sorted(path.parent for path in folder.glob("*/run.json")):
        definition = json.loads((run / "run.json").read_bytes())
        rig = definition["rig"]
        if rig["side"] != LENS_SIDE:
            raise ValueError("The lenses were not recorded at the encoder's size")
        rows = [json.loads(line) for line in (run / "meta.jsonl").open(encoding="utf8")]
        count = len(rows)
        wanted = [size for size in scenes if not (run / f"latents_{size[0]}x{size[1]}.npy").exists()]
        lenses = not (run / "features.npy").exists()
        if not (run / "motion.npy").exists():
            np.save(run / "motion.npy", motion(rows))
        if not wanted and not lenses:
            continue
        if lenses:
            partial = run / "features.partial.npy"
            features = np.lib.format.open_memmap(partial, "w+", np.float16, (count, len(rig["lenses"]), GRID * GRID, 384))
        latents = {size: np.zeros((count, 4, size[1] // 8, size[0] // 8), np.float16) for size in wanted}
        for start in range(0, count, batch):
            frames = [run / "frames" / f"{row['frame']:06d}" for row in rows[start:start + batch]]
            if lenses:
                tiles = torch.cat(list(pool.map(lambda stem: lens_tiles(stem.with_name(stem.name + "_lenses.jpg"), rig), frames)))
                x = ((tiles.to(device).half() / 255 - mean) / std)
                tokens = encoder(pixel_values=x).last_hidden_state[:, 1:]
                side = LENS_SIDE // 14
                tokens = F.avg_pool2d(tokens.reshape(-1, side, side, 384).permute(0, 3, 1, 2).float(), side // GRID)
                features[start:start + len(frames)] = (tokens.flatten(2).transpose(1, 2)
                                                       .reshape(len(frames), -1, GRID * GRID, 384).half().cpu().numpy())
            for size in wanted:
                pictures = torch.stack(list(pool.map(lambda stem: scene_picture(stem.with_name(stem.name + "_chase.jpg"), size), frames)))
                y = pictures.to(device).half() / 127.5 - 1
                latents[size][start:start + len(frames)] = autoencoder.encode(y).latent_dist.mean.cpu().numpy()
        if lenses:
            features.flush()
            del features
            partial.replace(run / "features.npy")
        for size, values in latents.items():
            if not np.isfinite(values).all():
                raise ValueError("The autoencoder returned a latent that is not a number")
            np.save(run / f"latents_{size[0]}x{size[1]}.npy", values)
        print(run.name, count, "exposures", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("folder", type=Path)
    parser.add_argument("--scene", nargs="+", default=["256x144"], help="Flight scene sizes to encode, as WxH.")
    parser.add_argument("--device", default="cuda")
    args = parser.parse_args()
    precompute(args.folder, [tuple(int(value) for value in size.split("x")) for size in args.scene], device=args.device)
