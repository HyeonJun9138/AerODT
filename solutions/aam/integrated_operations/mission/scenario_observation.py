"""Read-only operational views shared by Simulation and Physical observations. Calculated in C++: src/day_panels_*.cpp.

The caller owns the engine and serializes reads against its tick. Nothing here
advances it, commands a pilot, or owns a second runtime state. The session asks
for the same panels in its own lock (scenario_session.py, bindings/played_day.cpp).
"""
from foundation.native import load
from solutions.aam.integrated_operations.mission.ground_crew import _segment_distance, marshaller_post  # noqa: F401

_native = load('day_panels')
FleetRows, DeckPeople = _native.FleetRows, _native.DeckPeople


class ScenarioObservation:
    """The panels over `self.engine`, a ScenarioEngine; without one there is nothing to say."""
    engine = None
    state = 'idle'

    def _fleet_rows(self):
        return FleetRows(self.engine)

    @property
    def _people(self):
        """What the passengers' panel remembers from one question to the next. Another engine is another day."""
        known = self.__dict__.get('_people_of_day')
        if known is None or known[0] is not self.engine:
            known = self.__dict__['_people_of_day'] = self.engine, DeckPeople()
        return known[1]

    def _panel(self, name, identifier=''):
        if self.engine is None:
            return {"schema_version": 1, "loaded": False, "aircraft": []} if name == 'pilots' else None
        return self._fleet_rows().panel(name, identifier, self.state, self._people)

    def aircraft(self, aircraft_id):
        """One airframe, whether it is flying or standing on a deck."""
        return self._panel('aircraft', str(aircraft_id))

    def passengers(self):
        """Everybody walking to or from an aircraft right now, and their path.

        Only the aircraft actually loading or unloading are in it, so the list
        is a handful even on a busy morning; the display draws the ones it can
        see and leaves the rest as a count.
        """
        return self._panel('passengers')

    def vertiport(self, vertiport_id):
        """What one deck is doing: who is on it, who is coming, who is waiting."""
        return self._panel('vertiport', vertiport_id)

    def vertiport_summary(self):
        """Every deck at once: what is on it, coming to it and waiting for it."""
        return self._panel('vertiports')

    def pilot_operations(self):
        return self._panel('pilots')

    def _movement(self, aircraft, vertiport_id):
        """Where this aircraft is going on this deck's surface, or None."""
        return self._fleet_rows().movement(aircraft, vertiport_id)

    def _gathering(self, now):
        """Who waits in the lounges for the next flight of a parked aircraft."""
        return self._fleet_rows().gathering(self._people, now)

    def _ground_crew(self, now):
        """Each stand's stair hand, marshaller and charging hand, as timelines (ground_crew.py)."""
        return self._fleet_rows().ground_crew(self._people, now)
