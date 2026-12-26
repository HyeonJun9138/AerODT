"""Which logical processors are fast and which are efficient, and pinning a thread to them. In C++: src/processor_classes.cpp.

Nothing here raises. On another OS, on a CPU with a single class, or when Windows refuses, the answer is None or False and
the thread stays wherever the scheduler puts it.
"""
from foundation.native import load

_native = load('processor_classes')
_cpu_sets = _native.cpu_sets
scenario_worker_counts = _native.scenario_worker_counts
pin_current_thread = _native.pin_current_thread


def performance_sets():
    """CPU set ids of the most performant class, one tuple per physical processor; None unless hybrid."""
    return _native.performance_sets(_cpu_sets())


def efficiency_sets():
    """CPU set ids of every less performant class, one tuple per physical processor; None unless hybrid."""
    return _native.efficiency_sets(_cpu_sets())
