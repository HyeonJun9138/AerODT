"""Learn visible campus surfaces and calibrated radial range from RGB and measured attitude/height."""

import hashlib
import json
import math
import random
from time import perf_counter

import numpy as np
from PIL import Image
import torch
from torch import nn
from torch.nn import functional as F
from torch.utils.data import Dataset, DataLoader

from .campus_capture import CLASSES, LOG_RANGE, rays, unpack_truth
from .training import UrbanSegmenter


class CampusFrames(Dataset):
    def __init__(self, directory, rows, split):
        self.root = directory / "frames"

        def belongs(row):
            if row["split"] != "val":
                return row["split"] == split
            return split == ("calibration" if int(row["block"].split("_")[1]) >= 3 else "val")

        self.rows = [row for row in rows if belongs(row)]
        self.augment = split == "train"
        self.cache = {}

    def __len__(self):
        return 4 * len(self.rows)

    def __getitem__(self, index):
        frame, lens = divmod(index, 4)
        row = self.rows[frame]
        if frame not in self.cache:
            stem = self.root / row["stem"]
            with Image.open(stem.with_suffix(".jpg")) as a, Image.open(stem.with_suffix(".png")) as b:
                code, classes, _ = unpack_truth(np.asarray(b.convert("RGB")))
                self.cache[frame] = (np.array(a.convert("RGB")), classes, code)
        rgb, classes, code = self.cache[frame]
        side = rgb.shape[0] // 2
        y, x = divmod(lens, 2)
        sl = np.s_[y * side : (y + 1) * side, x * side : (x + 1) * side]
        image = torch.from_numpy(rgb[sl].copy()).permute(2, 0, 1)
        pose = row["pose"]
        h, p, b = pose["altitude_m"], pose["pitch_deg"], pose["roll_deg"]
        if self.augment:
            h += random.gauss(0, 0.13)
            p += random.gauss(0, 0.45)
            b += random.gauss(0, 0.45)
        return (
            image,
            torch.tensor([h, p, b], dtype=torch.float32),
            lens,
            torch.from_numpy(classes[sl].copy()),
            torch.from_numpy(code[sl].astype(np.int32)),
            frame,
        )


def perspective_slopes(size, hfov_deg, device):
    """Image-plane slopes in an equidistant camera. The back hemisphere has no rectilinear image."""
    axis = (torch.arange(size, device=device, dtype=torch.float32) + 0.5) * (2 / size) - 1
    y, x = torch.meshgrid(axis, axis, indexing="ij")
    radius = torch.hypot(x, y)
    theta = radius * math.radians(hfov_deg / 2)
    scale = torch.tan(theta.clamp(max=1.56)) / radius.clamp(min=1e-8)
    return (x * scale).abs(), (y * scale).abs(), theta < math.pi / 2


def camera_augmentation(rgb, slopes):
    """Vary exposure and white balance per lens and score only the visible part of each image."""
    def sample(low, high):
        return torch.empty((len(rgb), 1, 1), device=rgb.device).uniform_(low, high)

    gain = (2 ** sample(-0.65, 0.65))[:, None]
    white = torch.stack((sample(.88, 1.14), sample(.97, 1.03), sample(.87, 1.16)), dim=1)
    image = (rgb.pow(2.2) * white * gain).clamp(0, 1).pow(1 / 2.2)
    slope_x, slope_y, forward = slopes
    tangent = torch.tan(sample(math.radians(29), math.radians(51)))
    coverage = forward & (slope_x < tangent) & (slope_y < tangent / sample(1.25, 1.80))
    keep = (sample(0, 1) >= .18) | coverage
    return image * keep[:, None], keep


