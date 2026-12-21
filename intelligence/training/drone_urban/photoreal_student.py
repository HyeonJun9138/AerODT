"""A fast student of the photographic repainting: from the 3D picture and the scene's class map to the photograph.

photoreal_view.py repaints a picture in about 5.5 s with SDXL. The student learns the same mapping from pairs it
made (photoreal_view.py --every n --save) and draws a picture in a few milliseconds, so the reality view could show
it live. It sees what the scene says each pixel is (the class map), so a lake stays a lake and a road user stays
where the 3D scene put it, and it is one fixed function of its input, so a film of it does not flicker the way
pictures repainted one by one from noise do.

    python -m intelligence.training.drone_urban.photoreal_student train <dataset> <output> [--runs train_00_*,train_04_*] [--rgb-only]
    python -m intelligence.training.drone_urban.photoreal_student film <checkpoint> <run folder> <output> --film 300 450
    python -m intelligence.training.drone_urban.photoreal_student export <checkpoint> <model.onnx>

`--rgb-only` trains a student of the 3D picture alone, without the class map: a live view then needs nothing but the
picture it already draws. A checkpoint says which input it takes (`definition["channels"]`, 3 or 3 + classes), and
`film`, `export` and `takes_classes` follow it.

Losses: L1 on the pixels, the distance of frozen DINOv2-small patch features (the same encoder as the generative
view, already under data/workspace/models/drone_urban/pretrained), and a patch discriminator (hinge) after a
warm-up, which keeps surfaces sharp rather than averaged.

Learning from real photographs (2026-12-12 evening, the user: the photograph should look better than the simulation,
buildings as real buildings, learned from real photographs and not only of this campus). `--real` takes real
photographs of city streets and facades (data/workspace/datasets/real_photos/prepared): part of every batch is a real
photograph made to look as the 3D scene draws a place (`simulated`: its surfaces' fine detail smoothed away, its
colours a little off) with the real photograph to give back, so the student learns to put real detail (windows,
materials, the grain of a road) on surfaces drawn plainly. `--realism` adds a second patch discriminator that knows
only real photographs and judges the student's pictures of the 3D scene against them. `--layers` takes the DINOv2
distance at several depths (the early ones hold texture), `--matching` the distance of the discriminator's own
features (as pix2pixHD), and `--photo` names which repainting the pairs learn from (`city896`: photoreal_view.py
--look city).
"""
import argparse
import json
from pathlib import Path
import random
import time

import numpy as np
from PIL import Image
import torch
from torch import nn
import torch.nn.functional as F
from torch.utils.data import DataLoader, Dataset

ROOT = Path(__file__).resolve().parents[3]
PRETRAINED = ROOT / "data/workspace/models/drone_urban/pretrained/huggingface"
# The scene's classes (photoreal_view.CLASSES) in input channel order.
CLASS_ORDER = (0, 2, 4, 5, 6, 7, 8, 15)
SIZE = (896, 512)


def class_planes(labels):
    """One plane per class of the scene's class map (sixteen times the class in red)."""
    planes = np.zeros((len(CLASS_ORDER),) + labels.shape, np.float32)
    for index, label in enumerate(CLASS_ORDER):
        planes[index] = labels == label
    return planes


def read_classes(path):
    return np.round(np.asarray(Image.open(path).convert("RGB"))[:, :, 0] / 16).astype(np.uint8)


def inputs(picture, labels):
    """The student's input: the 3D picture in -1..1 and, unless `labels` is None, the class planes:
    (3 + classes, h, w) or (3, h, w)."""
    rgb = np.asarray(picture.convert("RGB"), np.float32).transpose(2, 0, 1) / 127.5 - 1
    return rgb if labels is None else np.concatenate([rgb, class_planes(labels)])


def takes_classes(student):
    """Whether a student reads the class planes beside the picture."""
    return student.definition["channels"] > 3


BUILDING = 5


def softened(picture, building, sigma):
    """`picture` (h, w, 3, float) with the finest texture of its buildings taken away: blurred (Gaussian, `sigma`
    pixels) from building pixels alone inside the buildings, so that their outlines stay sharp. The city teacher gives
    nearly every building upright fins, each time elsewhere, and a student learned scratches from them (2026-12-13,
    real/probe-3-buildings.jpg)."""
    import cv2
    inside = building.astype(np.float32)
    total = cv2.GaussianBlur(picture * inside[..., None], (0, 0), sigma)
    weight = cv2.GaussianBlur(inside, (0, 0), sigma)[..., None]
    return np.where(inside[..., None] > 0, total / np.maximum(weight, 1e-3), picture).astype(picture.dtype)


