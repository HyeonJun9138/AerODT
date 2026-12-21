"""Evaluate the production JavaScript 3D receiver against visible instance centroids."""

import json
import os
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import onnxruntime as ort
import playwright
from PIL import Image

from .capture import RIG


def validate_spatial(directory, run):
    records = json.loads((directory / "frames.json").read_text(encoding="utf-8"))
    groups = {}
    for r in records:
        if r["split"] == "test":
            groups.setdefault(r["exposure_id"], []).append(r)
    model = json.loads(RIG.read_text(encoding="utf-8"))["models"]["camera"]
    rig = model["reality_cameras"]
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 3
    net = ort.InferenceSession(str(run / "model.onnx"), sess_options=opts, providers=["CPUExecutionProvider"])
    size = net.get_inputs()[0].shape[-1]
    node = Path(playwright.__file__).parent / "driver" / ("node.exe" if os.name == "nt" else "node")
    script = Path(__file__).with_suffix(".mjs")
    with TemporaryDirectory(dir=run) as td, subprocess.Popen(
        [str(node), str(script)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf8"
    ) as engine:
        temp = Path(td)
        pp = temp / "pred.bin"
        gt = temp / "truth.bin"

        def send(v):
            engine.stdin.write(json.dumps(v, ensure_ascii=True) + "\n")
            engine.stdin.flush()

        send(dict(rig=rig, size=size))
        for exposure, rows in groups.items():
            if sorted(r["lens"] for r in rows) != [0, 1, 2, 3]:
                raise ValueError("Incomplete test exposure")
            pose = dict(
                rows[0]["pose"],
                height_m=rows[0]["pose"]["altitude_m"] + model["body_clearance_m"],
                time_s=rows[0]["time_s"],
            )
            packed = np.empty((2 * size, 2 * size, 4), np.uint8)
            truth = np.zeros_like(packed)
            for r in rows:
                if r["pose"] != rows[0]["pose"] or r["time_s"] != pose["time_s"]:
                    raise ValueError("Asynchronous cameras")
                path = directory / "test" / r["stem"]
                with Image.open(path.with_suffix(".jpg")) as im:
                    x = np.asarray(im.convert("RGB"), dtype=np.float32) / 255.0
                logits, z = net.run(None, {"rgb": np.ascontiguousarray(x.transpose(2, 0, 1)[None])})
                tile = np.s_[
                    (r["lens"] // 2) * size : (r["lens"] // 2 + 1) * size,
                    (r["lens"] % 2) * size : (r["lens"] % 2 + 1) * size,
                ]
                packed[tile][:, :, 0] = logits[0].argmax(0)
                packed[tile][:, :, 1] = np.rint(z[0, 0] * 255)
                packed[tile][:, :, 2] = np.rint(255 / np.exp(logits[0] - logits[0].max(0)).sum(0))
                packed[tile][:, :, 3] = 255
                with Image.open(path.with_suffix(".png")) as im:
                    truth[tile][:, :, 0] = np.array(im)
                with Image.open(path.with_suffix(".metric.png")) as im:
                    truth[tile][:, :, 1:3] = np.array(im)
            packed.tofile(pp)
            truth.tofile(gt)
            clip = f'{rows[0]["layout"]}_{int(exposure.split("_")[-1])//4}'
            send(dict(pose=pose, size=size, clip=clip, pred=str(pp), truth=str(gt)))
            if engine.stdout.readline().strip() != "ok":
                raise RuntimeError("3D receiver validation failed")
        send({"end": True})
        engine.stdin.close()
        result = json.loads(engine.stdout.readline())
        if engine.wait(timeout=30):
            raise RuntimeError("3D receiver validation failed")
    return result
