"""Train and evaluate a five-class RGB semantic segmenter on flight-layout splits."""

import random

import numpy as np
import torch
from PIL import Image, ImageDraw
from torch import nn
from torch.nn import functional as F
from torch.utils.data import DataLoader, Dataset

from .capture import CLASSES, CONDITIONS


def conv(a, b):
    return nn.Sequential(
        nn.Conv2d(a, b, 3, padding=1, bias=False),
        nn.BatchNorm2d(b),
        nn.ReLU(),
        nn.Conv2d(b, b, 3, padding=1, bias=False),
        nn.BatchNorm2d(b),
        nn.ReLU(),
    )


class UrbanSegmenter(nn.Module):
    def __init__(self):
        super().__init__()
        self.stem = conv(3, 16)
        self.mid = conv(16, 32)
        self.deep = conv(32, 64)
        self.context = conv(64, 96)
        self.decoder3 = conv(96 + 64, 48)
        self.decoder2 = conv(48 + 32, 24)
        self.decoder1 = conv(24 + 16, 16)
        self.output = nn.Conv2d(16, len(CLASSES), 1)

    def forward(self, x):
        a = self.stem(x)
        b = self.mid(F.max_pool2d(a, 2))
        c = self.deep(F.max_pool2d(b, 2))
        d = self.context(F.max_pool2d(c, 2))

        def combine(low, skip):
            return torch.cat(
                [F.interpolate(low, scale_factor=2, mode="bilinear", align_corners=False), skip], 1
            )

        return self.output(self.decoder1(combine(self.decoder2(combine(self.decoder3(combine(d, c)), b)), a)))


class Frames(Dataset):
    def __init__(self, directory, records, split):
        self.directory = directory / split
        self.items = [r for r in records if r["split"] == split]
        self.train = split == "train"
        self.cache = {}

    def __len__(self):
        return len(self.items)

    def __getitem__(self, index):
        row = self.items[index]
        path = self.directory / row["stem"]
        if index not in self.cache:
            # Bound host RAM for longer overnight runs.
            if len(self.cache) >= 1024:
                self.cache.clear()
            self.cache[index] = (
                np.array(Image.open(path.with_suffix(".jpg")).convert("RGB")),
                np.array(Image.open(path.with_suffix(".png"))),
            )
        rgb, mask = self.cache[index]
        if self.train and random.random() < 0.5:
            rgb, mask = rgb[:, ::-1], mask[:, ::-1]
        x = torch.from_numpy(np.ascontiguousarray(rgb)).permute(2, 0, 1).float().div_(255)
        if self.train:
            x = (x * random.uniform(0.78, 1.19) + random.uniform(-0.065, 0.065)).clamp_(0, 1)
        return x, torch.from_numpy(np.ascontiguousarray(mask)).long(), CONDITIONS.index(row["condition"])


