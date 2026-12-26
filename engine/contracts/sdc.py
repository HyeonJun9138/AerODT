"""SDC verification twin: the seats other teams' work sits in.

The five simulation models and the four operating functions are supplied by other teams.
The twin calls them through these protocols and nothing else, so a supplied model or the
operating software replaces a stand-in without the run changing. The operating functions
may also run outside this process, on an engineering model (EM) or a verification PC; the
view they are given and the commands they return are then the same values carried as JSON
(communication/sdc_link.py, wire version 1).

Values cross these seats as plain mappings of JSON types, because the same values are
recorded and sent on the wire. The keys are fixed in include/aerodt/engine/contracts/sdc.hpp,
where the twin reads and writes them. The protocols below say what a model or an operating
function written in Python answers to; one that does can take the seat as it is.
"""
from typing import Mapping, Protocol, Sequence

from foundation.native import load

_native = load('sdc')

# Who produced a value in the integrated state: 'sim', 'em' or 'sw'.
SOURCES = _native.SOURCES
SOURCE_SIMULATION, SOURCE_EM, SOURCE_SOFTWARE = SOURCES

# What an operating function may ask the twin to carry out, and the keys each carries: 'analyse' (the verdict
# on one scene; it may carry `alert`, 'urgent' or 'normal'), 'replicate', 'send' and 'drop'.
COMMANDS = _native.COMMANDS
# The four operating functions a command is attributed to.
FUNCTIONS = _native.FUNCTIONS


class SatelliteModel(Protocol):
    """Orbit propagation and power: one satellite's state at a time."""

    def state(self, satellite_id: str, time_s: float, step_s: float, load_w: float, battery_soc: float) -> Mapping: ...


class CommunicationModel(Protocol):
    """Contact opportunities, delay and loss: the state of every link at a time."""

    def links(self, time_s: float, satellites: Mapping[str, Mapping]) -> Sequence[Mapping]: ...

    # The satellites that have a link with each other, up or not, each pair once.
    pairs: Sequence[tuple[str, str]]

    def next_ground_contact_s(self, satellite_id: str, time_s: float) -> float | None: ...


class ObservationModel(Protocol):
    """Scene supply: what each satellite images during a step, with place and time."""

    def scenes(self, time_s: float, step_s: float, satellites: Mapping[str, Mapping]) -> Sequence[Mapping]: ...


class ResourceModel(Protocol):
    """Computing and storage one satellite has."""

    def capacity(self, satellite_id: str) -> Mapping: ...


class MissionExecutionModel(Protocol):
    """How long carrying out a command takes on a simulated satellite."""

    def analysis_seconds(self, satellite_id: str, size_mb: float) -> float: ...

    def transfer_megabytes(self, link: Mapping, step_s: float) -> float: ...

    def load_w(self, computing: bool, transmitting: bool) -> float: ...


class OperatingFunctions(Protocol):
    """Mission composition, observation analysis, storage placement and transmission control
    for one satellite: given its view of the situation, the commands it wants carried out.

    Each datum in the view carries its `priority`, 'urgent' or 'normal'; where several
    transfers want one link, urgent ones go first. A run built with routes on
    (SdcRun(routes=True)) adds `routes`: for each satellite this one can reach over the links
    that are up, and each station one of those sees, the fewest-hop path from here with both
    ends included. A failed satellite is neither reached nor passed through."""

    def decide(self, view: Mapping) -> Sequence[Mapping]: ...
