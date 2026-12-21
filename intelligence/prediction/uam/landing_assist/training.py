"""Training the landing assist models and measuring them.

The data come from simulated approaches (the application gathers grid features and the truth for
each cell and each object group). The cell model is trained on observed cells, all obstacle cells and
a share of the free ones, weighted back to their true proportion; the object model on the groups the
rule's cells make. Both are small MLPs (``mlp.py``). Metrics compare the learned model with the rule
on data neither was trained on.
"""
from __future__ import annotations

import time

import numpy as np

from .cell_models import LearnedCellModel
from .mlp import Adam, Mlp
from .objects import OBJECT_CLASSES, LearnedObjectModel


def binary_metrics(probability, truth, threshold=.5, weight=None):
    """Precision, recall, F1 and false-alarm rate; ``weight`` puts thinned samples back to their share."""
    predicted = probability >= threshold
    truth = truth.astype(bool)
    w = np.ones(len(truth)) if weight is None else np.asarray(weight, float)
    tp = float(w[predicted & truth].sum()); fp = float(w[predicted & ~truth].sum())
    fn = float(w[~predicted & truth].sum()); tn = float(w[~predicted & ~truth].sum())
    precision = tp / max(tp + fp, 1e-9); recall = tp / max(tp + fn, 1e-9)
    return {"precision": precision, "recall": recall, "f1": 2 * precision * recall / max(precision + recall, 1e-9),
            "false_alarm": fp / max(fp + tn, 1e-9), "accuracy": (tp + tn) / max(tp + fp + fn + tn, 1e-9),
            "positives": int(round(tp + fn)), "count": int(round(tp + fp + fn + tn))}


def class_metrics(scores, truth, classes=OBJECT_CLASSES):
    predicted = np.argmax(scores, axis=1) if len(scores) else np.zeros(0, int)
    n = len(classes)
    confusion = np.zeros((n, n), int)
    for t, p in zip(truth, predicted):
        confusion[t, p] += 1
    accuracy = float(np.trace(confusion) / max(confusion.sum(), 1))
    # Structures are most of the groups; the mean of each present class's recall says more.
    rows = confusion.sum(1)
    present = rows > 0
    balanced = float(np.mean(np.diag(confusion)[present] / rows[present])) if present.any() else 0.
    return {"accuracy": accuracy, "balanced_accuracy": balanced, "confusion": confusion.tolist(),
            "classes": list(classes), "count": int(len(truth))}


def _standardise(x):
    mean = x.mean(0)
    scale = x.std(0)
    scale[scale < 1e-6] = 1.
    return mean.astype(np.float32), scale.astype(np.float32)


def fit(net, x, y, weight, *, epochs, batch, rate, seed, validate=None, progress=None, stage="cells",
        should_stop=lambda: False):
    rng = np.random.default_rng(seed)
    optimiser = Adam(net.weights, rate=rate)
    history = []
    n = len(x)
    for epoch in range(epochs):
        if should_stop():
            break
        order = rng.permutation(n)
        total, seen = 0., 0
        for start in range(0, n, batch):
            pick = order[start:start + batch]
            loss, grads = net.loss_and_grads(x[pick], y[pick], weight[pick] if weight is not None else None)
            optimiser.apply(net.weights, grads)
            total += loss * len(pick); seen += len(pick)
        if epoch == int(epochs * .7):
            optimiser.rate *= .3
        row = {"epoch": epoch + 1, "train_loss": total / max(seen, 1)}
        if validate is not None:
            row.update(validate(net))
        history.append(row)
        if progress:
            progress(stage, epoch + 1, epochs, row)
    return history


def train_cell_model(train, held, *, epochs=20, hidden=(32, 16), seed=0, progress=None, should_stop=lambda: False):
    """``train`` and ``held`` are (features, truth, weight) for observed cells; ``weight`` undoes the thinning
    of free cells when they were gathered. Returns the model and its history."""
    x, y, w = train
    mean, scale = _standardise(x)
    net = Mlp((x.shape[1], *hidden, 1), seed=seed)
    hx, hy, hw = held
    hxs = (hx - mean) / scale
    # Obstacle cells are rare; they count as much in total as the free ones they are learned against.
    positive = y > .5
    balance = np.where(positive, w[~positive].sum() / max(w[positive].sum(), 1e-9) * .35, 1.).astype(np.float32)
    weight = (w * balance).astype(np.float32)
    weight /= weight.mean()

    def validate(model):
        p = model.forward(hxs)
        eps = 1e-6
        loss = float(np.sum(hw * -(hy * np.log(np.clip(p, eps, 1)) + (1 - hy) * np.log(np.clip(1 - p, eps, 1)))) / hw.sum())
        m = binary_metrics(p, hy, weight=hw)
        return {"held_loss": loss, "held_f1": m["f1"], "held_recall": m["recall"], "held_false_alarm": m["false_alarm"]}

    history = fit(net, (x - mean) / scale, y.astype(np.float32), weight, epochs=epochs, batch=1024, rate=3e-3,
                  seed=seed, validate=validate, progress=progress, stage="cells", should_stop=should_stop)
    return LearnedCellModel(net, mean, scale), history


def train_object_model(train, held, *, epochs=60, hidden=(24,), seed=0, progress=None, should_stop=lambda: False):
    x, y = train
    if len(x) < 10:
        return None, []
    mean, scale = _standardise(x)
    net = Mlp((x.shape[1], *hidden, len(OBJECT_CLASSES)), output="softmax", seed=seed)
    counts = np.bincount(y, minlength=len(OBJECT_CLASSES)).astype(np.float32)
    weight = (1. / np.maximum(counts, 1))[y]
    weight /= weight.mean()
    hx, hy = held

    def validate(model):
        if len(hx) == 0:
            return {}
        return {"held_accuracy": class_metrics(model.forward((hx - mean) / scale), hy)["accuracy"]}

    history = fit(net, (x - mean) / scale, y, weight, epochs=epochs, batch=128, rate=4e-3, seed=seed,
                  validate=validate, progress=progress, stage="objects", should_stop=should_stop)
    return LearnedObjectModel(net, mean, scale), history


def timestamp():
    return time.strftime("%Y-%m-%dT%H:%M:%S%z")
