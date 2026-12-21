"""Score a deployed campus camera model on annotated regions of real site photographs."""

import json
import math

import cv2
import numpy as np
from PIL import Image, ImageDraw

COLORS = np.array([
    [110, 176, 230], [229, 97, 145], [241, 145, 43], [68, 164, 230], [57, 173, 92],
    [170, 125, 200], [194, 173, 124], [62, 185, 212], [215, 199, 61], [237, 127, 181],
    [154, 158, 163], [239, 151, 85], [197, 86, 90],
], dtype=np.uint8)


def photographic_input(image, labels, side, half_angle, focal_px):
    """Map real perspective pixels onto a lateral equidistant lens at its native input grid."""
    height, width = labels.shape
    y, x = np.indices((side, side), dtype=np.float32)
    x = (x + 0.5) * (2 / side) - 1
    y = (y + 0.5) * (2 / side) - 1
    radius = np.hypot(x, y)
    theta = radius * half_angle
    slope = np.tan(np.minimum(theta, 1.56)) / np.maximum(radius, 1e-8)
    sx = x * slope * focal_px + (width - 1) / 2
    sy = y * slope * focal_px + (height - 1) / 2
    valid = (theta < math.pi / 2) & (sx >= 0) & (sx <= width - 1) & (sy >= 0) & (sy <= height - 1)
    rgb = cv2.remap(image, sx, sy, cv2.INTER_LINEAR)
    truth = cv2.remap(labels, sx, sy, cv2.INTER_NEAREST, borderValue=255)
    rgb[~valid] = 0
    truth[~valid] = 255
    return rgb, truth


def evaluate_photo(directory, record, model, active, half_angle):
    from intelligence.training.drone_urban.campus_capture import digest

    file = directory / record["file"]
    if digest(file) != record["sha256"]:
        raise ValueError("Field photograph checksum mismatch")
    with Image.open(file) as source:
        photo = source.convert("RGB")
    width, height = photo.size
    mask = Image.new("L", photo.size, 255)
    draw = ImageDraw.Draw(mask)
    gw, gh = record["coordinate_grid"]
    classes = active["classes"]
    for name, polygons in record["interior_polygons"].items():
        for polygon in polygons:
            draw.polygon([(x * width / gw, y * height / gh) for x, y in polygon], fill=classes.index(name))
    focal = width * record["focal_mm"] / record["assumed_sensor_width_mm"]
    side = active["size"]
    rgb, truth = photographic_input(np.asarray(photo), np.asarray(mask), side, half_angle, focal)
    lens = next(i for i, mount in enumerate(active["calibration"]["mounts"]) if mount["id"] == "right")
    prediction = model.engine.run(["classes"], {
        "rgb": np.ascontiguousarray(rgb.transpose(2, 0, 1)[None], dtype=np.float32) / 255,
        "attitude": np.asarray([record["assumed_height_pitch_roll"]], dtype=np.float32),
        "lens": np.asarray([lens], dtype=np.int64),
    })[0][0]
    valid = truth != 255
    n = len(classes)
    confusion = np.bincount(n * truth[valid].astype(int) + prediction[valid], minlength=n * n).reshape(n, n)

    # Display each prediction over its source photograph, only inside an annotated region.
    y, x = np.indices((height, width), dtype=np.float32)
    x = (x - (width - 1) / 2) / focal
    y = (y - (height - 1) / 2) / focal
    radius = np.hypot(x, y)
    scale = np.arctan(radius) / (np.maximum(radius, 1e-8) * half_angle)
    mx = ((x * scale + 1) * side / 2 - 0.5).astype(np.float32)
    my = ((y * scale + 1) * side / 2 - 0.5).astype(np.float32)
    predicted = cv2.remap(prediction, mx, my, cv2.INTER_NEAREST, borderValue=255)
    projected_truth = cv2.remap(truth, mx, my, cv2.INTER_NEAREST, borderValue=255)
    scored = (np.asarray(mask) != 255) & (projected_truth != 255)
    overlay = np.array(photo)
    overlay[scored] = np.rint(.48 * overlay[scored] + .52 * COLORS[predicted[scored]])
    annotated = Image.fromarray(overlay)
    outline = ImageDraw.Draw(annotated)
    for name, polygons in record["interior_polygons"].items():
        for polygon in polygons:
            points = [(x * width / gw, y * height / gh) for x, y in polygon]
            outline.line(points + [points[0]], fill=tuple(map(int, COLORS[classes.index(name)])), width=3)
    return confusion, photo, annotated


