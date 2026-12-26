"""What the batteries of a day do. The rules are in C++ (scenario_energy.hpp); it grants no clearance and changes no flight."""
from foundation.native import load

_native = load('scenario_engine')

record, depart, arrive, advance = (_native.record_energy, _native.energy_depart, _native.energy_arrive,
                                   _native.energy_advance)
usable_charger, _connection = _native.usable_charger, _native.charging_connection
arrival_observation = _native.arrival_observation
_pad_vacate, _native_terminal_times = _native.pad_vacate_s, _native.terminal_times
