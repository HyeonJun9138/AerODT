"""One flight by hand, with its log; the aircraft library alone owns the physical state. Flown in C++: src/manual_flight.cpp."""
from pathlib import Path

from data.python.aerodt.data.run_logger import RunLogger
from foundation.native import load

from .manual_ground import ManualGround

_native = load('manual_flight')


class ManualFlight(_native.ManualFlight):
    def __init__(self, plan, origin, runtime, workspace, decks=None, elevation=None, records=()):
        self.runtime = runtime
        self.ground = ManualGround(plan, tuple(records), decks or [], origin, Path(__file__).resolve().parents[4])
        super().__init__(plan, origin, runtime, self.ground, decks or [], elevation)
        if getattr(runtime, 'hand_turn', None):
            self.autopilot.set_turn(*runtime.hand_turn)
        self.logger = RunLogger(workspace, 'manual_flight', {
            'plan': plan, 'contact_model': 'session rendered deck polygons + local terrain; building walls unsupported',
            'deck_count': len(decks or [])})
        self.keep_log(self.logger.run_id, self.logger.log_text)

    def continue_plan(self, plan, advice=None):
        sample = super().continue_plan(plan, advice)
        self.ground.plan = plan
        return sample

    def close(self, status='stopped'):
        try:
            self.runtime.close()
        finally:
            self.logger.finish(status)
