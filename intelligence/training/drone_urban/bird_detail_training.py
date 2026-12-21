"""Learn a native-resolution bird patch classifier and range regressor, with layout-held-out detection tests."""

import hashlib
import json
import math
import random
from functools import partial
from threading import Thread
from http.server import ThreadingHTTPServer

import numpy as np
from playwright.sync_api import sync_playwright
from sklearn.ensemble import RandomForestClassifier, RandomForestRegressor
from .capture import Files, ROOT, CONDITIONS

HARNESS = """async sampling=>{
  const {UrbanWorld,UrbanCamera}=await import('/visualization/drone_urban_world.js');
  const {BirdDetailSampler}=await import('/visualization/bird_detail.js');
  const model=await fetch('/rig').then(r=>r.json()), sampler=new BirdDetailSampler();
  let world,sensor;const surface=document.createElement('canvas');surface.width=surface.height=2048;
  const ctx=surface.getContext('2d',{willReadFrequently:true});
  window.block=async ([seed,cond])=>{
    sensor?.dispose();world?.dispose();world=await UrbanWorld.create(seed,cond);
    sensor=new UrbanCamera(world,model.reality_cameras,2048,model.body_clearance_m,1);
  };
  window.nativeFrame=([lens,pose,t])=>{
    world.update(t);world.labels(false);sensor.lens(lens,pose);
    ctx.drawImage(sensor.renderer.domElement,0,0);
    const candidates=sampler.candidates(surface,0,0,2048,sampling);
    world.labels('metric');sensor.lens(lens,pose);ctx.drawImage(sensor.renderer.domElement,0,0);
    const truth=ctx.getImageData(0,0,2048,2048).data, ids={};
    for(let y=1;y<2048;y+=2)for(let x=1;x<2048;x+=2){
      const k=4*(y*2048+x);
      if(world.instanceClasses[truth[k+1]]!==truth[k+2])throw Error('Interpolated native instance ID');
      if(truth[k+2]!==3)continue;
      const id=truth[k+1],range=Math.expm1(truth[k]/255*Math.log(129));
      if(!ids[id])ids[id]={area:0,sum:0};ids[id].area+=4;ids[id].sum+=4*range;
    }
    for(const c of candidates){
      const cx=Math.round(c.u*2048),cy=Math.round(c.v*2048),radius=Math.ceil(Math.min(12,c.side*.19));
      let nearest=radius*radius;c.id=0;
      for(let y=cy-radius;y<=cy+radius;y++)for(let x=cx-radius;x<=cx+radius;x++){
        const k=4*(y*2048+x),d=(x-cx)**2+(y-cy)**2;
        if(d<=nearest && truth[k+2]===3 && ids[truth[k+1]]){c.id=truth[k+1];nearest=d;}
      }
    }
    return {candidates,truth:Object.entries(ids).map(([id,v])=>({id:+id,area:v.area,range:v.sum/v.area}))};
  };
}"""


def capture_native(folder, progress, sampling=1):
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Files, directory=str(ROOT)))
    Thread(target=server.serve_forever, daemon=True).start()
    output = []
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(channel="msedge", args=["--enable-webgl", "--ignore-gpu-blocklist"])
            page = browser.new_page()
            page.set_default_timeout(90000)
            page.goto(f"http://127.0.0.1:{server.server_port}/")
            page.evaluate(HARNESS, sampling)
            for split, base, count in [("train", 861001, 18), ("val", 862001, 6), ("test", 863001, 6)]:
                for block in range(count):
                    seed = base + block
                    rng = random.Random(seed)
                    lighting = CONDITIONS[block % 3]
                    page.evaluate("arg=>window.block(arg)", [seed, lighting])
                    for exposure in range(6):
                        pose = dict(
                            north_m=rng.uniform(-25, 25),
                            east_m=rng.uniform(-4, 4),
                            altitude_m=rng.uniform(1.2, 6),
                            pitch_deg=rng.uniform(-17, 17),
                            roll_deg=rng.uniform(-12, 12),
                            heading_deg=rng.uniform(-180, 180),
                        )
                        for lens in range(4):
                            sample = page.evaluate("a=>window.nativeFrame(a)", [lens, pose, exposure * 0.6])
                            output.append(
                                dict(
                                    split=split,
                                    layout=seed,
                                    lens=lens,
                                    time_s=exposure * 0.6,
                                    pose=pose,
                                    condition=lighting,
                                    **sample,
                                )
                            )
                    progress(split=split, layouts=block + 1, total_layouts=count, frames=len(output))
            browser.close()
    finally:
        server.shutdown()
        server.server_close()
    with (folder / "native_patches.jsonl").open("w", encoding="utf8") as f:
        for row in output:
            f.write(json.dumps(row, separators=(",", ":")) + "\n")
    return output