class Pairs(Dataset):
    """3D picture, class map (unless `classes` is False) and repainted picture of every exposure that has them all,
    cut into crops. `photo` names the repainting (<frame>_<photo>.jpg). With `soften` the repainting's buildings are
    blurred by that many pixels (`softened`). With `buildings` the buildings are taken from another repainting where
    the exposure has it (<frame>_<buildings>.jpg, e.g. photo896: the campus look keeps each building's own windows the
    same from every side, where the city look paints new ones each time). Both need the class map, also for a student
    of the picture alone."""

    def __init__(self, folder, patterns, crop=(448, 256), flips=True, classes=True, photo="photo896", soften=0.,
                 buildings=None, taken=(BUILDING,)):
        self.crop, self.flips, self.classes, self.soften, self.items = crop, flips, classes, soften, []
        # `taken`: the classes taken from the other repainting (buildings, and trees too where the city look paints
        # them in autumn colours).
        self.buildings, self.taken = buildings, tuple(taken)
        for pattern in patterns:
            for painted in sorted(Path(folder).glob(f"{pattern}/frames/*_{photo}.jpg")):
                stem = painted.name.split("_")[0]
                chase, labels = painted.with_name(f"{stem}_chase896.jpg"), painted.with_name(f"{stem}_class896.png")
                if chase.exists() and (labels.exists() or not (classes or soften or buildings)):
                    self.items.append((chase, labels, painted))
        if not self.items:
            raise ValueError(f"No pairs under {folder} for {patterns}")

    def __len__(self):
        return len(self.items)

    def __getitem__(self, index):
        chase, classes, photo = self.items[index]
        labels = read_classes(classes) if self.classes or self.soften or self.buildings else None
        x = inputs(Image.open(chase), labels if self.classes else None)
        picture = np.asarray(Image.open(photo).convert("RGB"), np.float32)
        other = photo.with_name(f"{photo.name.split('_')[0]}_{self.buildings}.jpg") if self.buildings else None
        if other is not None and other.exists():
            import cv2
            weight = cv2.GaussianBlur(np.isin(labels, self.taken).astype(np.float32), (0, 0), 1.)[..., None]
            picture = picture * (1 - weight) + np.asarray(Image.open(other).convert("RGB"), np.float32) * weight
        if self.soften:
            picture = softened(picture, labels == BUILDING, self.soften)
        y = picture.transpose(2, 0, 1) / 127.5 - 1
        w, h = self.crop
        top, left = random.randrange(0, x.shape[1] - h + 1, 8), random.randrange(0, x.shape[2] - w + 1, 8)
        x, y = x[:, top:top + h, left:left + w], y[:, top:top + h, left:left + w]
        if self.flips and random.random() < .5:
            x, y = x[:, :, ::-1], y[:, :, ::-1]
        return torch.from_numpy(np.ascontiguousarray(x)), torch.from_numpy(np.ascontiguousarray(y))