class CampusCameraNet(nn.Module):
    def __init__(self, size, rig, clearance):
        super().__init__()
        self.clearance = clearance
        self.register_buffer("directions", torch.from_numpy(rays(size).copy()).permute(0, 3, 1, 2))
        self.register_buffer("offsets", torch.tensor([m["offset_frd_m"] for m in rig["mounts"]]))
        self.trunk = UrbanSegmenter()
        self.trunk.stem[0] = nn.Conv2d(8, 16, 3, padding=1, bias=False)
        self.trunk.output = nn.Conv2d(16, len(CLASSES) + 2, 1)
        self.detail = nn.Sequential(
            nn.Conv2d(8, 8, 3, padding=1), nn.ReLU(), nn.Conv2d(8, len(CLASSES) + 2, 1)
        )
        nn.init.zeros_(self.detail[-1].weight)
        nn.init.zeros_(self.detail[-1].bias)
        self.traffic_appearance = None

    def restore(self, weights):
        if self.traffic_appearance is None and "traffic_appearance.thresholds" in weights:
            from .traffic_appearance import TrafficAppearance
            self.traffic_appearance = TrafficAppearance().to(self.offsets.device)
            self.traffic_appearance.requires_grad_(False).eval()
        elif "traffic_appearance.thresholds" not in weights:
            self.traffic_appearance = None
        self.load_state_dict(weights)

    def train(self, mode=True):
        super().train(mode)
        if self.traffic_appearance is not None:
            self.traffic_appearance.eval()
        return self

    def transfer(self, weights):
        params = self.trunk.state_dict()
        for k, w in weights.items():
            if k in params and params[k].shape == w.shape:
                params[k].copy_(w)
        params["stem.0.weight"].zero_()
        params["stem.0.weight"][:, :3] = weights["stem.0.weight"]
        for k in ("weight", "bias"):
            params["output." + k][:5] = weights["output." + k][:5]
        self.trunk.load_state_dict(params)

    def forward(self, rgb, attitude, lens):
        # Input h is measured above the launch datum. The optical origin also has a physical mount offset.
        d = self.directions[lens]
        h, p, b = attitude[:, :, None, None].unbind(1)
        p = p * (math.pi / 180)
        b = b * (math.pi / 180)
        f, r, z = d.unbind(1)
        cr, sr, cp, sp = torch.cos(b), torch.sin(b), torch.cos(p), torch.sin(p)
        lateral = cr * r - sr * z
        rolled = sr * r + cr * z
        forward = cp * f + sp * rolled
        down = cp * rolled - sp * f
        of, orr, od = self.offsets[lens, :, None, None].unbind(1)
        eye = (h + self.clearance - (cp * (sr * orr + cr * od) - sp * of)).clamp(min=0.025)
        plane = torch.log1p((eye / down.clamp(min=0.0001)).clamp(max=128)) / LOG_RANGE
        height = (torch.log1p(eye) / LOG_RANGE).expand_as(plane)
        features = torch.cat((rgb, torch.stack((forward, lateral, down, plane, height), dim=1)), dim=1)
        coarse = self.trunk(F.avg_pool2d(features, 2))
        raw = F.interpolate(coarse, scale_factor=2, mode="bilinear", align_corners=False) + self.detail(
            features
        )
        logits = raw[:, : len(CLASSES)]
        prob = logits.softmax(1)
        floor = (prob[:, 6] + prob[:, 7] + prob[:, 10]) * (down > 0.01)
        behind = (plane + 0.008).clamp(max=1)
        other = behind * raw[:, len(CLASSES)].sigmoid()
        mean = (floor * plane + (1 - floor) * other).unsqueeze(1)
        scale = 0.002 + 0.28 * raw[:, len(CLASSES) + 1 : len(CLASSES) + 2].sigmoid()
        if self.traffic_appearance is not None:
            logits = self.traffic_appearance.combine(rgb, logits)
        return logits, mean, scale


