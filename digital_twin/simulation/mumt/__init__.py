"""MUMT vehicle models and guidance carried over from the DSS_KU SIM (v1.7.69).

- geo: flat lon/lat <-> local ENU and the heading conventions.
- turn_dynamics: coordinated-turn relations and turn-rate caps.
- uav, lah: the UAV point-mass model and the LAH model.
- waypoint_guidance: UAV waypoint guidance (WaypointGuidance) and WaypointTarget.
- lah_guidance: deterministic LAH waypoint motion (LAHGuidance).
- flight_path: ICD FlightPath -> WaypointTargets, and the vehicle's start on its route.
- camera_modes: camera operation modes 1-4 and 6, and the per-aircraft CameraTask.
- targets: ground targets, the air-defence threat, the target-type table.
- parameters: the mumt_uav and mumt_lah model_library packages.

The mission loop (plan application, tracking, attacks, 0401/0402 reports) is not here.
"""
