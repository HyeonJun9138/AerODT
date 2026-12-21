"""Fit forward-lens vehicle confidence using rendered RGB and held-apart streets.

Each capture has a JPEG and a JSON sidecar with split, road, and visible instance
targets (label, pixels, box in a 640-square image). An optional feature cache
holds the frozen detector output for repeated calibration.
"""

import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image
from sklearn.ensemble import ExtraTreesClassifier, GradientBoostingClassifier

from .bus_proposals import box_iou
from .front_vehicles import front_regions, front_supplements


def examples(captures, cache, detector_path):
    detector = None
    splits = {"train": [], "val": [], "test": []}
    roads = {}
    for path in sorted(captures.glob("*.json")):
        frame = json.loads(path.read_bytes())
        split = frame["split"]
        if roads.setdefault(frame["road"], split) != split:
            raise ValueError("The same street occurs in more than one split")
        cached = cache / path.name if cache else None
        if cached and cached.exists():
            result = json.loads(cached.read_bytes())
        else:
            from user_application.apps.web_dashboard.domains.camera_instances import CameraInstances
            if detector is None:
                detector = CameraInstances(detector_path)
            with Image.open(path.with_suffix(".jpg")) as source:
                image = source.convert("RGB")
            raw = detector.predict_lens(image)
            bounds = detector.proposal_corners(raw)
            rows = [[box, x.tolist()] for box, x, _ in front_regions(image, raw, bounds)]
            result = {"rows": rows, "base": detector.decode(raw, 4, 32, bounds)}
            if cached:
                cached.parent.mkdir(parents=True, exist_ok=True)
                cached.write_text(json.dumps(result), encoding="utf8")
        splits[split].append((frame, result))
    return splits


def supervision(samples):
    features, labels = [], []
    for frame, result in samples:
        for box, x in result["rows"]:
            targets = frame["targets"]
            iou, index = max(((box_iou(box, g["box"]), i) for i, g in enumerate(targets)), default=(0, -1))
            if .38 < iou < .51:
                continue
            target = targets[index] if index >= 0 else {}
            label = target.get("label")
            moving = target.get("moving", target.get("id") == frame["subject"])
            features.append(x)
            labels.append(label if iou >= .51 and (label == 12 or (label == 2 and moving)) else 0)
    return features, labels


def export_tree(estimator):
    tree = estimator.tree_
    result = []
    for i, feature in enumerate(tree.feature):
        if feature < 0:
            values = tree.value[i, 0]
            result.append([-1, *np.round(values/values.sum(), 5).tolist()])
        else:
            result.append([int(feature), round(float(tree.threshold[i]), 7),
                           int(tree.children_left[i]), int(tree.children_right[i])])
    return result


def evaluate(samples, model=None):
    counts = {label: dict(visible=0, found=0, matches=0, false=0) for label in (2, 12)}
    for frame, result in samples:
        boxes = result["base"]
        if model:
            boxes = boxes + front_supplements(result["rows"], boxes, model)
        for label, totals in counts.items():
            # Small or partially visible vehicles can still explain a detection.
            truth = [g for g in frame["targets"] if g["label"] == label]
            visible = {g["id"] for g in truth if g["pixels"] >= 75}
            subject = frame.get("subject")
            totals["visible"] += int(subject in visible)
            for row in sorted((r for r in boxes if r[1] == label), key=lambda r: -r[2]):
                iou, index = max(((box_iou(row[3:7], g["box"]), i) for i, g in enumerate(truth)),
                                 default=(0, -1))
                if iou < .5:
                    totals["false"] += 1
                else:
                    obj = truth.pop(index)
                    totals["matches"] += 1
                    totals["found"] += int(obj["id"] == subject and subject in visible)
    return counts


def train(splits):
    x, y = supervision(splits["train"])
    forest = ExtraTreesClassifier(n_estimators=40, max_depth=11, min_samples_leaf=2,
                                  max_features=.65, random_state=620, n_jobs=1).fit(x, y)
    model = {"labels": forest.classes_.tolist(), "thresholds": [1, 1, 1],
             "trees": [export_tree(t) for t in forest.estimators_]}
    if model["labels"] != [0, 2, 12]:
        raise ValueError("Capture background, front-facing cars and buses before training")
    # Select each threshold on separate streets and require precision on the additions.
    base = evaluate(splits["val"])
    for index, label in enumerate(model["labels"][1:], 1):
        chosen = 1
        for threshold in np.arange(.50, 1, .025):
            model["thresholds"][index] = round(float(threshold), 3)
            totals = evaluate(splits["val"], model)[label]
            gained = totals["matches"] - base[label]["matches"]
            false = totals["false"] - base[label]["false"]
            if gained >= 3 and gained / max(1, gained+false) >= .92:
                chosen = model["thresholds"][index]
                break
        model["thresholds"][index] = chosen
    # Check borderline car anchors against head-on car appearance. Select on
    # validation streets, preserving the false count of the first classifier.
    car = GradientBoostingClassifier(n_estimators=50, learning_rate=.12, max_depth=3,
                                     min_samples_leaf=5, random_state=49).fit(x, np.asarray(y) == 2)
    prior = car.init_.class_prior_
    check = {"bias": float(np.log(prior[1]/prior[0])), "scale": car.learning_rate*len(car.estimators_),
             "trees": [export_logit_tree(t[0]) for t in car.estimators_]}
    single = evaluate(splits["val"], model)[2]
    best = (single["found"], single["matches"], -single["false"], 0)
    model["car_check"] = check
    for threshold in np.arange(1, 4.6, .1):
        check["threshold"] = round(float(threshold), 2)
        measured = evaluate(splits["val"], model)[2]
        key = (measured["found"], measured["matches"], -measured["false"], check["threshold"])
        if measured["false"] <= single["false"] and key[:2] > (single["found"], single["matches"]) and key > best:
            best = key
    if best[-1]:
        check["threshold"] = best[-1]
    else:
        del model["car_check"]
    return model


def export_logit_tree(estimator):
    tree = estimator.tree_
    return [[-1, round(float(tree.value[i, 0, 0]), 6)] if feature < 0 else
            [int(feature), round(float(tree.threshold[i]), 7), int(tree.children_left[i]), int(tree.children_right[i])]
            for i, feature in enumerate(tree.feature)]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("captures", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--cache", type=Path)
    parser.add_argument("--detector", type=Path, default=Path("data/workspace/models/drone_urban/pretrained/yolox_s_0_1_1rc0.onnx"))
    args = parser.parse_args()
    splits = examples(args.captures, args.cache, args.detector)
    model = train(splits)
    args.output.write_text(json.dumps(model, separators=(",", ":"))+"\n", encoding="utf8")
    print(json.dumps({"thresholds": model["thresholds"], "frames": {k: len(v) for k, v in splits.items()},
                      "base": evaluate(splits["test"]), "calibrated": evaluate(splits["test"], model)}))


if __name__ == "__main__":
    main()