def small_subject_loss(probabilities, labels, valid):
    """Give small subjects a gradient even when they cover only a few pixels in a batch."""
    ids = labels.new_tensor([CLASSES.index("person"), CLASSES.index("bird")])
    p = probabilities.index_select(1, ids).clamp(1e-6, 1 - 1e-6)
    positive = (labels[:, None] == ids[None, :, None, None]) & valid[:, None]
    count = positive.sum((0, 2, 3))
    missed = (-(1 - p).square() * p.log() * positive).sum((0, 2, 3)) / count.clamp(min=1)
    false = -p.square() * torch.log1p(-p) * (valid[:, None] & ~positive)
    # Penalize the most confident false alarm within each image region, including empty lenses.
    false = F.adaptive_max_pool2d(false, (8, 8)).mean()
    return missed.sum() / (count > 0).sum().clamp(min=1) + false


def retain_subjects(probabilities, teacher_logits, labels, valid):
    """Preserve a correctly identified person or bird and suppress new false alarms on known background."""
    ids = labels.new_tensor([CLASSES.index("person"), CLASSES.index("bird")])
    with torch.no_grad():
        trusted = valid & (teacher_logits.argmax(1) == labels)
        teacher = teacher_logits.softmax(1).index_select(1, ids)
    delta = probabilities.index_select(1, ids) - teacher
    target = labels[:, None] == ids[None, :, None, None]
    positives = trusted[:, None] & target
    count = positives.sum((0, 2, 3))
    loss = ((-delta).relu() * positives).sum((0, 2, 3)) / count.clamp(min=1)
    negatives = (delta-.04).relu() * (trusted[:, None] & ~target)
    return loss.sum() / (count > 0).sum().clamp(min=1) + F.adaptive_max_pool2d(negatives, (8, 8)).mean()


def vehicle_boundary_loss(probability, labels, valid):
    """Balance the two observed sides of a car outline in the native lens projection."""
    car = (labels == CLASSES.index("car")) & valid
    background = ~car & valid
    def adjacent(mask):
        return F.max_pool2d(mask[:, None].float(), 5, stride=1, padding=2)[:, 0] > 0
    inside = car & adjacent(background)
    outside = background & adjacent(car)
    p = probability.clamp(1e-6, 1-1e-6)
    return -.5 * ((p.log()*inside).sum()/inside.sum().clamp(min=1)
                  + (torch.log1p(-p)*outside).sum()/outside.sum().clamp(min=1))


def metric_range_loss(prediction, target, valid):
    """Give each occupied evaluation interval equal weight in metres despite unequal pixel counts."""
    measured = torch.expm1(target * LOG_RANGE)
    estimated = torch.expm1(prediction * LOG_RANGE)
    error = F.smooth_l1_loss(estimated, measured, reduction="none", beta=0.5)
    total = error.new_zeros(())
    intervals = error.new_zeros(())
    for low, high in ((2, 20), (20, 40)):
        mask = valid & (measured >= low) & (measured < high)
        count = mask.sum()
        total = total + (error * mask).sum() / count.clamp(min=1)
        intervals = intervals + (count > 0)
    return total / intervals.clamp(min=1)


def range_score(metrics):
    return sum(math.log1p(metrics["range"][s]["mae_m"]) for s in ("2–20", "20–40"))


def improves_incumbent(metrics, incumbent):
    protected = (("person",0.),("bird",0.),("car",.005),("road",.005))
    retained = all((metrics["iou"].get(kind) or 0) >= score-tolerance
                   for kind,tolerance in protected if (score := incumbent["iou"].get(kind)) is not None)
    return (range_score(metrics) < range_score(incumbent)
            and metrics["mean_iou"] >= incumbent["mean_iou"] - .005
            and retained)


def validation_weights(model, initial, fitted, loader, device):
    """Select one checkpoint using validation blocks, before calibration or testing."""
    from .campus_validation import evaluate

    def weights(fraction):
        if fraction == 0:
            return initial
        if fraction == 1:
            return fitted
        return {key: torch.lerp(initial[key], value, fraction) if value.is_floating_point() else value
                for key, value in fitted.items()}

    results = {}
    for fraction in (0, .25, .5, .75, 1):
        model.load_state_dict(weights(fraction))
        results[fraction] = evaluate(model, loader, device)
    candidates = [f for f in results if f and improves_incumbent(results[f], results[0])]
    chosen = 1
    if candidates:
        best_iou = max(results[f]["mean_iou"] for f in candidates)
        comparable = [f for f in candidates if results[f]["mean_iou"] >= best_iou - .005]
        chosen = min(comparable, key=lambda f: range_score(results[f]))
    model.load_state_dict(weights(chosen))
    return chosen, results


