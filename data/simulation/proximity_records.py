"""Sampled simulation distances, not predicted CPA or continuous collision proof.

Consumes detached state dictionaries and never changes the running world.
The minimum of each metric retains its own simultaneous distances and context.
Compared and written in C++ (include/aerodt/data/simulation/proximity_records.hpp);
the folder of the run and its manifest come from the run logger.
"""
import copy

from data.python.aerodt.data.run_logger import RunLogger
from foundation.native import load
from foundation.replaceable import ReplaceableMethods

_native = load('proximity_records')


class ProximityRecords(ReplaceableMethods, _native.ProximityRecords):
    def __init__(self, workspace, scenario_id, policy, *, virtual_date=None, series_id=None):
        logger = RunLogger(workspace, 'scenario_proximity',
            {'scenario_id': scenario_id, 'policy': copy.deepcopy(policy),
             'virtual_date': virtual_date, 'series_id': series_id,
             'source': 'simulation_state_samples', 'continuous_minimum_guaranteed': False})
        super().__init__(str(logger.run_dir), scenario_id, policy)
        self._use_methods_of_class()
        self.logger, self.directory = logger, logger.run_dir

    def close(self):
        if not self.stopped:
            self.flush()
            self.logger.finish('closed')
            self.stop()
