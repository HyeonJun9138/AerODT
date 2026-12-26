"""Observe the existing fleet pilots at sensor cadence, without changing guidance."""
from foundation.native_seat import passes_on
from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots

SENSOR_STEP_S=.02


@passes_on
class SensorScenarioPilots(ScenarioPilots):
    """While `capture` is on, every step is flown in pieces of the sensor cadence and what was measured after each is kept."""

    def __init__(self,*args,**kwargs):
        super().__init__(*args,**kwargs);self.capture=True

    @property
    def capture(self):return self._capture

    @capture.setter
    def capture(self,wanted):
        self._capture=bool(wanted);self._fleet.set_sample_cadence(SENSOR_STEP_S if self._capture else None)

    def drain(self):
        """{aircraft: ([(seconds into its last step, state), ...], the legs of its flight, where it waits)}, each step once."""
        return self._fleet.take_samples()