def export_campus_camera(model, inputs, target):
    class CameraPrediction(nn.Module):
        def __init__(self, network):
            super().__init__()
            self.network = network

        def forward(self, rgb, attitude, lens):
            logits, dist, sigma = self.network(rgb, attitude, lens)
            confidence, classes = logits.softmax(1).max(1)
            return classes.to(torch.uint8), dist[:, 0], sigma[:, 0], confidence

    deployment = CameraPrediction(model).eval()
    names = ["rgb", "attitude", "lens", "classes", "log_range_129", "scale", "confidence"]
    torch.onnx.export(
        deployment,
        inputs,
        target,
        opset_version=17,
        input_names=names[:3],
        output_names=names[3:],
        dynamic_axes={k: {0: "camera"} for k in names},
    )
    import onnxruntime as ort

    opt = ort.SessionOptions()
    opt.intra_op_num_threads = 3
    engine = ort.InferenceSession(str(target), sess_options=opt, providers=["CPUExecutionProvider"])
    pred = engine.run(None, {k: x.numpy() for k, x in zip(names, inputs)})
    with torch.inference_mode():
        ref = deployment(*inputs)
    if np.mean(ref[0].numpy() != pred[0]) > 0.00005:
        raise ValueError("ONNX disagrees on semantic labels")
    for a, b in zip(ref[1:], pred[1:]):
        np.testing.assert_allclose(a.numpy(), b, rtol=0.001, atol=0.0012)
    return hashlib.sha256(target.read_bytes()).hexdigest()


