"""KP-2A exterior surfaces (2026-11-24): boom-to-wing fillets and propeller blades from a hover rotor design."""
import json
import math
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools/visual_assets"))
FOLDER = ROOT / "models/visual_assets/aircraft/civilian/kp2a"
SUFFIXES = {"PropellerA_CW_L": -1, "PropellerA_CCW_R": 1, "PropellerB_CCW_L": 1, "PropellerB_CW_R": -1}


@pytest.fixture(scope="module")
def refined():
    from split_rotor_nodes import read_glb
    return read_glb(FOLDER / "flight_kp2a_refined_model.glb")


def test_design_is_a_consistent_hover_rotor():
    from kp2a_propeller_blades import design, chord_ratio, pitch_deg
    d = design(1.4946)
    # momentum theory: T = 2 rho A v_i^2
    area = math.pi * 1.4946 ** 2
    assert d["hover_thrust_per_rotor_n"] == pytest.approx(1600 * 9.80665 / 4, rel=1e-3)
    assert 2 * 1.225 * area * d["induced_velocity_mps"] ** 2 == pytest.approx(d["hover_thrust_per_rotor_n"], rel=2e-3)
    assert .08 <= d["blade_loading_ct_sigma"] <= .14          # usual rotor blade loading
    assert .4 <= d["tip_mach"] <= .65
    assert 3 <= d["design_alpha_deg"] <= 7                    # below stall with margin
    pitches = [pitch_deg(x, d["inflow_ratio"], d["design_alpha_deg"]) for x in np.linspace(.25, 1, 16)]
    assert all(a > b for a, b in zip(pitches, pitches[1:]))   # washout toward the tip
    assert 15 <= pitches[0] - pitches[-1] <= 25               # ideal-twist range for this inflow
    chords = [chord_ratio(x) for x in np.linspace(.4, 1, 13)]
    assert all(a >= b for a, b in zip(chords, chords[1:]))    # tapered outboard of the maximum chord


def test_published_record_matches_the_design():
    from kp2a_propeller_blades import design
    flight = json.loads((FOLDER / "asset.json").read_text(encoding="utf-8"))["flight_visual"]
    record = flight["propeller_blades"]
    expected = design(record["tip_radius_m"])
    for key in ("blade_loading_ct_sigma", "inflow_ratio", "design_alpha_deg", "pitch_deg", "chord_m"):
        assert record[key] == expected[key]
    assert set(record["rotors"]) == set(SUFFIXES)
    assert "boom" in flight["visual_refinement"] and flight["boom_fairing"]["booms"].keys() == {"L", "R"}


@pytest.mark.parametrize("suffix", SUFFIXES)
def test_blades_lead_in_their_rotation_and_pitch_to_push_air_away_from_the_spinner(refined, suffix):
    from split_rotor_nodes import read_accessor
    doc, binary = refined
    node = next(i for i, n in enumerate(doc["nodes"]) if n.get("name") == f"KP2A_{suffix}_blades")
    points = np.asarray(read_accessor(doc, binary, doc["meshes"][doc["nodes"][node]["mesh"]]["primitives"][0]["attributes"]["POSITION"]))
    r = np.hypot(points[:, 0], points[:, 2])
    tip = r.max()
    turn = SUFFIXES[suffix]
    # at 75 % radius: the leading edge (the side moving ahead) sits higher (+Y, the thrust side) than the trailing edge
    band = np.abs(r - .75 * tip) < .01 * tip
    sector = points[band]
    angle = np.arctan2(sector[:, 2], sector[:, 0])
    first = np.abs(np.angle(np.exp(1j * (angle - angle[0])))) < .3   # one blade
    blade = sector[first]
    radial = np.array([np.cos(angle[0]), 0, np.sin(angle[0])])
    motion = turn * np.cross([0, 1, 0], radial)
    ahead = blade @ motion
    lead, trail = blade[np.argmax(ahead)], blade[np.argmin(ahead)]
    assert lead[1] > trail[1]
    pitch = math.degrees(math.atan2(lead[1] - trail[1], (lead - trail) @ motion))
    assert 8 < pitch < 18          # geometric pitch near 0.75 R (design 12-13 degrees plus section thickness)


def test_blade_meshes_are_closed_and_face_outward(refined):
    from split_rotor_nodes import read_accessor
    doc, binary = refined
    for suffix in SUFFIXES:
        node = next(n for n in doc["nodes"] if n.get("name") == f"KP2A_{suffix}_blades")
        primitive = doc["meshes"][node["mesh"]]["primitives"][0]
        positions = np.asarray(read_accessor(doc, binary, primitive["attributes"]["POSITION"]))
        faces = np.asarray(read_accessor(doc, binary, primitive["indices"])).reshape(-1, 3)
        # the sharp trailing edge is a seam of split vertices: weld by position before counting edges
        _, weld = np.unique(np.round(positions, 7), axis=0, return_inverse=True)
        welded = weld.reshape(-1)[faces]
        edges = np.sort(np.r_[welded[:, [0, 1]], welded[:, [1, 2]], welded[:, [2, 0]]], axis=1)
        _, counts = np.unique(edges, axis=0, return_counts=True)
        assert (counts == 2).all(), f"{suffix}: open or non-manifold blade surface"
        tri = positions[faces]
        signed = np.einsum("ij,ij->i", tri[:, 0], np.cross(tri[:, 1], tri[:, 2])).sum() / 6
        assert signed > 0, f"{suffix}: blades enclose negative volume (inward faces)"


def test_booms_take_the_wing_paint_and_their_fillets_meet_wing_and_boom(refined):
    from build_kp2a_refined_visual import world_matrices
    from kp2a_boom_fairing import BOOMS, WING, WingSurface, _triangles
    from split_rotor_nodes import read_accessor
    doc, binary = refined
    worlds = world_matrices(doc)
    names = {n.get("name"): i for i, n in enumerate(doc["nodes"])}
    white = next(i for i, m in enumerate(doc["materials"]) if m.get("name") == "MI_CarPaint_White")
    wing = WingSurface(*_triangles(doc, binary, worlds, names[WING]))
    for label, boom in BOOMS.items():
        assert {p["material"] for p in doc["meshes"][doc["nodes"][names[boom]]["mesh"]]["primitives"]} == {white}
        fillet = names[f"KP2A_boom_{label}_wing_fillet"]
        primitive = doc["meshes"][doc["nodes"][fillet]["mesh"]]["primitives"][0]
        assert primitive["material"] == white
        points = np.asarray(read_accessor(doc, binary, primitive["attributes"]["POSITION"]))
        points = (np.c_[points, np.ones(len(points))] @ worlds[fillet].T)[:, :3]
        # every fillet point lies outside the wing (or at most the tuck depth inside it) and never floats
        # more than the fillet radius above or below the wing skin
        inside, above = 0, []
        for p in points[::7]:
            heights = wing.hits(p[0], p[2])[0]
            heights = heights[np.abs(heights - p[1]) < .2]
            if len(heights) < 2:
                continue
            top, bottom = heights.max(), heights.min()
            if top - bottom < .03:                                 # the leading edge's own nose: the fairing starts in it
                continue
            if bottom + .004 < p[1] < top - .004:
                inside += 1
            above.append(min(abs(p[1] - top), abs(p[1] - bottom)))
        assert inside == 0, f"boom {label}: fillet points buried in the wing"
        assert max(above) < .065