def smeared(image, rng):
    """`image` (h, w, 3, float 0..1) with its texture drawn out along one direction over a soft patch of it, as the 3D
    scene draws a facade photograph projected onto a wall it saw at a slant (the streaks in the walls of
    real/review-1/closeups.jpg). Mostly up and down, as on walls. A student taught on such pairs takes a streak for a
    fault of the picture to paint over, not for detail to sharpen."""
    import cv2
    h, w = image.shape[:2]
    length = int(rng.uniform(7, 31)) | 1
    angle = np.radians(rng.normal(90, 15) if rng.random() < .6 else rng.uniform(0, 180))
    kernel = np.zeros((length, length), np.float32)
    middle = length // 2
    dx, dy = np.cos(angle) * middle, np.sin(angle) * middle
    cv2.line(kernel, (round(middle - dx), round(middle - dy)), (round(middle + dx), round(middle + dy)), 1., 1, cv2.LINE_AA)
    kernel /= kernel.sum()
    streaks = cv2.filter2D(image, -1, kernel, borderType=cv2.BORDER_REFLECT)
    # The patch: noise of a few cells blown up smoothly, cut at a share of the picture with a soft edge.
    field = cv2.resize(rng.random((max(2, h // 64), max(2, w // 64))).astype(np.float32), (w, h), interpolation=cv2.INTER_CUBIC)
    cover = rng.uniform(.25, .75)
    mask = np.clip((field - np.quantile(field, 1 - cover)) * 8 + .5, 0, 1)[..., None]
    return image * (1 - mask) + streaks * mask


def simulated(picture, rng, look="mild"):
    """A real photograph made to look as the 3D scene draws a place: uint8 (h, w, 3) in and out.

    The 3D scene draws the ground and the buildings with photographs of too few pixels (an aerial photograph
    stretched over the ground, a facade photograph over a wall) and the shading of its lights. So the photograph is
    seen as a much smaller picture blown up again, mixed with an edge-preserving smoothing of itself that keeps the
    outlines of things, and its colours are put a little off (saturation, contrast, a cast), as the scene's own
    lighting and textures put them (real/simulated-look-2.jpg).

    `look="sim"` draws it nearer to the scene's faults (2026-12-13): texture drawn out in streaks over part of the
    picture (`smeared`) and fine detail lost at up to twelve times smaller (against seven)."""
    import cv2
    image = picture.astype(np.float32) / 255
    h, w = image.shape[:2]
    if look == "sim":
        image = smeared(image, rng)
    # The smoothing is done on a picture of half the size: what is a few pixels across (a window, a kerb) goes with
    # the texture, what is larger keeps its outline.
    half = cv2.resize(image, (max(8, w // 2), max(8, h // 2)), interpolation=cv2.INTER_AREA)
    if rng.random() < .5:
        base = cv2.bilateralFilter(half, 0, rng.uniform(.15, .35), rng.uniform(2.5, 5.))
    else:
        base = cv2.edgePreservingFilter((half * 255).astype(np.uint8), flags=cv2.RECURS_FILTER,
                                        sigma_s=rng.uniform(25, 70), sigma_r=rng.uniform(.3, .6)).astype(np.float32) / 255
    base = cv2.resize(base, (w, h), interpolation=cv2.INTER_LINEAR)
    shrink = float(np.exp(rng.uniform(np.log(3.5), np.log(12.)))) if look == "sim" else rng.uniform(3.5, 7.)
    small = cv2.resize(image, (max(8, round(w / shrink)), max(8, round(h / shrink))), interpolation=cv2.INTER_AREA)
    small = cv2.resize(small, (w, h), interpolation=cv2.INTER_LINEAR)
    share = rng.uniform(.35, .75)
    out = share * small + (1 - share) * base
    # Colours a little off, no more: a student taught to undo large shifts moves the scene's own colours too
    # (2026-12-12: the lake went black and the grass brown).
    gray = out.mean(2, keepdims=True)
    out = gray + (out - gray) * rng.uniform(.88, 1.15)
    out = (out - .5) * rng.uniform(.94, 1.06) + .5 + rng.uniform(-.015, .015, 3).astype(np.float32)
    return np.clip(out * 255 + .5, 0, 255).astype(np.uint8)


class RealPairs(Dataset):
    """Real photographs (tools/prepare_real_photos.py: <folder>/<set>/*.jpg) cut into crops at a scale of 0.62 to 1 of
    their prepared size, each with itself made to look as the 3D scene draws it (`simulated`)."""

    def __init__(self, folder, crop=(448, 256), sets=("uavid", "visdrone", "facade"), look="mild"):
        self.crop, self.files, self.sets, self.look = crop, [], [], look
        for name in sets:
            found = sorted((Path(folder) / name).glob("*.jpg"))
            self.files += found
            self.sets += [name] * len(found)
        if not self.files:
            raise ValueError(f"No real photographs under {folder}")

    def weights(self, shares):
        """Sampling weights that draw each set by its share ({"uavid": .5, ...}) whatever its size."""
        counts = {name: self.sets.count(name) for name in set(self.sets)}
        return [shares.get(name, 0) / counts[name] for name in self.sets]

    def __len__(self):
        return len(self.files)

    def __getitem__(self, index):
        rng = np.random.default_rng()
        picture = Image.open(self.files[index]).convert("RGB")
        w, h = self.crop
        scale = max(rng.uniform(.62, 1.), w / picture.width, h / picture.height)
        picture = picture.resize((max(w, round(picture.width * scale)), max(h, round(picture.height * scale))), Image.BICUBIC)
        top, left = int(rng.integers(0, picture.height - h + 1)), int(rng.integers(0, picture.width - w + 1))
        y = np.asarray(picture.crop((left, top, left + w, top + h)))
        if rng.random() < .5:
            y = y[:, ::-1]
        y = np.ascontiguousarray(y)
        x = simulated(y, rng, self.look)
        tensor = lambda a: torch.from_numpy(a.astype(np.float32).transpose(2, 0, 1) / 127.5 - 1)
        return tensor(x), tensor(y)


def block(cin, cout, stride=1):
    return nn.Sequential(nn.Conv2d(cin, cout, 3, stride, 1), nn.GroupNorm(8, cout), nn.SiLU(),
                         nn.Conv2d(cout, cout, 3, 1, 1), nn.GroupNorm(8, cout), nn.SiLU())


class Residual(nn.Module):
    def __init__(self, width):
        super().__init__()
        self.body = nn.Sequential(nn.Conv2d(width, width, 3, 1, 1), nn.GroupNorm(8, width), nn.SiLU(),
                                  nn.Conv2d(width, width, 3, 1, 1), nn.GroupNorm(8, width))

    def forward(self, x):
        return F.silu(x + self.body(x))


class Student(nn.Module):
    """A U-Net over a sixteenth of the picture at its narrowest, with the 3D picture added back at the end."""

    def __init__(self, channels=3 + len(CLASS_ORDER), widths=(32, 64, 128, 192, 256), middle=4):
        super().__init__()
        self.definition = dict(channels=channels, widths=list(widths), middle=middle)
        self.down = nn.ModuleList([block(channels, widths[0])] +
                                  [block(widths[i], widths[i + 1], 2) for i in range(len(widths) - 1)])
        self.middle = nn.Sequential(*[Residual(widths[-1]) for _ in range(middle)])
        self.up = nn.ModuleList([block(widths[i + 1] + widths[i], widths[i]) for i in reversed(range(len(widths) - 1))])
        self.out = nn.Conv2d(widths[0], 3, 3, 1, 1)
        nn.init.zeros_(self.out.weight)
        nn.init.zeros_(self.out.bias)

    def forward(self, x):
        skips = []
        h = x
        for layer in self.down:
            h = layer(h)
            skips.append(h)
        h = self.middle(skips.pop())
        for layer in self.up:
            skip = skips.pop()
            h = layer(torch.cat([F.interpolate(h, size=skip.shape[-2:], mode="bilinear", align_corners=False), skip], 1))
        return torch.tanh(x[:, :3] + self.out(h))


class Critic(nn.Module):
    """A patch discriminator: real or student for every patch of about 70 pixels, given the input beside it (or, made
    with the picture's channels alone and called without `y`, of the picture alone)."""

    def __init__(self, channels=3 + len(CLASS_ORDER) + 3):
        super().__init__()
        norm = nn.utils.spectral_norm
        self.net = nn.Sequential(
            norm(nn.Conv2d(channels, 64, 4, 2, 1)), nn.LeakyReLU(.2),
            norm(nn.Conv2d(64, 128, 4, 2, 1)), nn.LeakyReLU(.2),
            norm(nn.Conv2d(128, 256, 4, 2, 1)), nn.LeakyReLU(.2),
            norm(nn.Conv2d(256, 256, 4, 1, 1)), nn.LeakyReLU(.2),
            norm(nn.Conv2d(256, 1, 4, 1, 1)))

    def forward(self, x, y=None):
        return self.net(x if y is None else torch.cat([x, y], 1))

    def features(self, x, y=None):
        """The score and what each layer saw (after its activation), for feature matching."""
        h, seen = x if y is None else torch.cat([x, y], 1), []
        for layer in self.net:
            h = layer(h)
            if isinstance(layer, nn.LeakyReLU):
                seen.append(h)
        return h, seen


def finest(picture):
    """How strong the finest texture of a batch of pictures (-1..1) is, cell by cell (16 pixels): the root mean
    square of a band of Gaussian differences (sigma 0.5 and 1.3 pixels: periods of about 3 to 7 pixels) of the grey
    picture. The round-1 student scratched walls with this band (1.3 to 1.6 times the 3D picture's, the city
    teacher's 0.9 times, 2026-12-13)."""
    grey = picture.float().mean(1, keepdim=True)

    def blurred(x, sigma):
        radius = max(1, round(3 * sigma))
        taps = torch.arange(-radius, radius + 1, device=x.device, dtype=torch.float32)
        kernel = torch.exp(-taps ** 2 / (2 * sigma ** 2))
        kernel = kernel / kernel.sum()
        x = F.conv2d(F.pad(x, (radius, radius, 0, 0), mode="reflect"), kernel.view(1, 1, 1, -1))
        return F.conv2d(F.pad(x, (0, 0, radius, radius), mode="reflect"), kernel.view(1, 1, -1, 1))
    band = blurred(grey, .5) - blurred(grey, 1.3)
    return F.avg_pool2d(band ** 2, 16).add(1e-8).sqrt()


class Features(nn.Module):
    """Frozen DINOv2-small patch tokens, for a distance between pictures that cares for what is in them."""

    def __init__(self, device):
        super().__init__()
        from transformers import AutoModel
        self.encoder = AutoModel.from_pretrained("facebook/dinov2-small", cache_dir=PRETRAINED).to(device).eval()
        self.encoder.requires_grad_(False)
        self.register_buffer("mean", torch.tensor([.485, .456, .406], device=device).view(1, 3, 1, 1))
        self.register_buffer("std", torch.tensor([.229, .224, .225], device=device).view(1, 3, 1, 1))

    def forward(self, picture, layers=None):
        """The last layer's patch tokens, or with `layers` (indices into the encoder's hidden states) a list of each."""
        h, w = picture.shape[-2:]
        x = F.interpolate((picture + 1) / 2, size=(h // 14 * 14, w // 14 * 14), mode="bilinear", align_corners=False)
        if layers:
            states = self.encoder(pixel_values=(x - self.mean) / self.std, output_hidden_states=True).hidden_states
            return [states[layer][:, 1:] for layer in layers]
        return self.encoder(pixel_values=(x - self.mean) / self.std).last_hidden_state[:, 1:]


def train(args):
    device = "cuda"
    output = Path(args.output)
    output.mkdir(parents=True, exist_ok=True)
    torch.manual_seed(0)
    random.seed(0)
    data = Pairs(args.dataset, args.runs.split(","), crop=tuple(args.crop), classes=not args.rgb_only, photo=args.photo,
                 soften=args.soften_buildings, buildings=args.buildings_from,
                 taken=[int(label) for label in args.taken_classes.split(",")])
    # Real photographs (--real): a share of every batch, each set (a folder of --real) drawn by its own share whatever
    # its size; only the sets --real-sets names are read.
    shares = {name: float(share) for name, share in (item.split(":") for item in args.real_sets.split(","))}
    real = RealPairs(args.real, crop=tuple(args.crop), sets=tuple(shares), look=args.degrade) if args.real else None
    if real is not None and not args.rgb_only:
        raise SystemExit("--real needs --rgb-only: a real photograph has no class map")
    real_count = min(args.batch - 1, max(1, round(args.batch * args.real_share))) if real is not None else 0
    # --real-judge-only: the real photographs go to the judge of real photographs alone, beside a whole batch of pairs.
    loader = DataLoader(data, batch_size=args.batch if args.real_judge_only else args.batch - real_count, shuffle=True,
                        num_workers=args.workers, drop_last=True, pin_memory=True, persistent_workers=args.workers > 0)
    real_batches = None
    if real is not None:
        sampler = torch.utils.data.WeightedRandomSampler(real.weights(shares), num_samples=10 ** 7, replacement=True)
        real_batches = iter(DataLoader(real, batch_size=real_count, sampler=sampler, num_workers=args.workers,
                                       drop_last=True, pin_memory=True, persistent_workers=args.workers > 0))
    layers = [int(layer) for layer in args.layers.split(",")] if args.layers else None
    channels = 3 if args.rgb_only else 3 + len(CLASS_ORDER)
    widths = tuple(int(w) for w in args.widths.split(","))
    start = torch.load(args.init, map_location="cpu") if args.init else None
    if start is not None:
        # Carried on from a trained student and its critic (--init), with the shape it was trained with.
        if start["definition"]["channels"] != channels:
            raise SystemExit("--init is a student of other inputs than --rgb-only says")
        widths = tuple(start["definition"]["widths"])
    student, critic, features = Student(channels, widths).to(device), Critic(channels + 3).to(device), Features(device)
    # --distil: a smaller, quicker student learns what a trained one paints (its picture is the target of every
    # exposure), so that the live view costs the GPU less (2026-12-13, the stutter with the photoreal view on).
    teacher = None
    if args.distil:
        teacher, _ = load(args.distil, device)
        teacher.requires_grad_(False)
        if teacher.definition["channels"] != channels:
            raise SystemExit("--distil is a student of other inputs than this one")
    # The judge of real photographs: it sees the picture alone.
    realist = Critic(3).to(device) if args.realism > 0 else None
    if start is not None:
        student.load_state_dict(start["student"])
        critic.load_state_dict(start["critic"])
        if realist is not None and start.get("realist"):
            realist.load_state_dict(start["realist"])
    opt_g = torch.optim.AdamW(student.parameters(), lr=args.rate, betas=(.5, .99), weight_decay=0.)
    opt_d = torch.optim.AdamW(critic.parameters(), lr=args.rate, betas=(.5, .99), weight_decay=0.)
    opt_r = torch.optim.AdamW(realist.parameters(), lr=args.rate, betas=(.5, .99), weight_decay=0.) if realist else None
    settings = dict(vars(args), dataset=str(args.dataset), output=str(output), pairs=len(data),
                    real=str(args.real) if args.real else None, real_photographs=len(real) if real else 0,
                    real_per_batch=real_count, init=str(args.init) if args.init else None, widths=",".join(map(str, widths)),
                    distil=str(args.distil) if args.distil else None)
    (output / "settings.json").write_text(json.dumps(settings, indent=1) + "\n", encoding="utf8")
    print(f"pairs {len(data)} | student {sum(p.numel() for p in student.parameters()) / 1e6:.1f}M parameters", flush=True)
    step, began, recent = 0, time.time(), []
    with (output / "log.jsonl").open("a", encoding="utf8") as log:
        while step < args.steps:
            for x, y in loader:
                x, y = x.to(device, non_blocking=True), y.to(device, non_blocking=True)
                if teacher is not None:
                    with torch.no_grad(), torch.autocast("cuda", dtype=torch.bfloat16):
                        y = teacher(x).float().clamp(-1, 1)
                scene_count = len(x)
                judged = None
                if real_batches is not None:
                    xr, yr = next(real_batches)
                    if args.real_judge_only:
                        judged = yr.to(device, non_blocking=True)
                    else:
                        x, y = torch.cat([x, xr.to(device, non_blocking=True)]), torch.cat([y, yr.to(device, non_blocking=True)])
                        judged = y[scene_count:]
                adversarial = step >= args.warmup
                matching = realism = torch.zeros((), device=device)
                with torch.autocast("cuda", dtype=torch.bfloat16):
                    fake = student(x)
                    pixel = (fake.float() - y).abs().mean()
                    if layers:
                        feature = sum((a - b).pow(2).mean() for a, b in zip(features(fake.float(), layers), features(y, layers))) / len(layers)
                    else:
                        feature = (features(fake.float()) - features(y)).pow(2).mean()
                    loss = pixel + args.feature * feature
                    # The colours held at an eighth of the picture: the discriminators add detail, not a new palette.
                    colour = (F.avg_pool2d(fake.float(), 8) - F.avg_pool2d(y, 8)).abs().mean()
                    loss = loss + args.colour * colour
                    # --calm: no finer texture than the picture to give back has, cell by cell (it may be elsewhere
                    # within the cell; less is not punished).
                    calm = F.relu(finest(fake) - finest(y)).mean() if args.calm > 0 else torch.zeros((), device=device)
                    loss = loss + args.calm * calm
                    if adversarial:
                        score, seen = critic.features(x, fake)
                        loss = loss - args.adversarial * score.float().mean()
                        if args.matching > 0:
                            with torch.no_grad():
                                _, truth = critic.features(x, y)
                            matching = sum((a.float() - b.float()).abs().mean() for a, b in zip(seen, truth)) / len(seen)
                            loss = loss + args.matching * matching
                        if realist is not None and scene_count:
                            # The pictures of the 3D scene, judged against real photographs.
                            realism = -realist(fake[:scene_count]).float().mean()
                            loss = loss + args.realism * realism
                opt_g.zero_grad(set_to_none=True)
                loss.backward()
                torch.nn.utils.clip_grad_norm_(student.parameters(), 1.)
                opt_g.step()
                critic_loss = realist_loss = torch.zeros(())
                if adversarial or step >= args.warmup - 500:
                    with torch.autocast("cuda", dtype=torch.bfloat16):
                        real_score, fake_score = critic(x, y).float(), critic(x, fake.detach()).float()
                        critic_loss = F.relu(1 - real_score).mean() + F.relu(1 + fake_score).mean()
                    opt_d.zero_grad(set_to_none=True)
                    critic_loss.backward()
                    opt_d.step()
                    if realist is not None and scene_count and judged is not None:
                        with torch.autocast("cuda", dtype=torch.bfloat16):
                            real_score = realist(judged).float()
                            fake_score = realist(fake[:scene_count].detach()).float()
                            realist_loss = F.relu(1 - real_score).mean() + F.relu(1 + fake_score).mean()
                        opt_r.zero_grad(set_to_none=True)
                        realist_loss.backward()
                        opt_r.step()
                recent.append((float(pixel), float(feature), float(critic_loss), float(matching), float(realism), float(realist_loss),
                               float(colour), float(calm)))
                step += 1
                if step % 100 == 0:
                    mean = np.mean(recent, 0)
                    row = dict(step=step, pixel=float(mean[0]), feature=float(mean[1]), critic=float(mean[2]),
                               matching=float(mean[3]), realism=float(mean[4]), realist=float(mean[5]), colour=float(mean[6]),
                               calm=float(mean[7]),
                               steps_per_s=step / (time.time() - began), minutes=(time.time() - began) / 60)
                    log.write(json.dumps(row) + "\n")
                    log.flush()
                    if step % 1000 == 0:
                        print(json.dumps(row), flush=True)
                    recent = []
                if step % args.save_every == 0 or step == args.steps:
                    torch.save(dict(student=student.state_dict(), critic=critic.state_dict(), step=step,
                                    realist=realist.state_dict() if realist is not None else None,
                                    definition=student.definition, settings=settings), output / "checkpoint.pt")
                if args.keep_every and step % args.keep_every == 0:
                    torch.save(dict(student=student.state_dict(), critic=critic.state_dict(), step=step,
                                    realist=realist.state_dict() if realist is not None else None,
                                    definition=student.definition, settings=settings), output / f"step{step // 1000}k.pt")
                if step >= args.steps:
                    break


def load(checkpoint, device="cuda"):
    saved = torch.load(checkpoint, map_location=device)
    student = Student(**saved["definition"]).to(device).eval()
    student.load_state_dict(saved["student"])
    return student, saved


@torch.no_grad()
def film(args):
    """The student's pictures of a run's exposures beside the 3D picture and, where there is one, SDXL's."""
    import imageio
    from .photoreal_view import side_by_side
    device = "cuda"
    student, saved = load(args.checkpoint, device)
    student = student.half()
    run, output = Path(args.run), Path(args.output)
    output.mkdir(parents=True, exist_ok=True)
    frames = list(range(args.film[0], args.film[1]))
    spent, pictures = [], []
    for frame in frames:
        chase = Image.open(run / "frames" / f"{frame:06d}_chase896.jpg").convert("RGB")
        labels = read_classes(run / "frames" / f"{frame:06d}_class896.png") if takes_classes(student) else None
        x = torch.from_numpy(inputs(chase, labels))[None].to(device).half()
        torch.cuda.synchronize()
        start = time.perf_counter()
        y = student(x)
        torch.cuda.synchronize()
        spent.append(time.perf_counter() - start)
        picture = Image.fromarray(((y[0].float().clamp(-1, 1) + 1) * 127.5).round().byte().permute(1, 2, 0).cpu().numpy())
        pictures.append((chase, picture))
    name = f"{run.name}_{frames[0]:06d}_{frames[-1]:06d}_student"
    with imageio.get_writer(output / f"{name}.mp4", fps=12.5, quality=8, macro_block_size=8) as writer:
        for chase, picture in pictures:
            writer.append_data(np.asarray(side_by_side(chase, picture, ("3D 화면", "실사화 화면 (실시간 학생망)"))))
    for frame, (chase, picture) in zip(frames, pictures):
        if frame in (args.stills or []):
            side_by_side(chase, picture, ("3D 화면", "실사화 화면 (실시간 학생망)")).save(output / f"{run.name}_{frame:06d}_student.png")
    figures = dict(checkpoint=str(args.checkpoint), step=saved["step"], run=run.name, frames=len(frames),
                   ms_per_frame=1000 * float(np.median(spent[3:] or spent)))
    (output / f"{name}.json").write_text(json.dumps(figures, indent=1) + "\n", encoding="utf8")
    print(json.dumps(figures), flush=True)


class Pixels(torch.nn.Module):
    """A student of the picture alone between the picture's own bytes: uint8 (1, h, w, 3) in and out. The scaling to
    -1..1 and back is done in the graph, on the GPU under DirectML, instead of by the live view's worker in NumPy."""

    def __init__(self, student, dtype):
        super().__init__()
        self.student, self.dtype = student, dtype

    def forward(self, picture):
        x = picture.permute(0, 3, 1, 2).to(self.dtype) / 127.5 - 1
        y = self.student(x)
        return ((y + 1) * 127.5 + .5).clamp(0, 255).to(torch.uint8).permute(0, 2, 3, 1)


def export(args):
    """The student as ONNX, of any height and width that are multiples of 16 (the picture is halved four times).

    A live view sends its picture at the height the student learned at (512) and the width of its own window: the
    chase camera's vertical field of view is the same at every aspect, so road users keep the size they were learned at.
    With --half the graph computes in half precision, traced on the GPU: DirectML paints with it in about half the
    time, and its photographs differ from the full precision graph's by at most one grey level in 255. A student of
    the picture alone takes and gives the picture's bytes (Pixels); one that also reads the class map takes -1..1
    floats, channel first, the picture's three and the classes' planes.
    """
    if args.half and not torch.cuda.is_available():
        raise SystemExit("A half precision graph is traced on the GPU")
    device, dtype = ("cuda", torch.float16) if args.half else ("cpu", torch.float32)
    student, _ = load(args.checkpoint, device)
    student = student.to(dtype)
    if student.definition["channels"] == 3:
        example = torch.zeros(1, SIZE[1], SIZE[0], 3, device=device, dtype=torch.uint8)
        sides = {1: "height", 2: "width"}
        torch.onnx.export(Pixels(student, dtype), example, args.onnx, input_names=["picture"], output_names=["photo"],
                          opset_version=17, dynamic_axes={"picture": sides, "photo": sides})
    else:
        example = torch.zeros(1, student.definition["channels"], SIZE[1], SIZE[0], device=device, dtype=dtype)
        sides = {2: "height", 3: "width"}
        torch.onnx.export(student, example, args.onnx, input_names=["picture_and_classes"], output_names=["photo"],
                          opset_version=17, dynamic_axes={"picture_and_classes": sides, "photo": sides})
    print(args.onnx)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    t = sub.add_parser("train")
    t.add_argument("dataset", type=Path)
    t.add_argument("output", type=Path)
    t.add_argument("--runs", default="train_*", help="Run folder patterns, comma separated.")
    t.add_argument("--crop", type=int, nargs=2, default=[448, 256])
    t.add_argument("--batch", type=int, default=8)
    t.add_argument("--rate", type=float, default=2e-4)
    t.add_argument("--steps", type=int, default=30000)
    t.add_argument("--warmup", type=int, default=3000, help="Steps before the discriminator joins.")
    t.add_argument("--feature", type=float, default=1., help="Weight of the DINOv2 feature distance.")
    t.add_argument("--adversarial", type=float, default=.05, help="Weight of the discriminator.")
    t.add_argument("--save-every", type=int, default=2000)
    t.add_argument("--keep-every", type=int, default=0,
                   help="Also keep the checkpoint of every n-th step as step<k>k.pt (a later step is not always better).")
    t.add_argument("--workers", type=int, default=6)
    t.add_argument("--rgb-only", action="store_true", help="Learn from the 3D picture alone, without the class map.")
    t.add_argument("--widths", default="32,64,128,192,256", help="Channels at each of the five scales, comma separated.")
    t.add_argument("--init", type=Path, help="Carry on from this checkpoint's student and critic (its widths are kept).")
    t.add_argument("--distil", type=Path, help="Learn what this trained student paints, as the target of every exposure "
                   "(usually with smaller --widths, --adversarial 0 and no --real).")
    t.add_argument("--photo", default="photo896", help="Which repainting the pairs learn from: <frame>_<photo>.jpg.")
    t.add_argument("--real", type=Path, help="Real photographs, prepared (<folder>/<set>/*.jpg), to learn real detail from.")
    t.add_argument("--real-share", type=float, default=.5, help="The share of every batch taken from --real.")
    t.add_argument("--real-sets", default="uavid:.5,visdrone:.3,facade:.2", help="set:share pairs of --real.")
    t.add_argument("--real-judge-only", action="store_true",
                   help="Show --real photographs to the judge of real photographs only, not as pairs to give back.")
    t.add_argument("--degrade", choices=("mild", "sim"), default="mild",
                   help="How --real photographs are made to look as the 3D scene draws (`simulated`).")
    t.add_argument("--realism", type=float, default=0., help="Weight of the judge of real photographs (needs --real).")
    t.add_argument("--matching", type=float, default=0., help="Weight of the discriminator's feature distance.")
    t.add_argument("--buildings-from", help="Take the buildings from this repainting where an exposure has it "
                   "(e.g. photo896, the campus look, whose windows stay the building's own from every side).")
    t.add_argument("--taken-classes", default=str(BUILDING), help="With --buildings-from: the scene classes taken from "
                   "that repainting, comma separated (5 buildings, 4 trees).")
    t.add_argument("--soften-buildings", type=float, default=0., help="Blur the repainting's buildings by this many "
                   "pixels (`softened`): the teacher's upright fins, each time elsewhere, taught scratches.")
    t.add_argument("--calm", type=float, default=0., help="Weight of the finest texture beyond the target's (`finest`).")
    t.add_argument("--colour", type=float, default=0., help="Weight of the L1 distance at an eighth of the picture "
                   "(holds the colours while the discriminators add detail).")
    t.add_argument("--layers", default="", help="DINOv2 hidden states for the feature distance, e.g. 3,6,9,12 "
                   "(empty: the last layer, normalised).")
    f = sub.add_parser("film")
    f.add_argument("checkpoint", type=Path)
    f.add_argument("run", type=Path)
    f.add_argument("output", type=Path)
    f.add_argument("--film", type=int, nargs=2, required=True)
    f.add_argument("--stills", type=int, nargs="*")
    e = sub.add_parser("export")
    e.add_argument("checkpoint", type=Path)
    e.add_argument("onnx", type=Path)
    e.add_argument("--half", action="store_true", help="Compute in half precision (DirectML paints it faster).")
    args = parser.parse_args()
    {"train": train, "film": film, "export": export}[args.command](args)
