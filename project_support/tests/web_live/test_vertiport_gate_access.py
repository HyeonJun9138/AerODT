"""Every real port retains one gate-side boarding room and stair per stand."""
import json
from pathlib import Path

from digital_twin.model_library.vertiport_layout import generate_layout, validate_definition


PORTS = json.loads((Path(__file__).parents[3] / "data/simulation/examples/seoul_uam/vertiports.json")
                   .read_text(encoding="utf-8"))["vertiports"]


def test_radial_ports_keep_a_separate_access_room_at_every_gate():
    for code in ("VP002", "VP015"):
        layout = generate_layout(validate_definition(next(p for p in PORTS if p["id"] == code)))
        terminal = layout["terminal"]
        assert not terminal.get("shared_access"), code
        assert len(terminal["cores"]) == len(layout["boarding_points"]), code
        assert all(core["gate"] == point["gate"] and core["boarding"] == point["id"]
                   for core, point in zip(terminal["cores"], layout["boarding_points"]))
        assert all("access_core" not in point and "access_path_m" not in point
                   for point in layout["boarding_points"])


def test_every_real_port_keeps_original_gate_core():
    for port in PORTS:
        layout = generate_layout(validate_definition(port))
        if "terminal" not in layout:
            continue
        terminal = layout["terminal"]
        assert not terminal.get("shared_access"), port["id"]
        assert len(terminal["cores"]) == len(layout["boarding_points"]), port["id"]