@torch.inference_mode()
def evaluate(model, loader, device, gallery=None):
    model.eval()
    matrices = np.zeros((len(CONDITIONS), 5, 5), dtype=np.int64)
    for x, y, conditions in loader:
        out = model(x.to(device)).argmax(1).cpu().numpy()
        for i, (truth, pred) in enumerate(zip(y.numpy(), out)):
            matrices[int(conditions[i])] += np.bincount((truth * 5 + pred).ravel(), minlength=25).reshape(
                5, 5
            )

    def scores(m):
        tp = m.diagonal()
        union = m.sum(0) + m.sum(1) - tp
        iou = np.divide(tp, union, out=np.zeros(5), where=union > 0)
        return {
            "iou": dict(zip(CLASSES, iou.tolist())),
            "foreground_miou": float(iou[1:].mean()),
            "truth_pixels": dict(zip(CLASSES, m.sum(1).tolist())),
            "confusion": m.tolist(),
        }

    result = scores(matrices.sum(0))
    result["conditions"] = {c: scores(m) for c, m in zip(CONDITIONS, matrices)}
    if gallery is not None:
        dataset = loader.dataset
        palette = np.array(
            [[0, 0, 0], [236, 107, 155], [244, 164, 50], [77, 172, 250], [87, 202, 115]], dtype=np.uint8
        )
        examples = []
        for condition in CONDITIONS:
            candidates = [i for i, r in enumerate(dataset.items) if r["condition"] == condition]
            # Fixed sampling rule based only on visible class coverage, independent of predictions.
            idx = max(candidates, key=lambda i: len(np.unique(dataset[i][1].numpy())))
            x, y, _ = dataset[idx]
            p = model(x[None].to(device)).argmax(1)[0].cpu().numpy()
            rgb = (x.permute(1, 2, 0).numpy() * 255).astype(np.uint8)
            examples.append(
                [
                    rgb,
                    palette[y.numpy()],
                    np.where((p > 0)[:, :, None], 0.55 * palette[p] + 0.45 * rgb, rgb).astype(np.uint8),
                ]
            )
        sheet = Image.new("RGB", (3 * 256, 3 * 256 + 26), (26, 32, 39))
        draw = ImageDraw.Draw(sheet)
        for i, label in enumerate(["Camera RGB", "Ground truth", "Model prediction"]):
            draw.text((8 + i * 256, 6), label, fill="white")
        for j, row in enumerate(examples):
            for i, a in enumerate(row):
                sheet.paste(Image.fromarray(a).resize((256, 256)), (i * 256, j * 256 + 26))
        sheet.save(gallery)
    return result


def train(directory, records, run, epochs, size, seed, progress):
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    device = "cuda" if torch.cuda.is_available() else "cpu"
    torch.set_num_threads(3)
    loaders = {
        s: DataLoader(Frames(directory, records, s), batch_size=12, shuffle=s == "train", num_workers=0)
        for s in ("train", "val", "test")
    }
    model = UrbanSegmenter().to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=0.0015)
    schedule = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, epochs, eta_min=0.00012)
    weights = torch.tensor([0.24, 2.6, 2.4, 6.0, 1.1], device=device)
    best = -1.0
    history = []
    for epoch in range(1, epochs + 1):
        model.train()
        total = 0.0
        for x, y, _ in loaders["train"]:
            x, y = x.to(device), y.to(device)
            logits = model(x)
            one = F.one_hot(y, 5).permute(0, 3, 1, 2)
            probs = logits.softmax(1)
            dice = (2 * (probs * one).sum((0, 2, 3)) + 1) / ((probs + one).sum((0, 2, 3)) + 1)
            loss = F.cross_entropy(logits, y, weight=weights) + 0.65 * (1 - dice[1:].mean())
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            optimizer.step()
            total += loss.item() * len(x)
        schedule.step()
        score = evaluate(model, loaders["val"], device)
        row = {
            "epoch": epoch,
            "loss": total / len(loaders["train"].dataset),
            "val_miou": score["foreground_miou"],
        }
        history.append(row)
        if row["val_miou"] > best:
            best = row["val_miou"]
            torch.save(model.state_dict(), run / "best.pt")
        progress(row, device)
    model.load_state_dict(torch.load(run / "best.pt", map_location=device, weights_only=True))
    model.eval()
    test = evaluate(model, loaders["test"], device, run / "comparison.jpg")
    model.cpu()
    dummy = torch.zeros(1, 3, size, size)
    torch.onnx.export(
        model, dummy, str(run / "model.onnx"), opset_version=17, input_names=["rgb"], output_names=["logits"]
    )
    import onnxruntime as ort

    engine = ort.InferenceSession(str(run / "model.onnx"), providers=["CPUExecutionProvider"])
    probe = loaders["test"].dataset[0][0][None]
    with torch.no_grad():
        reference = model(probe).numpy()
    exported = engine.run(None, {"rgb": probe.numpy()})[0]
    diff = float(np.abs(reference - exported).max())
    if not np.allclose(reference, exported, atol=3e-4, rtol=1e-4):
        raise ValueError("Export mismatch")
    return {
        "history": history,
        "test": test,
        "best_validation_miou": best,
        "device": device,
        "onnx_max_error": diff,
    }
