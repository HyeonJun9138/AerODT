"""Where each stand's ground crew are and what they are about to do (display only). Calculated in C++: src/ground_crew.cpp.

The record of an aircraft's cabin is a file and the socket of a charger the energy model's: both are asked for from here.
"""
from foundation.native import load
from models import passenger_boarding as boarding

_native = load('ground_crew')

SCHEMA = 2
CREW_MPS = boarding.CREW_MPS
CABLE_MPS, PLUG_S = _native.CABLE_MPS, _native.PLUG_S
MARSHAL_RANGE_M, KEEP_S = _native.MARSHAL_RANGE_M, _native.KEEP_S

marshaller_post, _segment_distance = _native.marshaller_post, _native.segment_distance


class GroundCrew:
    """Keeps what the crew of one day were last seen doing. Whoever asks for another day makes another one."""

    def __init__(self):
        self._crew = _native.GroundCrew()

    def rows(self, engine, now):
        """The crew who have something to do (or are just walking back in); everybody else is in their place."""
        from engine.simulation import scenario_energy
        return self._crew.rows(engine, now, boarding.cabin_profile, scenario_energy._connection)

    def stations(self, engine):
        """Where every stand's crew wait: deck -> {deck_m, stands: {stand: [lon, lat, dlon, dlat, bearing]}}."""
        return self._crew.stations(engine)

    def _standing_aircraft(self, engine, deck, layout):
        """Every aircraft standing still on this deck, as rings in its axes and a key that changes when one moves."""
        return _native.standing_aircraft(engine, deck, layout, boarding.cabin_profile)
