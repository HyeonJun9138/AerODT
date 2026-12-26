"""One SDC verification run: its clock, its current state and the order things happen in. Calculated in C++: src/run*.cpp.

The run is the only owner of its state. Models are asked and operating functions are
asked; neither holds a copy. What leaves is a snapshot (plain values) for display and
recording, and one satellite's view for its operating functions.

Order of one step, fixed so that the same configuration always gives the same run:

    clock advance
    -> faults that have run out are cleared
    -> satellite model: every satellite's position and power, from the last step's load
    -> communication model: every link, with faults applied
    -> observation model: scenes taken during the step are stored where they were taken
    -> mission execution: analyses and transfers under way move on by one step, urgent data
       first on a link several transfers want
    -> operating functions: each living satellite is shown its view and its commands are
       carried out; a satellite run outside this process has the commands that arrived
       for it applied instead, and its view is handed back to be sent
    -> the load each satellite draws in the next step, and the samples verification uses

A satellite run outside (an engineering model or a verification PC) only computes: it is
told the situation and answers with commands. The twin still moves the satellite, its
links, its storage and its data.
"""
from collections import Counter
from types import MappingProxyType

from foundation.native import load
from solutions.satellite.mission_simulation.configuration import epoch_unix_s, validate
from solutions.satellite.mission_simulation.orbit import members_of
from solutions.satellite.mission_simulation.standin_models import build_models

_native = load('satellite_run')
# The rules of standin_functions.py, calculated in C++. That file stays whole because the kit hands it out.
StandInOperatingFunctions = load('standin_functions').StandInOperatingFunctions
LOW_BATTERY, EVENT_LIMIT, ALERT_MB = _native.LOW_BATTERY, _native.EVENT_LIMIT, _native.ALERT_MB


class SdcRun(_native.SdcRun):
    """A run of a configuration. This class checks the document, keeps it as `config` and seats the
    models it names; everything else is the C++ run. What a run shows (`data`, `events`, `links` ...)
    is a copy of what it has at that moment: it is changed by asking the run, never by writing there."""

    def __init__(self, config, run_id, functions=None, routes=False):
        self.config = validate(config)
        self.epoch = epoch_unix_s(self.config)
        self.members = members_of(self.config['constellation'])
        # Whoever sits in the seats is settled when the run is built.
        self.models = MappingProxyType(build_models(self.config, self.members, self.epoch))
        shell = self.config['constellation']
        # A satellite placed one by one may carry a name of its own (위성 A); one of a Walker pattern is its id.
        self.names = {item['id']: item['name'] for item in shell['orbits']} if shell['layout'] == 'orbits' else {}
        super().__init__(self.config, self.epoch, run_id, dict(self.models), functions or StandInOperatingFunctions(), bool(routes))

    @property
    def counts(self):
        return Counter(self.counted())
