"""Static route preparation must not repeat during live ground proposals."""
import hashlib
from copy import deepcopy

from engine.contracts.ground_operations import GroundObservation, GroundRequest
from solutions.aam.integrated_operations.mission import ground_control


LAYOUT = {
    "nodes": [
        {"id": "G1", "position_m": [0.0, 0.0]},
        {"id": "A", "position_m": [10.0, 0.0]},
        {"id": "F1", "position_m": [20.0, 0.0]},
    ],
    "edges": [
        {"from": "G1", "to": "A", "length_m": 10.0},
        {"from": "A", "to": "F1", "length_m": 10.0},
    ],
    "gates": [{"id": "G1"}],
    "fatos": [{"id": "F1"}],
}


def test_repeated_proposal_reuses_static_geometry_and_route_id_but_reads_new_observation(monkeypatch):
    control = ground_control.VertiportGroundControl()
    control.configure_vertiport("V", LAYOUT, radius_m=1.0)
    route_calls = []
    digest_calls = []
    actual_geometry = ground_control.route_geometry
    actual_sha1 = hashlib.sha1

    def counted_geometry(points):
        if len(points) > 1:
            route_calls.append(points)
        return actual_geometry(points)

    def counted_sha1(payload):
        digest_calls.append(payload)
        return actual_sha1(payload)

    monkeypatch.setattr(ground_control, "route_geometry", counted_geometry)
    monkeypatch.setattr(ground_control.hashlib, "sha1", counted_sha1)
    first = control.propose_routes("V", "G1", "F1", aircraft_id="A", radius_m=1.0)
    blocker = GroundObservation("B", "V", (0.0, 10.0), 1.0)
    second = control.propose_routes("V", "G1", "F1", aircraft_id="A",
                                    observations=[blocker], radius_m=1.0)

    assert len(route_calls) == len(digest_calls) == 1
    assert first[0].route_id == second[0].route_id
    assert first[0].path_m == second[0].path_m == ((0.0, 0.0), (0.0, 10.0), (0.0, 20.0))
    assert first[0].blocked_by == ()
    assert second[0].blocked_by == ("B",)
    assert second[0].clear_distance_m < first[0].clear_distance_m


def test_reconfiguring_the_same_port_replaces_static_proposal_geometry():
    control = ground_control.VertiportGroundControl()
    control.configure_vertiport("V", LAYOUT, radius_m=1.0)
    first = control.propose_routes("V", "G1", "F1", radius_m=1.0)[0]

    changed = deepcopy(LAYOUT)
    changed["nodes"][1]["position_m"] = [10.0, 10.0]
    control.configure_vertiport("V", changed, radius_m=1.0)
    second = control.propose_routes("V", "G1", "F1", radius_m=1.0)[0]
    assert second.path_m != first.path_m
    assert second.distance_m > first.distance_m

    control.reset()
    control.configure_vertiport("V", LAYOUT, radius_m=1.0)
    third = control.propose_routes("V", "G1", "F1", radius_m=1.0)[0]
    assert third.path_m == first.path_m


def test_repeated_departure_rechecks_use_current_local_positions_envelopes_and_claims(monkeypatch):
    control = ground_control.VertiportGroundControl()
    control.configure_vertiport("V", LAYOUT, radius_m=2.0)
    detected = []
    actual = ground_control.RouteGeometry.occupied_intervals

    def counted(*args):
        detected.append(1)
        return actual(*args)

    monkeypatch.setattr(ground_control.RouteGeometry, "occupied_intervals", counted)
    near = GroundObservation("B", "V", (1.8, 10.0), 1.0)
    far = GroundObservation("B", "V", (10.0, 10.0), 1.0)

    def inspect(traffic, radius=1.0):
        return control.propose_routes("V", "G1", "F1", aircraft_id="A",
                                      observations=traffic, radius_m=radius)[0]

    blocked = inspect([near])
    assert blocked.blocked_by == ("B",)
    queries = len(detected)
    assert queries and inspect([near, GroundObservation("C", "Y", (0., 0.), 1.)]) == blocked
    assert len(detected) == queries
    assert inspect([near], radius=.5).blocked_by == ()
    assert inspect([far]).blocked_by == ()
    claim = GroundRequest(aircraft_id="C", flight_id="FC", vertiport_id="V", route_id="cross",
                          path_m=((0., 10.), (10., 10.)), distance_m=0., speed_mps=0.,
                          max_speed_mps=2., radius_m=1., requested_s=0.)
    control.authorize([claim], [], 0.)
    assert inspect([far]).blocked_by == ("C",)
    control.release("C")
    assert inspect([far]).blocked_by == ()
