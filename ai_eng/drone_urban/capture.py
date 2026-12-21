"""Render paired RGB / visible semantic IDs with the flight application's optical model."""

import base64
import json
import random
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from urllib.parse import unquote, urlsplit

import numpy as np
from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
RIG = (
    ROOT / "digital_twin/model_library/packages/vehicles/air/multirotor/aerodt_quadrotor/civil_profiles.json"
)
THREE = ROOT / "project_support/environment/visual_assets/node_modules/three"
CLASSES = ["background", "person", "object", "bird", "tree"]
CONDITIONS = ["day", "overcast", "dusk"]
PAGE = """<!doctype html><script type="importmap">{"imports":{"three":"/three/build/three.module.js","three/addons/":"/three/examples/jsm/"}}</script>
<script type="module">
import {UrbanWorld,UrbanCamera} from '/visualization/drone_urban_world.js';
const model=await fetch('/rig').then(r=>r.json());
let world, sensor;
window.layout=async ([seed,condition,size])=>{
  sensor?.dispose();world?.dispose();
  world=await UrbanWorld.create(seed,condition);sensor=new UrbanCamera(world,model.reality_cameras,size,model.body_clearance_m,1);
  return world.instanceClasses;
};
window.capture=([i,state,t,metric])=>{
  world.update(t);world.labels(false);sensor.lens(i,state);
  const canvas=sensor.renderer.domElement, rgb=canvas.toDataURL('image/jpeg',.95);
  world.labels(metric?'metric':true);sensor.lens(i,state);
  return [rgb,canvas.toDataURL('image/png')];
};
window.objectPositions=state=>world.objectPositions(state,model.body_clearance_m);
</script>"""


class Files(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        route = unquote(urlsplit(self.path).path)
        if route in ("/", "/rig"):
            payload = (
                PAGE.encode()
                if route == "/"
                else json.dumps(json.loads(RIG.read_text(encoding="utf-8"))["models"]["camera"]).encode()
            )
            self.send_response(200)
            self.send_header("Content-Type", "text/html" if route == "/" else "application/json")
            self.end_headers()
            self.wfile.write(payload)
            return
        for prefix, folder in [
            ("/three/", THREE),
            ("/visualization/", ROOT / "digital_twin/visualization/web"),
            ("/visual-assets/", ROOT / "digital_twin/model_library/visual_assets"),
        ]:
            if route.startswith(prefix):
                path = (folder / route[len(prefix) :]).resolve()
                if path.is_relative_to(folder.resolve()) and path.is_file():
                    self.send_response(200)
                    self.send_header(
                        "Content-Type",
                        "text/javascript" if path.suffix == ".js" else "application/octet-stream",
                    )
                    self.end_headers()
                    self.wfile.write(path.read_bytes())
                    return
        self.send_error(404)


def collect(directory, layouts, views, size, seed, progress, metric=False):
    records = []
    exposures = {}
    service = ThreadingHTTPServer(("127.0.0.1", 0), partial(Files, directory=str(ROOT)))
    thread = threading.Thread(target=service.serve_forever, daemon=True)
    thread.start()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(
                channel="msedge", headless=True, args=["--enable-webgl", "--ignore-gpu-blocklist"]
            )
            page = browser.new_page()
            page.set_default_timeout(90000)
            page.on(
                "pageerror",
                lambda err: print("Renderer:", err, flush=True) if __import__("sys").stdout else None,
            )
            page.goto(f"http://127.0.0.1:{service.server_port}/")
            page.wait_for_function("typeof window.layout==='function'")
            for split, count, offset in [
                ("train", layouts, 0),
                ("val", max(3, layouts // 5), 100_000),
                ("test", max(3, layouts // 5), 200_000),
            ]:
                folder = directory / split
                folder.mkdir(parents=True, exist_ok=True)
                for block in range(count):
                    layout = seed + offset + block
                    rng = random.Random(layout)
                    condition = CONDITIONS[block % 3]
                    classes = page.evaluate("args=>window.layout(args)", [layout, condition, size])
                    for frame in range(views):
                        # Several headings, heights and offsets simulate traversals on either side of the street.
                        lens = frame % 4
                        north = -26 + 52 * (frame // 4 + rng.random()) / (views / 4)
                        state = dict(
                            north_m=north,
                            east_m=rng.uniform(-6.3, 6.3),
                            altitude_m=rng.uniform(1.4, 6.5),
                            pitch_deg=rng.uniform(-21, 21),
                            roll_deg=rng.uniform(-15, 15),
                            heading_deg=rng.uniform(-180, 180),
                        )
                        time = frame * 0.25 + rng.uniform(0, 3)
                        if metric:
                            # All lenses observe the same moving scene. Consecutive instants share a path.
                            if frame % 16 == 0:
                                origin = state.copy()
                            state = dict(origin, north_m=origin["north_m"] + (frame % 16 // 4) * 1.1)
                            time = (frame // 4) * 0.45
                        rgb, label = page.evaluate("args=>window.capture(args)", [lens, state, time, metric])
                        stem = f"{layout}_{frame:04d}"
                        exposure = f"{layout}_{frame//4:04d}"
                        if metric and lens == 0:
                            exposures[exposure] = page.evaluate("s=>window.objectPositions(s)", state)
                        (folder / (stem + ".jpg")).write_bytes(base64.b64decode(rgb.split(",")[1]))
                        colors = np.asarray(
                            Image.open(BytesIO(base64.b64decode(label.split(",")[1]))).convert("RGB")
                        )
                        if metric:
                            mask = colors[:, :, 2].copy()
                            if mask.max() > 4 or not np.any(colors[:, :, 0] > 10):
                                raise ValueError("Invalid metric render")
                            if not np.array_equal(mask, np.take(classes, colors[:, :, 1])):
                                raise ValueError("Interpolated instance ID in truth image")
                            Image.fromarray(colors[:, :, :2], mode="LA").save(folder / (stem + ".metric.png"))
                        else:
                            bits = (colors > 127).astype("uint8")
                            code = bits[:, :, 0] + 2 * bits[:, :, 1] + 4 * bits[:, :, 2]
                            mask = np.take([0, 1, 2, 4, 3, 0, 0, 0], code).astype("uint8")
                        Image.fromarray(mask).save(folder / (stem + ".png"))
                        records.append(
                            dict(
                                split=split,
                                stem=stem,
                                layout=layout,
                                condition=condition,
                                lens=lens,
                                pose=state,
                                time_s=time,
                                exposure_id=exposure if metric else stem,
                            )
                        )
                    progress(split, block + 1, count, len(records))
            browser.close()
    finally:
        service.shutdown()
        service.server_close()
    (directory / "frames.json").write_text(json.dumps(records, separators=(",", ":")), encoding="utf-8")
    if metric:
        (directory / "exposures.json").write_text(
            json.dumps(exposures, separators=(",", ":")), encoding="utf8"
        )
        calibration = json.loads(RIG.read_bytes())["models"]["camera"]["reality_cameras"]
        calibration.pop("axial_mounts", None)
        calibration.pop("lateral_mounts", None)
        (directory / "metric_calibration.json").write_text(
            json.dumps(
                {
                    "truth_revision": 2,
                    "log_range_base": 129,
                    "rig": calibration,
                }
            ),
            encoding="utf8",
        )
    return records
