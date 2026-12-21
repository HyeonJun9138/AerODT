"""Calibrate vehicle proposals from the native forward RGB lens."""

import json
import logging
import math
from functools import lru_cache
from pathlib import Path

import numpy as np
from PIL import Image

from .bus_proposals import box_iou, optical_regions
from .street_range_geometry import forest_value


def front_regions(image, output, corners):
    # Front bumpers can activate the COCO truck or train channel on the same anchor.
    for box, features, category in optical_regions(image, 4, output, corners, (), (7, 10, 11, 12), (), .018, 5):
        yield box, np.concatenate((features, front_appearance(image, box))), category


def front_appearance(image, box):
    # A grille, paired headlamps and a windscreen have different edge structure
    # from a partial side window on a row of overlapping parked vehicles.
    scale = image.width / 640
    patch = image.resize((16, 16), Image.Resampling.BILINEAR, box=tuple(v*scale for v in box))
    gray = np.asarray(patch.convert("L"), dtype=np.float32) / 255
    dx = np.diff(gray, axis=1, prepend=gray[:, :1])
    dy = np.diff(gray, axis=0, prepend=gray[:1])
    channels = [(gray-gray.mean()) / (.035+gray.std()), abs(dx), abs(dy), abs(gray-gray[:, ::-1])]
    return np.stack(channels).reshape(4, 4, 4, 4, 4).mean(axis=(2, 4)).ravel()


@lru_cache(maxsize=1)
def front_model():
    try:
        model = json.loads(Path(__file__).with_name("front_vehicle_weights.json").read_bytes())
        if model["labels"] != [0, 2, 12] or len(model["thresholds"]) != 3 or not model["trees"]:
            raise ValueError("Incompatible forward vehicle calibration")
        return model
    except (OSError, ValueError, TypeError, KeyError) as error:
        logging.getLogger(__name__).warning("Forward calibration unavailable, using native detections: %s", error)
        return None


def front_supplements(regions, accepted, model):
    candidates = []
    for box, features in regions:
        scores = forest_value(model["trees"], features)
        winner = int(scores.argmax())
        if winner and scores[winner] >= model["thresholds"][winner]:
            candidates.append((float(scores[winner]), model["labels"][winner], box))
        elif scores[1] >= .4 and (check := model.get("car_check")):
            logit = check["bias"] + check["scale"]*forest_value(check["trees"], features)[0]
            if logit >= check["threshold"]:
                candidates.append((1/(1+math.exp(-logit)), 2, box))
    occupied = [row[3:7] for row in accepted if row[1] in (2, 11, 12)]
    added = []
    for score, label, box in sorted(candidates, key=lambda row: -row[0]):
        if any(box_iou(box, other) > .46 for other in occupied):
            continue
        added.append([4, label, round(255*score), *box])
        occupied.append(box)
    return added


def confirm_front_cars(image, regions, accepted, detect):
    # Use one enlarged road window for all unresolved, vehicle-like anchors.
    # Geometry and class must agree in both scales before publishing a car.
    occupied = [row[3:7] for row in accepted if row[1] in (2, 11, 12)]
    pending = []
    for box, features in regions:
        l, t, r, _ = box
        objectness = features[6]
        if (l >= 90 and r <= 550 and t >= 195 and 5 <= r-l <= 110
                and objectness*max(features[7:11]) >= .37
                and all(box_iou(box, other) <= .42 for other in occupied)):
            pending.append(box)
    if not pending:
        return []
    scale = image.width / 640
    left, top, right, bottom = [round(v*scale) for v in (102, 205, 537, 640)]
    added = []
    for _, label, score, l, t, r, b in detect(image.crop((left, top, right, bottom)), 4, 32):
        if label != 2 or score < 185 or min(l, t, 640-r, 640-b) < 4:
            continue
        box = [round((offset+v*span/640)/scale) for offset, v, span in
               [(left, l, right-left), (top, t, bottom-top), (left, r, right-left), (top, b, bottom-top)]]
        if any(box_iou(box, other) > .42 for other in occupied):
            continue
        if any(box_iou(box, proposal) >= .35 for proposal in pending):
            added.append([4, 2, score, *box])
            occupied.append(box)
    return added
