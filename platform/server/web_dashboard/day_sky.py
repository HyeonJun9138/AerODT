"""The satellites of now, for a page that watches them while the same window flies a scheduled day.

A flown day owns the twin's clock and the sky is put away from it (application.update_once): a rehearsal of UAM
needs no orbits. A satellite page opened in that window would then stay empty until the day is ended, with nothing on
it saying why. It is shown the real sky at the real time instead, worked out only while such a page is connected and
once a second. The day, its clock and what every other page is sent do not change.
"""
import dataclasses
import logging
import time

from communication.web.satellite_detail import SATELLITE_WIRE_SECONDS

LOGGER = logging.getLogger(__name__)


class DaySky:
    def __init__(self, synchronizer, records, clock=time.time):
        self._synchronizer, self._records, self._clock = synchronizer, records, clock
        self._shown = None  # (time, satellites), replaced whole: the stream reads it from other threads
        self._day = False

    def due(self):
        return self._shown is None or not 0 <= self._clock() - self._shown[0] < SATELLITE_WIRE_SECONDS

    def refresh(self):
        """Work the sky out for now. The caller runs this where it runs the synchronizer, never beside it."""
        now, before = self._clock(), self._shown[1] if self._shown else ()
        orbits = [record for record in self._records.records() if record.format == "celestrak_gp"]
        try:
            self._shown = now, tuple(self._synchronizer.synchronize(orbits, now, previous=before))
        except Exception as error:  # the day goes on, and the page keeps the last sky
            LOGGER.exception("Sky beside the day failed: %s", type(error).__name__)
            self._shown = now, before  # asked again in a second, not with every beat of the day

    def put_away(self):
        """A day is flown and nobody watches the sky."""
        self._day, self._shown = True, None

    def clear(self):
        """No day is flown: the twin has the sky itself."""
        self._day, self._shown = False, None

    def find(self, entity_id):
        shown = self._shown
        return next((entity for entity in shown[1] if entity.entity_id == entity_id), None) if shown else None

    def presenter(self, present):
        """The satellite audience's presenter (ScopedWires) with this sky in place of the day's empty one."""
        def shown_sky(snapshot):
            shown = self._shown
            if shown is None and self._day:
                # The first answer of a page that has just come. It must not carry the clock of the day: where that
                # is ahead of now, the page would refuse the sky of now as older until the real time has caught up.
                shown = self._clock(), ()
            if shown is None:
                return present(snapshot)
            view, options = present(dataclasses.replace(snapshot, entities=shown[1], state_time=shown[0]))
            return view, dict(options, clock_rate=None)  # real time, however fast the day is played
        return shown_sky
