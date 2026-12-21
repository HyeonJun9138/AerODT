"""Training the landing assist stack from simulated approaches, and keeping the trained ones.

``train`` does five things and reports each as it goes:

1. data — flies varied random approaches (``random_scenario``) in several processes at once and writes
   each as whole frames (``dataset.py``); a quarter are held back;
2. cells, objects — trains the small per-cell model and the shape model in numpy, as before;
3. bev, flow — where an environment under data/workspace/environment has torch, trains the deck-wide
   network and the generative one there (``torch_training.py``) while 2 runs here; without torch the
   stack is the two small models and nothing else changes;
4. evaluate — flies the held approaches with the whole stack and counts how each way of judging did;
5. saves the stack with a card that says how it was made, how it did, and which way of judging won.
"""
from __future__ import annotations

import json
import math
import os
import queue
import shutil
import subprocess
import sys
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

from intelligence.prediction.uam.landing_assist import bev_net
from intelligence.prediction.uam.landing_assist.cell_models import LearnedCellModel, RuleCellModel
from intelligence.prediction.uam.landing_assist.objects import OBJECT_CLASSES, LearnedObjectModel, RuleObjectModel
from intelligence.prediction.uam.landing_assist.observation_grid import FEATURES
from intelligence.prediction.uam.landing_assist.training import train_cell_model, train_object_model

from .dataset import SHARES, cell_samples, merge, write_split
from .episode import EpisodeModels

ROOT = Path(__file__).resolve().parents[4]
TRAINER = ROOT / "intelligence/prediction/uam/landing_assist/torch_training.py"
APP = "server.landing_assist"
MAX_WORKERS = 12
PROBE = "; ".join(("import importlib.util as u, sys", "u.find_spec('torch') or sys.exit(3)", "import torch",
                   "print(int(torch.cuda.is_available()))"))
_trainer_python = None


def find_trainer():
    """An interpreter under data/workspace/environment that has torch, one with a GPU first; None if none."""
    global _trainer_python
    if _trainer_python is not None:
        return _trainer_python or None
    found = []
    clean = {k: v for k, v in os.environ.items() if k != "PYTHONPATH"}
    for python in sorted((ROOT / "data/workspace/environment").glob("*/Scripts/python.exe")) + \
            sorted((ROOT / "data/workspace/environment").glob("*/bin/python")):
        # Asked of the interpreter itself: an environment may take torch from a base installation.
        try:
            out = subprocess.run([str(python), "-c", PROBE], capture_output=True, text=True, timeout=120, env=clean)
            if out.returncode == 0:
                found.append((int(out.stdout.strip().splitlines()[-1]), str(python)))
        except (OSError, ValueError, subprocess.SubprocessError):
            continue
    found.sort(reverse=True)
    _trainer_python = found[0][1] if found else ""
    return _trainer_python or None


