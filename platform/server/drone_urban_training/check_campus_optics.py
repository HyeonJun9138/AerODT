"""Recapture a published model's frozen test poses with the current photographic assets."""

import argparse
import json

import onnxruntime as ort
import torch
from torch.utils.data import DataLoader

from intelligence.training.drone_urban.campus_capture import collect_campus, digest, verify_dataset
from intelligence.training.drone_urban.campus_training import CampusFrames
from intelligence.training.drone_urban.campus_validation import evaluate
from solutions.aam.flight_simulation.mission.campus_observation import campus_courses
from .__main__ import ROOT, RunLogger, lock, write_json
from .campus import capture_origin


class PublishedCampusModel(torch.nn.Module):
    def __init__(self, path, sha256):
        super().__init__()
        if digest(path) != sha256:
            raise ValueError("Published ONNX checksum mismatch")
        options = ort.SessionOptions()
        options.intra_op_num_threads = 3
        self.engine = ort.InferenceSession(
            str(path), sess_options=options, providers=["CPUExecutionProvider"]
        )

    def forward(self, image, attitude, lens):
        labels, distance, scale, _ = self.engine.run(
            None, {"rgb": image.numpy(), "attitude": attitude.numpy(), "lens": lens.numpy()}
        )
        return torch.from_numpy(labels), torch.from_numpy(distance[:, None]), torch.from_numpy(scale[:, None])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", help="Use an existing loopback capture origin")
    args = parser.parse_args()
    workspace = ROOT / "data/workspace"
    registry = workspace / "models/drone_urban"
    with lock(registry / "campus.lock"):
        active = json.loads((registry / "campus_active.json").read_bytes())
        published = workspace / "logs/runs" / active["run_id"]
        reference = json.loads((published / "evaluation.json").read_bytes())
        training = workspace / "datasets/drone_urban" / reference["dataset"]
        records = json.loads((training / "frames.json").read_bytes())
        source_hash = verify_dataset(training, records)
        if reference.get("dataset_sha256", source_hash) != source_hash:
            raise ValueError("Reference dataset checksum mismatch")
        definition = json.loads((training / "campus_capture.json").read_bytes())
        rows = [
            {k: r[k] for k in ("stem", "split", "block", "condition", "pose", "native")}
            for r in records
            if r["split"] == "test"
        ]
        anchors = [a for a in definition["anchors"] if a["split"] == "test"]
        logger = RunLogger(workspace, "drone_campus_optical_recheck", {"model_run": active["run_id"]})
        try:
            folder = workspace / "datasets/drone_urban" / logger.run_dir.name
            site, courses = campus_courses(ROOT / "data/simulation/drone")
            with capture_origin(args.base_url) as url:
                fresh = collect_campus(
                    folder,
                    url,
                    site,
                    courses["campus_loop"],
                    active["size"],
                    definition["views"],
                    definition["seed"],
                    lambda i, total, r: logger.log("capture", "held_out", data={"done": i, "total": total}),
                    reference_test=(anchors, rows),
                )
            model = PublishedCampusModel(published / "model.onnx", active["sha256"])
            loader = DataLoader(CampusFrames(folder, fresh, "test"), batch_size=4)
            torch.set_num_threads(3)
            result = evaluate(model, loader, torch.device("cpu"), {"factors": active["intervals"]})
            report = dict(
                run_id=logger.run_dir.name,
                model_run=active["run_id"],
                sha256=active["sha256"],
                dataset_sha256=verify_dataset(folder, fresh),
                reference_sha256=source_hash,
                blocks=[a["block"] for a in anchors],
                exposures=len(rows),
                test=result,
                reference_range=reference["test"]["range"],
            )
            write_json(logger.run_dir / "evaluation.json", report)
            write_json(
                registry / "campus_optics.json",
                {"run_id": logger.run_dir.name, "model_run": active["run_id"]},
            )
            logger.finish("completed")
            print(logger.run_dir.name, flush=True)
        except BaseException as exc:
            logger.finish("failed", str(exc))
            raise


if __name__ == "__main__":
    main()