def main():
    from intelligence.training.drone_urban.campus_capture import digest
    from .__main__ import ROOT, RunLogger, lock, write_json
    from .check_campus_optics import PublishedCampusModel

    workspace = ROOT / "data/workspace"
    registry = workspace / "models/drone_urban"
    directory = ROOT / "data/simulation/drone/campus_photo_references"
    references = directory / "references.json"
    records = json.loads(references.read_bytes())["photos"]
    with lock(registry / "campus.lock"):
        active = json.loads((registry / "campus_active.json").read_bytes())
        logger = RunLogger(workspace, "drone_campus_field_photos", {"model_run": active["run_id"]})
        try:
            network = PublishedCampusModel(workspace / "logs/runs" / active["run_id"] / "model.onnx", active["sha256"])
            half_angle = math.radians(active["calibration"]["hfov_deg"]) / 2
            classes = active["classes"]
            counts = np.zeros((len(classes), len(classes)), dtype=np.int64)
            sheet = Image.new("RGB", (1036, 40 + 370 * len(records) + 28), "#f2f1eb")
            draw = ImageDraw.Draw(sheet)
            draw.text((8, 10), "Site photograph", fill="#23343b")
            draw.text((524, 10), "Model inside labeled interiors (outline = reference)", fill="#23343b")
            photos = []
            for i, record in enumerate(records):
                matrix, original, annotated = evaluate_photo(directory, record, network, active, half_angle)
                counts += matrix
                for j, image in enumerate((original, annotated)):
                    image.thumbnail((504, 336), Image.Resampling.LANCZOS)
                    sheet.paste(image, (8 + j * 516, 36 + 370 * i))
                draw.text((8, 375 + 370 * i), record["title"] + "  |  " + record["captured"], fill="#23343b")
                photos.append({k:record[k] for k in ("id","title","source","license_url","author","captured","assumed_height_pitch_roll")})
                photos[-1].update(pixels=int(matrix.sum()), confusion=matrix.tolist())
            draw.text((8, sheet.height - 19), "Photos: Konkukeditor / Wikimedia Commons. Resized; prediction overlay. CC BY-SA 4.0.", fill="#23343b")
            sheet.save(logger.run_dir / "comparison.jpg", quality=92)
            rows = {}
            for i, name in enumerate(classes):
                total = int(counts[i].sum())
                if total:
                    correct = int(counts[i, i])
                    rows[name] = dict(pixels=total, correct=correct, recall=correct/total, color=COLORS[i].tolist(),
                                      iou=correct/int(total + counts[:, i].sum() - correct))
            result = dict(run_id=logger.run_id, model_run=active["run_id"], sha256=active["sha256"],
                          references_sha256=digest(references), photos=photos, lens="right",
                          input_size=active["size"], classes=rows, pixels=int(counts.sum()), confusion=counts.tolist())
            write_json(logger.run_dir / "evaluation.json", result)
            logger.log("field_photos", "Scored labeled real-photo pixels", data={"pixels":result["pixels"]})
            logger.finish("completed")
        except Exception as error:
            logger.finish("failed", str(error))
            raise
        write_json(registry / "campus_field.json", {"run_id": logger.run_id, "model_run": active["run_id"]})
        print(logger.run_id)


if __name__ == "__main__":
    main()