def tree_nodes(tree, classification):
    t = tree.tree_
    nodes = []
    for k, f in enumerate(t.feature):
        if f >= 0:
            nodes.append(
                [int(f), round(float(t.threshold[k]), 7), int(t.children_left[k]), int(t.children_right[k])]
            )
        else:
            v = t.value[k].ravel()
            nodes.append([-1, round(float(v[1] / max(v.sum(), 1e-15) if classification else v[0]), 7)])
    return nodes


def validation_population(rows):
    """Identify the held-out exposures and visible bird instances independently of proposals."""
    frames = []
    for row in rows:
        if row["split"] == "val":
            visible = sorted(v["id"] for v in row["truth"] if v["area"] >= 8 and v["range"] < 40)
            frames.append([row["layout"], row["time_s"], row["lens"], row["condition"], row["pose"], visible])
    frames.sort(key=lambda frame: frame[:3])
    payload = json.dumps(frames, sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(payload).hexdigest()


def fit_native(rows, precision_floor=0., deeper=False):
    features, labels, ranges = [], [], []
    for row in rows:
        if row["split"] != "train":
            continue
        truth = {v["id"]: v["range"] for v in row["truth"]}
        for c in row["candidates"]:
            features.append(c["features"])
            labels.append(int(c["id"] in truth))
            ranges.append(truth.get(c["id"], 1))
    x = np.asarray(features)
    y = np.asarray(labels)
    z = np.asarray(ranges)
    if y.sum() < 40:
        raise ValueError("Insufficient positive native patches")
    clf = RandomForestClassifier(
        n_estimators=48 if deeper else 28,
        max_depth=14 if deeper else 8,
        min_samples_leaf=3,
        class_weight="balanced_subsample",
        random_state=51,
        n_jobs=4,
    ).fit(x, y)
    reg = RandomForestRegressor(
        n_estimators=20, max_depth=8, min_samples_leaf=3, random_state=52, n_jobs=4
    ).fit(x[y == 1], np.log(z[y == 1]))

    def score(split, threshold):
        tp = fp = miss = proposed = 0
        errors = []
        bands = np.zeros((3, 2), int)
        for r in rows:
            if r["split"] != split:
                continue
            truth = {v["id"]: v for v in r["truth"] if v["area"] >= 8 and v["range"] < 40}
            proposed += len(set(truth).intersection(c["id"] for c in r["candidates"]))
            seen = set()
            for c in r["candidates"]:
                if c["prob"] < threshold:
                    continue
                i = c["id"]
                if i in truth and i not in seen:
                    tp += 1
                    seen.add(i)
                    errors.append(abs(c["predicted_range"] - truth[i]["range"]))
                else:
                    fp += 1
            miss += len(truth) - len(seen)
            for i, v in truth.items():
                b = 0 if v["range"] < 8 else 1 if v["range"] < 16 else 2
                bands[b] += [int(i in seen), 1]
        return dict(
            tp=tp,
            fp=fp,
            fn=miss,
            precision=tp / max(1, tp + fp),
            recall=tp / max(1, tp + miss),
            proposal_recall=proposed / max(1, tp + miss),
            range_mae_m=float(np.mean(errors)) if errors else None,
            range_bins={
                k: dict(detected=int(a), visible=int(b), recall=float(a / max(1, b)))
                for k, (a, b) in zip(["0–8 m", "8–16 m", "16–40 m"], bands)
            },
        )

    for r in rows:
        if r["split"] == "train" or not r["candidates"]:
            continue
        xx = [c["features"] for c in r["candidates"]]
        for c, p, d in zip(r["candidates"], clf.predict_proba(xx)[:, 1], np.exp(reg.predict(xx))):
            c.update(prob=float(p), predicted_range=float(d))

    # Select the operating point on held-out layouts before evaluating the test split.
    trials = [(t / 100, score("val", t / 100)) for t in range(15, 100)]
    eligible = [trial for trial in trials if trial[1]["precision"] >= precision_floor]
    threshold, validation = max(eligible or trials, key=lambda q: 2 * q[1]["tp"] /
                                max(1, 2 * q[1]["tp"] + q[1]["fp"] + q[1]["fn"]))
    return dict(
        classifier=[tree_nodes(t, True) for t in clf.estimators_],
        range=[tree_nodes(t, False) for t in reg.estimators_],
        threshold=threshold,
    ), dict(
        native_size=2048,
        frames={s: sum(r["split"] == s for r in rows) for s in ("train", "val", "test")},
        training_positive=int(y.sum()),
        training_negative=int((1 - y).sum()),
        validation=validation,
        test=score("test", threshold),
        threshold=threshold,
    )
