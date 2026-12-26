"""PSU-owned waiting reservations, separate from observed aircraft state.

Where the waiting bays around a landing pad can be, who has which, and whether
an aircraft may fly to its bay (or back to the approach) now. All of it is C++
(`holding_queue.hpp`). A reservation is one shared record that reads and writes
like a dict: the engine keeps it and writes into it while the queue moves it.
"""
from foundation.native import load
from foundation.replaceable import ReplaceableMethods

_native = load('holding_queue')

BROAD_PHASE_MARGIN_M = _native.BROAD_PHASE_MARGIN_M

relative, nearby = _native.relative, _native.nearby
clip_height, blocks_leg = _native.clip_height, _native.blocks_leg
settled_return = _native.settled_return
paused_return_yields = _native.paused_return_yields
vacates_paused_corridor = _native.vacates_paused_corridor
positions, fato_positions = _native.positions, _native.fato_positions
required_bay_height, surveyed_sites = _native.required_bay_height, _native.surveyed_sites


class HoldingQueue(ReplaceableMethods, _native.HoldingQueue):
    """The reservations of one traffic manager; `transfer_clear` may be replaced on an object."""

    def __init__(self):
        super().__init__()
        self._use_methods_of_class()
        self._no_new_attributes()
