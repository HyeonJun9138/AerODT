"""Train an RGB silhouette proposal for lamps and freeze its validation threshold."""
import argparse
import hashlib
import io
import json
import re

import numpy as np
from PIL import Image
import torch

from intelligence.training.drone_urban.campus_capture import unpack_truth, verify_dataset
from intelligence.training.drone_urban.lamp_pixels import LampPixels, crop_batch, loss_for_lamps, predict_lamps
from .__main__ import ROOT, RunLogger, write_json


def lens_tiles(atlas):
    height, width = atlas.shape[:2]
    if height != width or height % 2:
        raise ValueError("Expected a square four-lens atlas")
    side = height//2
    return [atlas[y:y+side, x:x+side] for y in (0, side) for x in (0, side)]


class LampPixelCandidate:
    """Apply only the frozen RGB segmentation to an existing optical observation."""
    def __init__(self, folder, camera):
        report = json.loads((folder/"evaluation.json").read_bytes())
        manifest = json.loads((folder/"manifest.json").read_bytes())
        if (manifest["status"] != "completed" or manifest["application"] != "drone_lamp_pixels" or
                report["side"] != camera["size"] or report["calibration"] != camera["calibration"]):
            raise ValueError("Incomplete or incompatible lamp pixel model")
        weights = folder/"lamp_pixels.pt"
        if hashlib.sha256(weights.read_bytes()).hexdigest() != report["sha256"]:
            raise ValueError("Lamp weights differ from the validated checkpoint")
        self.threshold = report["best"]["threshold"]
        self.side = report["side"]
        self.device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
        self.interval = report.get("lamp_range_interval")
        self.network = LampPixels(with_range=self.interval is not None).to(self.device).eval()
        self.network.load_state_dict(torch.load(weights, map_location=self.device, weights_only=True))

    def apply(self, jpeg, packed):
        with Image.open(io.BytesIO(jpeg)) as image:
            if image.size != (2*self.side, 2*self.side):
                raise ValueError("The candidate expects the calibrated camera atlas")
            scores, ranges = predict_lamps(self.network, lens_tiles(np.asarray(image.convert("RGB"))), self.device)
        atlas = np.frombuffer(packed, np.uint8).reshape(4*self.side, 2*self.side, 4).copy()
        for i, (tile, score) in enumerate(zip(lens_tiles(atlas[:2*self.side]), scores)):
            confidence = np.rint(score*255).astype(np.uint8)
            selected = (confidence >= self.threshold) & (tile[:, :, 0] != 8)
            tile[:, :, 0][selected] = 8
            tile[:, :, 2][selected] = confidence[selected]
            if ranges is not None:
                depth = ranges[i][selected]
                bounds = lens_tiles(atlas[2*self.side:])[i]
                tile[:, :, 1][selected] = np.rint(255*depth).astype(np.uint8)
                for channel, bound in enumerate((depth-self.interval, depth+self.interval)):
                    bounds[:, :, channel][selected] = np.rint(255*bound.clip(0, 1)).astype(np.uint8)
        return atlas.tobytes()


def read_set(directory, split):
    rows = json.loads((directory/"frames.json").read_bytes())
    digest = verify_dataset(directory, rows)
    def partition(row):
        if row["split"] != "val":
            return row["split"]
        return "val" if int(row["block"].split("_")[1]) < 3 else "calibration"
    selected = [r for r in rows if partition(r) == split]
    samples = []
    for row in selected:
        stem = directory/"frames"/row["stem"]
        with Image.open(stem.with_suffix(".jpg")) as image, Image.open(stem.with_suffix(".png")) as truth:
            rgb = np.asarray(image.convert("RGB"))
            code, label, _ = unpack_truth(np.asarray(truth.convert("RGB")))
        for im, mask, depth in zip(lens_tiles(rgb), lens_tiles((label == 8) & (code > 0) & (code < 4094)), lens_tiles(code)):
            samples.append((im, mask, np.flatnonzero(mask), depth))
    if not samples or not any(len(s[2]) for s in samples):
        raise ValueError(f"No labelled lamps in {directory.name} {split}")
    return samples, dict(dataset=directory.name, split=split, sha256=digest, exposures=len(selected),
                         blocks=sorted({r["block"] for r in selected}))


def score(network, samples, device):
    histogram = np.zeros((2, 256), np.int64)
    network.eval()
    for start in range(0, len(samples), 4):
        batch = samples[start:start+4]
        probability, _ = predict_lamps(network, [s[0] for s in batch], device)
        confidence = np.rint(probability*255).astype(np.uint8)
        label = np.stack([s[1] for s in batch])
        for i, region in enumerate((~label, label)):
            histogram[i] += np.bincount(confidence[region], minlength=256)
    false, true = histogram[:, ::-1].cumsum(axis=1)[:, ::-1]
    output = []
    for i in range(1, 256):
        p = true[i] / max(1, true[i]+false[i])
        r = true[i] / max(1, true[0])
        output.append(dict(threshold=i, precision=float(p), recall=float(r), matched=int(true[i]),
                           false_pixels=int(false[i]), truth=int(true[0]), f1=float(2*p*r/max(1e-8,p+r))))
    return output


def false_positive_patches(network, training, rng, device):
    """Mine high-scoring background patches on training streets only."""
    from scipy.ndimage import maximum_filter
    indices = rng.choice(len(training), min(64, len(training)), replace=False)
    locations = []
    for start in range(0, len(indices), 4):
        ids = indices[start:start+4]
        scores, _ = predict_lamps(network, [training[i][0] for i in ids], device)
        for i, prob in zip(ids, scores):
            prob[maximum_filter(training[i][1], size=9)] = 0
            for y in range(0, prob.shape[0], 96):
                for x in range(0, prob.shape[1], 96):
                    region = prob[y:y+96, x:x+96]
                    j, k = np.unravel_index(region.argmax(), region.shape)
                    if region[j,k] > .40:
                        locations.append((int(i), (y+j)*prob.shape[1]+x+k))
    return locations