def train_campus(directory, rows, run, registry, epochs, seed, status, checkpoint=None):
    from .campus_validation import evaluate, calibrate, compare_legacy, write_gallery

    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    torch.set_num_threads(3)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    definition = json.loads((directory / "campus_capture.json").read_bytes())
    size = definition["size"]
    rig = definition["calibration"]
    clearance = definition["body_clearance_m"]
    sets = {s: CampusFrames(directory, rows, s) for s in ("train", "val", "calibration", "test")}
    loaders = {
        s: DataLoader(ds, batch_size=12 if device.type == "cuda" else 4, shuffle=s == "train")
        for s, ds in sets.items()
    }
    legacy = json.loads((registry / "active.json").read_bytes())
    legacy_dir = run.parent / legacy["run_id"]
    previous_path = registry / "campus_active.json"
    previous = json.loads(previous_path.read_bytes()) if previous_path.exists() else None
    model = CampusCameraNet(size, rig, clearance)
    initial = None
    if previous and previous["size"] == size and previous["calibration"] == rig:
        initial = torch.load(run.parent / previous["run_id"] / "best.pt", weights_only=True, map_location="cpu")
        model.restore(initial)
    elif (legacy_dir / "best.pt").exists():
        model.transfer(torch.load(legacy_dir / "best.pt", weights_only=True, map_location="cpu"))
    model = model.to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=0.00055 if previous else 0.001)
    schedule = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, epochs, eta_min=0.00007)
    weights = torch.tensor([0.35, 3, 2.2, 4, 1.2, 1.1, 0.7, 1.1, 3, 3, 1.1, 2.5, 2.5], device=device)
    slopes = perspective_slopes(size, rig["hfov_deg"], device)
    history = []
    training_epochs = epochs
    if checkpoint:
        checkpoint_run, prior = checkpoint
        if not previous or prior.get("incumbent_run_id") != previous["run_id"] or initial is None:
            raise ValueError("Checkpoint and deployed parent do not share the same camera model")
        if prior.get("weight_interpolation") and not (checkpoint_run / "fitted.pt").is_file():
            raise ValueError("Original fine-tuned weights are unavailable for this checkpoint")
        history = prior["history"]
        training_epochs = 0
        status("selection", checkpoint_run=checkpoint_run.name)
    best = math.inf
    teacher = None
    if training_epochs and initial is not None:
        teacher = CampusCameraNet(size, rig, clearance)
        teacher.restore(initial)
        teacher.to(device).eval().requires_grad_(False)
    for epoch in range(1, training_epochs + 1):
        model.train()
        total = 0.0
        start = perf_counter()
        for im, pose, lens, label, code, _ in loaders["train"]:
            rgb = im.to(device).float() / 255
            rgb, coverage = camera_augmentation(rgb, slopes)
            y = label.to(device).long()
            code = code.to(device)
            pose, lens = pose.to(device), lens.to(device)
            logits, mean, sigma = model(rgb, pose, lens)
            valid = (code > 0) & coverage
            semantic = F.cross_entropy(logits, y.masked_fill(~valid, 255), ignore_index=255, weight=weights)
            z = (code / 4094).clamp(0, 1)
            finite = valid & (code < 4094) & (y > 0)
            importance = weights[y] * finite * (0.5 + (z < 0.78).float())
            error = (mean[:, 0] - z).abs()
            dist = (
                F.smooth_l1_loss(mean[:, 0], z, reduction="none", beta=0.018) * importance
            ).sum() / importance.sum().clamp(min=1)
            scale = sigma[:, 0]
            nll = ((error.detach() / scale + scale.log()) * importance).sum() / importance.sum().clamp(min=1)
            probs = logits.softmax(1)
            one = F.one_hot(y, len(CLASSES)).permute(0, 3, 1, 2) * valid[:, None]
            seen = one.sum((0, 2, 3))
            dice = (2 * (one * probs).sum((0, 2, 3)) + 1) / (
                seen + (probs * valid[:, None]).sum((0, 2, 3)) + 1
            )
            small = small_subject_loss(probs, y, valid)
            metric = metric_range_loss(mean[:, 0], z, finite)
            boundary = vehicle_boundary_loss(probs[:, CLASSES.index("car")], y, valid)
            loss = (semantic + 3.8 * dist + .045 * metric + .055 * nll
                    + .34 * (1 - dice[seen > 40].mean()) + .11 * small + .10 * boundary)
            if teacher is not None:
                with torch.no_grad():
                    prior_logits = teacher(rgb, pose, lens)[0]
                loss = loss + .32 * retain_subjects(probs, prior_logits, y, valid)
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            optimizer.step()
            total += float(loss.detach()) * len(rgb)
        schedule.step()
        val = evaluate(model, loaders["val"], device, step=3)
        near, far = (val["range"][s]["mae_m"] for s in ("2–20", "20–40"))
        quality = math.log1p(near) + 0.65 * math.log1p(far) - 0.55 * val["mean_iou"]
        entry = dict(
            epoch=epoch,
            loss=total / len(sets["train"]),
            near_mae_m=near,
            far_mae_m=far,
            miou=val["mean_iou"],
            wall_s=round(perf_counter() - start, 1),
        )
        history.append(entry)
        status("training", **entry, device=str(device))
        if quality < best:
            best = quality
            torch.save(model.state_dict(), run / "fitted.pt")
    fitted_path = (checkpoint[0] if checkpoint else run) / "fitted.pt"
    if checkpoint and not fitted_path.is_file():
        fitted_path = checkpoint[0] / "best.pt"
    fitted_hash = hashlib.sha256(fitted_path.read_bytes()).hexdigest()
    if checkpoint and prior.get("fitted_sha256", fitted_hash) != fitted_hash:
        raise ValueError("Fine-tuned checkpoint checksum mismatch")
    fitted = torch.load(fitted_path, map_location="cpu", weights_only=True)
    interpolation = None
    if initial is not None:
        status("selection")
        fraction, choices = validation_weights(model, initial, fitted, loaders["val"], device)
        interpolation = dict(selected_fraction=fraction, validation=[
            dict(fitted_fraction=f, near_mae_m=r["range"]["2–20"]["mae_m"], far_mae_m=r["range"]["20–40"]["mae_m"],
                 mean_iou=r["mean_iou"], iou=r["iou"]) for f, r in choices.items()
        ])
    else:
        model.load_state_dict(fitted)
    torch.save(model.state_dict(), run / "best.pt")
    status("calibration")
    intervals = calibrate(model, loaders["calibration"], device)
    val = evaluate(model, loaders["val"], device, intervals)
    test = evaluate(model, loaders["test"], device, intervals)
    status("comparison")
    base_val, base_test = compare_legacy(legacy, legacy_dir, loaders, device)
    write_gallery(model, sets["test"], device, run / "comparison.jpg")
    report = dict(
        run_id=run.name,
        dataset=directory.name,
        size=size,
        classes=CLASSES,
        metric_range_training=dict(intervals_m=[[2,20],[20,40]], smooth_l1_beta_m=.5, weight_per_m=.045),
        camera_augmentation=dict(exposure_ev=[-.65, .65], linear_white_balance=[[.88,1.14],[.97,1.03],[.87,1.16]],
                                 perspective_probability=.18, perspective_hfov_deg=[58,102], aspect=[1.25,1.8]),
        history=history,
        calibration=intervals,
        validation=val,
        test=test,
        legacy={"run_id": legacy["run_id"], "validation": base_val, "test": base_test},
        exposures={k: len(v.rows) for k, v in sets.items()},
        blocks={k: sorted({r["block"] for r in v.rows}) for k, v in sets.items()},
        range_unit="radial metres",
        pose_source="capture attitude and launch-relative height; training includes attitude/height perturbations",
        small_subject_training="person and bird foreground focal loss with regional hard negatives",
        car_boundary_training="class-balanced two-pixel interior and exterior of observed vehicle outlines",
    )
    if interpolation is not None:
        report["weight_interpolation"] = interpolation
    if teacher is not None:
        report["subject_retention"] = dict(parent_run=previous["run_id"], classes=["person", "bird"],
                                          loss_weight=.32, background_margin=.04)
    if checkpoint:
        report["checkpoint_run"] = checkpoint[0].name
        report["checkpoint_sha256"] = fitted_hash
        for field in ("metric_range_training", "camera_augmentation", "small_subject_training", "car_boundary_training", "pose_source", "subject_retention"):
            if field in prior:
                report[field] = prior[field]
            else:
                report.pop(field, None)
    else:
        report["fitted_sha256"] = fitted_hash
    status("export")
    model.eval().cpu()
    sample = next(iter(loaders["test"]))
    inputs = (sample[0][:4].float() / 255, sample[1][:4], sample[2][:4])
    target = run / "model.onnx"

    checksum = export_campus_camera(model, inputs, target)
    report["sha256"] = checksum
    selected = all(val["range"][s]["mae_m"] < base_val["range"][s]["mae_m"] for s in ("2–20", "20–40"))
    if previous:
        report["incumbent_run_id"] = previous["run_id"]
        if initial is not None:
            prev_val = choices[0]
        else:
            if previous["size"] != size:
                raise ValueError("Re-evaluate both spatial resolutions before selecting a new model")
            incumbent = CampusCameraNet(size, rig, clearance).to(device)
            incumbent.restore(torch.load(run.parent / previous["run_id"] / "best.pt", map_location=device, weights_only=True))
            prev_val = evaluate(incumbent, loaders["val"], device)
        report["incumbent_validation"] = prev_val
        selected = selected and improves_incumbent(val, prev_val)
    report["selected"] = selected
    entry = dict(
        run_id=run.name,
        sha256=checksum,
        schema_version=3,
        size=size,
        classes=CLASSES,
        intervals=intervals["factors"],
        calibration=rig,
    )
    return report, entry if selected else None
