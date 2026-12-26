"""Orbit design analysis: what a constellation gives before any operation is simulated.

Given a shell (height, inclination, planes, satellites per plane, phasing) or orbits listed
one by one (a close cluster), the ground stations and the observation targets, it steps the geometry over a day and counts: how
long each station sees a satellite, how often each target is revisited, how much of the
orbit is in shadow, and how much of the time a satellite can reach the ground through the
inter-satellite links. It uses the same geometry and the same link rule as the run's
stand-in models, so a design looked at here behaves the same when it is run.

Stateless: the same design gives the same answer, and nothing is kept. Calculated in C++:
include/aerodt/solutions/satellite/orbit_design/analysis.hpp and src/analysis*.cpp, without the
interpreter's lock and over a few threads. This file checks the design it is given.
"""
from foundation.native import load
from solutions.satellite.mission_simulation.configuration import default_configuration, epoch_unix_s, validate

_native = load('orbit_design_analysis')
SAMPLE_S, RING_POINTS = _native.SAMPLE_S, _native.RING_POINTS
# The parts a design is made of, on their own: how many hops each satellite is from a source over the links that
# are up, and the bookkeeping of one observation that waits for a path to its station.
_reachable, _Opportunity = _native.reachable, _native.Opportunity


def analyse(design):
    """Figures and drawing data for one design. `design` is a run configuration, or the
    parts of one that matter here, with `hours` to look over (1 to 72, default 24)."""
    if not isinstance(design, dict):
        raise ValueError('설계가 객체가 아닙니다.')
    hours = design.get('hours', 24)
    if isinstance(hours, bool) or not isinstance(hours, (int, float)) or not 1 <= hours <= 72:
        raise ValueError('분석 기간: 1~72시간이어야 합니다.')
    config = validate({key: value for key, value in design.items() if key in default_configuration()})
    if 'opportunity' in design and not isinstance(design['opportunity'], dict):
        raise ValueError('관측 조건을 확인하세요.')
    return _native.analyse(config, epoch_unix_s(config), hours, design.get('opportunity'))
