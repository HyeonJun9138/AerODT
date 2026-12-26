"""Evidence-linked retrospective diagnostics, never authority to change a plan. Calculated in C++: src/operations_diagnostics.cpp.

`build_diagnostics(source, report)` answers a dict. Its '_sorties' are the evaluated flights, which only the other functions read.
"""
from foundation.native import load

_native = load('operations_diagnostics')
build_diagnostics = _native.build_diagnostics
select_diagnostics = _native.select_diagnostics
diagnostic_sortie = _native.diagnostic_sortie
diagnostic_export = _native.diagnostic_export


class SnapshotExpired(ValueError):
    pass