def workers_for(count):
    return max(1, min(MAX_WORKERS, (os.cpu_count() or 4) // 2, count))


def _environment():
    env = dict(os.environ)
    env["PYTHONPATH"] = os.pathsep.join(filter(None, (str(ROOT), str(ROOT / "platform"), env.get("PYTHONPATH"))))
    env["PYTHONIOENCODING"] = "utf-8"
    # Each worker is one approach at a time: the numeric library's own threads would only fight each other.
    env.setdefault("OMP_NUM_THREADS", "2"); env.setdefault("OPENBLAS_NUM_THREADS", "2")
    return env


def _spawn(arguments, **options):
    return subprocess.Popen([sys.executable, "-m", APP, *arguments], cwd=str(ROOT), env=_environment(),
                            stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, **options)


def _wait(processes, should_stop, tick=lambda: None):
    """Until every process ends (True) or a stop is asked for (False, after ending them)."""
    while any(p.poll() is None for p in processes):
        if should_stop():
            for p in processes:
                if p.poll() is None:
                    p.terminate()
            return False
        tick()
        time.sleep(.4)
    tick()
    failed = [p for p in processes if p.returncode != 0]
    if failed:
        raise RuntimeError("작업 프로세스가 실패했습니다: " + (failed[0].stderr.read().decode("utf-8", "replace")[-400:] if failed[0].stderr else ""))
    return True


def gather(folder, seeds, *, progress=None, should_stop=lambda: False):
    """Fly ``seeds`` as random approaches into ``folder``, several processes at once."""
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    count = workers_for(len(seeds))
    processes = [_spawn(["gather", "--out", str(folder), "--seeds", *map(str, seeds[k::count])]) for k in range(count)]

    last = [-1]

    def tick():
        done = len([p for p in folder.glob("ep_*.npz") if not p.name.endswith(".part.npz")])
        if progress and done != last[0]:
            last[0] = done
            progress("data", done, len(seeds), {})
    return _wait(processes, should_stop, tick)


def evaluate(model_folder, seeds, *, progress=None, should_stop=lambda: False):
    """Fly ``seeds`` with the stack in ``model_folder`` and merge what each process counted."""
    count = workers_for(len(seeds))
    outputs = [Path(model_folder) / f"_evaluation_{k}.json" for k in range(count)]
    processes = [_spawn(["evaluate", "--model-folder", str(model_folder), "--out", str(outputs[k]), "--seeds",
                         *map(str, seeds[k::count])]) for k in range(count)]
    last = [-1]

    def tick():
        ended = sum(p.poll() is not None for p in processes)
        if progress and ended != last[0]:
            last[0] = ended
            progress("evaluate", ended, count, {})
    if not _wait(processes, should_stop, tick):
        return None
    results = []
    for path in outputs:
        results.append(json.loads(path.read_text(encoding="utf-8")))
        path.unlink()
    return merge(results)


class TorchRun:
    """The torch trainer as a process whose progress lines are read as they come."""

    def __init__(self, python, data, out, bev_epochs, flow_epochs, seed):
        self.lines = queue.Queue()
        self.process = subprocess.Popen(
            [python, str(TRAINER), "--data", str(data), "--out", str(out), "--bev-epochs", str(bev_epochs),
             "--flow-epochs", str(flow_epochs), "--seed", str(seed)],
            cwd=str(ROOT), stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace",
            env={k: v for k, v in os.environ.items() if k != "PYTHONPATH"})
        self.errors = []
        threading.Thread(target=self._read, daemon=True).start()
        threading.Thread(target=lambda: self.errors.extend(self.process.stderr.readlines()[-20:]), daemon=True).start()

    def _read(self):
        for line in self.process.stdout:
            line = line.strip()
            if line.startswith("{"):
                try:
                    self.lines.put(json.loads(line))
                except ValueError:
                    pass
        self.lines.put(None)

    def follow(self, progress, should_stop):
        """Hand each line to ``progress`` until the trainer ends. Returns its last line, or None."""
        history, final = {"bev": [], "flow": []}, None
        while True:
            try:
                row = self.lines.get(timeout=.5)
            except queue.Empty:
                if should_stop():
                    self.process.terminate()
                    return None, history
                continue
            if row is None:
                break
            stage = row.get("stage")
            if stage in history:
                history[stage].append({k: v for k, v in row.items() if k not in ("stage", "epochs")})
                if progress:
                    progress(stage, row["epoch"], row["epochs"], row)
            elif stage == "done":
                final = row
            elif stage == "loaded" and progress:
                progress("bev", 0, 1, row)
        self.process.wait()
        if self.process.returncode != 0 or final is None:
            raise RuntimeError("GPU 학습이 실패했습니다: " + "".join(self.errors)[-600:])
        return final, history


def train(site, rig, store, *, episodes=48, epochs=20, seed=1, progress=None, should_stop=lambda: False, logger=None,
          workspace=None, deep=True):
    """Gather, train, compare and save. Returns the summary of the saved model (or None if stopped)."""
    started = time.perf_counter()
    episodes = int(min(max(episodes, 4), 400))
    epochs = int(min(max(epochs, 2), 80))
    seeds = [int(seed) * 1000 + k for k in range(episodes)]
    workspace = Path(workspace) if workspace else store.root.parents[1]
    datasets = workspace / "datasets/landing_assist"
    for stale in list(datasets.glob("ds-*")) + list(store.root.glob("_staging-*")):
        shutil.rmtree(stale, ignore_errors=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    data, staging = datasets / f"ds-{stamp}", store.root / f"_staging-{stamp}"
    staging.mkdir(parents=True, exist_ok=True)
    try:
        if not gather(data, seeds, progress=progress, should_stop=should_stop):
            return None
        split = write_split(data)
        train_files = [data / name for name in split["train"]]
        held_files = [data / name for name in split["held"]]
        held_seeds = [int(Path(name).stem.split("_")[1]) for name in split["held"]]
        gathered_s = time.perf_counter() - started

        python = find_trainer() if deep else None
        torch_run = TorchRun(python, data, staging, max(6, round(epochs * .7)), max(10, round(epochs * 2.5)), seed) if python else None

        (x, y, w), (ox, oy) = cell_samples(train_files, seed)
        (hx, hy, hw), (hox, hoy) = cell_samples(held_files, seed + 1, limit=1_000_000)
        if logger:
            logger.log("dataset", "학습 자료를 모았습니다", data={"cells": int(len(x)), "held_cells": int(len(hx)),
                                                              "objects": int(len(ox)), "held_objects": int(len(hox)),
                                                              "approaches": episodes, "trainer": python or "numpy"})
        cell_model, cell_history = train_cell_model((x, y, w), (hx, hy, hw), epochs=epochs, seed=int(seed),
                                                    progress=progress, should_stop=should_stop)
        object_model, object_history = train_object_model((ox, oy), (hox, hoy), epochs=max(epochs * 3, 30),
                                                          seed=int(seed), progress=progress, should_stop=should_stop)
        if should_stop():
            if torch_run:
                torch_run.process.terminate()
            return None
        cell_model.save(staging)
        if object_model is not None:
            object_model.save(staging)
        deep_result, deep_history, deep_error = None, {"bev": [], "flow": []}, None
        if torch_run:
            try:
                deep_result, deep_history = torch_run.follow(progress, should_stop)
            except RuntimeError as error:
                deep_error = str(error)
                if logger:
                    logger.log("deep_failed", deep_error, level="warning")
            if should_stop():
                return None
        if progress:
            progress("evaluate", 0, 1, {})
        measured = evaluate(staging, held_seeds, progress=progress, should_stop=should_stop)
        if measured is None:
            return None
        cells, kinds = measured["cells"], measured["objects"]
        cell_mode = max((name for name in ("mlp", "bev", "ensemble") if name in cells), key=lambda name: cells[name]["f1"])
        class_mode = max((name for name in ("cluster", "vote", "combined") if name in kinds),
                         key=lambda name: kinds[name]["balanced_accuracy"], default="cluster")
        architecture = bev_net.describe() if deep_result else {}
        architecture["cell"] = {"label": "칸 판정 MLP", "input": [len(FEATURES)], "layers": _mlp_layers(cell_model.net),
                                "parameters": int(sum(w.size for w in cell_model.net.weights)), "heads": ["장애물 확률"]}
        if object_model is not None:
            architecture["object"] = {"label": "물체 종류 MLP", "input": [10], "layers": _mlp_layers(object_model.net),
                                      "parameters": int(sum(w.size for w in object_model.net.weights)), "heads": ["종류 5가지"]}
        generator = measured["generator"] if deep_result else None
        share = .5
        if generator:
            # The share of draws that must agree is the one whose estimate overlaps the truth best.
            share = max(SHARES, key=lambda s: generator[f"generated_{int(s * 100)}"]["iou"])
            generator = {**generator, "generated": generator[f"generated_{int(share * 100)}"], "share": share,
                         "where": "never_seen"}
        card = {
            "schema_version": 2,
            "episodes": episodes, "held_episodes": len(held_files), "epochs": epochs, "seed": int(seed),
            "samples": {"cells": int(len(x)), "held_cells": int(len(hx)), "positive_cells": int(y.sum()),
                        "objects": int(len(ox)), "held_objects": int(len(hox)),
                        "frames": deep_result["train_frames"] if deep_result else None,
                        "held_frames": deep_result["held_frames"] if deep_result else measured["frames"]},
            "features": list(FEATURES), "object_classes": list(OBJECT_CLASSES),
            "modes": {"cells": "cell" if cell_mode == "mlp" else cell_mode, "classes": class_mode, "generated_share": share},
            "metrics": {
                "cells": {**cells, "learned": cells[cell_mode]},
                "objects": {**kinds, "learned": kinds.get(class_mode)},
                "generator": generator,
            },
            "history": {"cells": cell_history, "objects": object_history, **deep_history},
            "architecture": architecture,
            "trainer": {"deep": bool(deep_result), "device": deep_result.get("device") if deep_result else None,
                        "parity": deep_result.get("parity") if deep_result else None, "error": deep_error,
                        "python": Path(python).parent.parent.name if python else None},
            "seconds": round(time.perf_counter() - started, 1), "gather_seconds": round(gathered_s, 1),
        }
        saved = store.adopt(staging, card)
        if logger:
            logger.log("model_saved", "학습 모델을 저장했습니다", data={"model": saved["id"], "modes": card["modes"],
                                                                 "cells": cells, "generator": card["metrics"]["generator"]})
        return saved
    finally:
        # What was gathered is about a gigabyte for a hundred approaches and is of no use once the stack is saved.
        shutil.rmtree(staging, ignore_errors=True)
        shutil.rmtree(data, ignore_errors=True)


def _mlp_layers(net):
    sizes = net.sizes
    return [{"name": f"fc{k + 1}", "in": int(a), "out": int(b), "kernel": 0, "stride": 0, "parameters": int(a * b + b)}
            for k, (a, b) in enumerate(zip(sizes, sizes[1:]))]


class ModelStore:
    """Trained stacks under ``data/workspace/models/landing_assist/<id>``: weights and a card."""

    def __init__(self, root):
        self.root = Path(root)

    def list(self):
        if not self.root.exists():
            return []
        cards = []
        for folder in self.root.iterdir():
            card = folder / "card.json"
            if folder.is_dir() and folder.name.startswith("la-") and card.exists():
                try:
                    value = json.loads(card.read_text(encoding="utf-8"))
                except (OSError, ValueError):
                    continue
                cards.append(_summary(value))
        return sorted(cards, key=lambda item: item.get("created_at", ""), reverse=True)

    def card(self, identifier):
        return json.loads((self._folder(identifier) / "card.json").read_text(encoding="utf-8"))

    def load(self, identifier):
        if identifier in (None, "", "rule"):
            return EpisodeModels.rule()
        return self.load_folder(self._folder(identifier))

    @staticmethod
    def load_folder(folder, cell_mode=None, class_mode=None):
        """The stack in a folder. Without a card (a stack still being judged) every network there is used."""
        folder = Path(folder)
        card = json.loads((folder / "card.json").read_text(encoding="utf-8")) if (folder / "card.json").exists() else {}
        cells = LearnedCellModel.load(folder, card)
        label = card.get("label", "학습 모델")
        objects = (LearnedObjectModel.load(folder, id=card.get("id", folder.name), label=label)
                   if (folder / "object_model.npz").exists() else RuleObjectModel())
        bev = flow = None
        if (folder / "bev_net.npz").exists():
            weights, extra = bev_net.load(folder / "bev_net.npz")
            bev = bev_net.BevNet(weights, extra["mean"], extra["scale"])
        if (folder / "scene_flow.npz").exists():
            flow = bev_net.SceneFlow(bev_net.load(folder / "scene_flow.npz")[0])
        modes = card.get("modes", {})
        return EpisodeModels(cells, objects, bev, flow,
                             cell_mode=cell_mode or modes.get("cells") or ("ensemble" if bev else "cell"),
                             class_mode=class_mode or modes.get("classes") or ("combined" if bev else "cluster"),
                             generated_share=float(modes.get("generated_share", .5)))

    def adopt(self, staging, card):
        """Give a trained stack its place and its card."""
        now = datetime.now(timezone.utc)
        identifier = f"la-{now:%Y%m%d-%H%M%S}"
        folder = self.root / identifier
        folder.mkdir(parents=True, exist_ok=False)
        for name in ("cell_model.npz", "object_model.npz", "bev_net.npz", "scene_flow.npz"):
            if (Path(staging) / name).exists():
                shutil.copy2(Path(staging) / name, folder / name)
        local = datetime.now()
        card = {**card, "id": identifier, "label": f"학습 모델 {local:%m-%d %H:%M}", "created_at": now.isoformat()}
        (folder / "card.json").write_text(json.dumps(card, ensure_ascii=False, indent=1), encoding="utf-8")
        return _summary(card)

    def _folder(self, identifier):
        name = str(identifier)
        if not name.startswith("la-") or "/" in name or "\\" in name or ".." in name:
            raise ValueError("모델을 찾을 수 없습니다.")
        folder = self.root / name
        if not (folder / "card.json").exists():
            raise ValueError("모델을 찾을 수 없습니다.")
        return folder


def _summary(card):
    return {key: card.get(key) for key in ("id", "label", "created_at", "episodes", "held_episodes", "epochs", "samples",
                                           "metrics", "seconds", "history", "modes", "architecture", "trainer")}


def finite(value):
    return value if isinstance(value, (int, float)) and math.isfinite(value) else None