def train(args, log):
    work = ROOT/"data/workspace"
    dataset = work/"datasets/drone_urban"
    training, tr = [], []
    for name in args.training_set:
        images, record = read_set(dataset/name, "train")
        training.extend(images)
        tr.append(record)
    validation, va = read_set(dataset/args.validation_set, "val")
    calibration, ca = read_set(dataset/args.validation_set, "calibration")
    records = [*tr, va, ca]
    definitions = [json.loads((dataset/s["dataset"]/"campus_capture.json").read_bytes()) for s in records]
    if any(d["calibration"] != definitions[0]["calibration"] or d["size"] != definitions[0]["size"] for d in definitions):
        raise ValueError("Differing camera optics")
    # Block names alone cannot establish separation between captures with different layout seeds.
    anchors = [[a["ne"] for a in d["anchors"] if a["block"] in record["blocks"]]
               for d, record in zip(definitions, records)]
    separation = min(np.linalg.norm(np.asarray(x)-y) for group in anchors[:-2] for x in group
                     for y in anchors[-2]+anchors[-1])
    if separation < 60:
        raise ValueError("Geographic training and validation blocks overlap")
    torch.manual_seed(args.seed)
    torch.set_num_threads(3)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    rng = np.random.default_rng(args.seed)
    network = LampPixels().to(device)
    optimiser = torch.optim.AdamW(network.parameters(), lr=.0015)
    schedule = torch.optim.lr_scheduler.CosineAnnealingLR(optimiser, args.epochs*args.steps, eta_min=.00012)
    positives = [i for i, s in enumerate(training) if len(s[2])]
    best_key = None
    summaries = []
    mistakes = []
    for epoch in range(1, args.epochs+1):
        network.train()
        for _ in range(args.steps):
            im, target, code = crop_batch(training, positives, rng, 16, 112, mistakes)
            rgb = im.to(device).float()/255
            rgb = (rgb * torch.empty_like(rgb[:, :, :1, :1]).uniform_(.85, 1.15) +
                   torch.empty_like(rgb[:, :1, :1, :1]).uniform_(-.035, .035)).clamp(0, 1)
            output = network(rgb)
            target = target.to(device).float()
            residual = torch.nn.functional.smooth_l1_loss(output[:, 1].sigmoid(), code.to(device)/4094,
                                                           reduction="none", beta=.025)
            loss = loss_for_lamps(output[:, 0], target) + (target*residual).sum()/target.sum().clamp_min(1)
            optimiser.zero_grad(set_to_none=True)
            loss.backward()
            optimiser.step()
            schedule.step()
        metrics = score(network, validation, device)
        def rank(row):
            return (row["precision"] >= .8, row["f1"])
        chosen = max(metrics, key=rank)
        summaries.append(dict(epoch=epoch, training_negative_patches=len(mistakes), **chosen))
        log.log("validation", "Full lens silhouettes", data=summaries[-1])
        print(epoch, chosen, flush=True)
        if best_key is None or rank(chosen) > best_key:
            best_key = rank(chosen)
            best = summaries[-1]
            torch.save(network.state_dict(), log.run_dir/"lamp_pixels.pt")
        if args.hard_negatives and epoch < args.epochs:
            mistakes = false_positive_patches(network, training, rng, device)
    path = log.run_dir/"lamp_pixels.pt"
    network.load_state_dict(torch.load(path, map_location=device, weights_only=True))
    errors = []
    for start in range(0, len(calibration), 4):
        batch = calibration[start:start+4]
        probs, ranges = predict_lamps(network, [s[0] for s in batch], device)
        for (_, mask, _, depth), prob, pred in zip(batch, probs, ranges):
            found = mask & (np.rint(prob*255) >= best["threshold"])
            if found.any():
                errors.append(np.abs(pred[found] - depth[found]/4094))
    if not errors:
        raise ValueError("No independent calibration support for lamp ranges")
    interval = float(np.quantile(np.concatenate(errors), .9, method="higher"))
    write_json(log.run_dir/"evaluation.json", dict(training=tr, validation=va, range_calibration=ca,
               calibration_pixels=sum(map(len,errors)), lamp_range_interval=interval, anchor_separation_m=separation,
               calibration=definitions[0]["calibration"], side=definitions[0]["size"], best=best, history=summaries,
               sha256=hashlib.sha256(path.read_bytes()).hexdigest()))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--training-set", nargs="+", required=True)
    parser.add_argument("--validation-set", required=True)
    parser.add_argument("--epochs", type=int, default=8)
    parser.add_argument("--steps", type=int, default=100)
    parser.add_argument("--seed", type=int, default=83581)
    parser.add_argument("--hard-negatives", action="store_true", help="Revisit high-confidence background lines on the training blocks")
    args = parser.parse_args()
    if min(args.steps, args.epochs) < 1 or any(not re.fullmatch(r"[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}", s)
                                               for s in [*args.training_set, args.validation_set]):
        parser.error("Expected dataset identifiers and positive training counts")
    log = RunLogger(ROOT/"data/workspace", "drone_lamp_pixels", vars(args))
    print(log.run_id, flush=True)
    try:
        train(args, log)
        log.finish("completed")
    except BaseException as exc:
        log.finish("failed", str(exc))
        raise


if __name__ == "__main__":
    main()
