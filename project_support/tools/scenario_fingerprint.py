"""A fingerprint of a deterministic day, to prove a structure-only change kept behaviour.

Runs the day engine in its reduced (kinematic) mode, with no pilot pool, over the
Seoul example network and schedule for a fixed stretch of simulated time, and
hashes every event and a summary of every aircraft at fixed checkpoints. Run it
before and after a refactor (for example in a worktree of the previous commit)
and compare the digests: equal digests mean the same day.

usage: python project_support/tools/scenario_fingerprint.py [--hours 3] [--root <checkout>]
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--hours", type=float, default=3.0)
    parser.add_argument("--checkpoint-s", type=float, default=300.0)
    parser.add_argument("--root", default=str(Path(__file__).resolve().parents[2]))
    args = parser.parse_args(argv)
    root = Path(args.root).resolve()
    sys.path.insert(0, str(root))
    from digital_twin.model_library import flight_schedule, route_network
    from digital_twin.simulation.scenario_engine import ScenarioEngine

    example = root / "data/simulation/examples/seoul_uam"
    from digital_twin.model_library.vertiport_layout import generate_layout, validate_definition
    vertiports = []
    for record in json.loads((example / "vertiports.json").read_text(encoding="utf-8"))["vertiports"]:
        definition = validate_definition({k: v for k, v in record.items() if k not in ("id", "layout")})
        vertiports.append({**definition, "id": record["id"], "layout": generate_layout(definition)})
    routes = json.loads((example / "routes.json").read_text(encoding="utf-8"))
    network = route_network.network(routes["nodes"], routes["links"], vertiports)
    schedule = flight_schedule.read_schedule((example / "examples/fpl_all.csv").read_text(encoding="utf-8"),
                                             vertiports=vertiports)
    # Assembled as the scenario session assembles it, without the native pilot pool.
    from user_application.uam_mission.ground_control import VertiportGroundControl
    from user_application.uam_mission.vertiport_operator import VertiportOperators
    engine = ScenarioEngine(schedule, vertiports=vertiports, network=network,
                            ground_control=VertiportGroundControl(), vertiport_operators=VertiportOperators(vertiports))
    start = float(schedule["window"]["start_s"])
    end = start + args.hours * 3600.0
    digest, seen, checkpoints = hashlib.sha256(), 0, 0
    now = start
    while now < end:
        now = min(end, now + args.checkpoint_s)
        engine.advance(now)
        events = engine.events
        fresh = [e for e in events if e.get("event_sequence", 0) > seen]
        if fresh:
            seen = max(e.get("event_sequence", 0) for e in fresh)
        digest.update(json.dumps(fresh, sort_keys=True, default=str).encode())
        digest.update(json.dumps(engine.summary(), sort_keys=True, default=str).encode())
        checkpoints += 1
    print(json.dumps({"root": str(root), "simulated_s": end - start, "checkpoints": checkpoints,
                      "events": seen, "sha256": digest.hexdigest()}))


if __name__ == "__main__":
    main()
