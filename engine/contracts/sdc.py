"""SDC verification twin: the seats other teams' work sits in.

The five simulation models and the four operating functions are supplied by other teams.
The twin calls them through these protocols and nothing else, so a supplied model or the
operating software replaces a stand-in without the run changing. The operating functions
may also run outside this process, on an engineering model (EM) or a verification PC; the
view they are given and the commands they return are then the same values carried as JSON
(communication/sdc_link.py, wire version 1).

Values cross these seats as plain mappings of JSON types, because the same values are
recorded and sent on the wire. The keys are fixed here.
"""
from typing import Mapping, Protocol, Sequence

# Who produced a value in the integrated state.
SOURCE_SIMULATION = 'sim'
SOURCE_EM = 'em'
SOURCE_SOFTWARE = 'sw'
SOURCES = (SOURCE_SIMULATION, SOURCE_EM, SOURCE_SOFTWARE)

# What an operating function may ask the twin to carry out, and the keys each carries.
COMMANDS = {
    # observation analysis: the verdict on one scene. It may carry `alert`, 'urgent' or 'normal': the scene shows
    # an event, and a small kept datum telling of it is made on this satellite with that priority.
    'analyse': ('data_id', 'keep'),
    'replicate': ('data_id', 'to'),       # storage placement: copy to another satellite
    'send': ('data_id', 'to'),            # transmission control / tasking: hand over to a neighbour or a ground station
    'drop': ('data_id',),                 # storage placement: release this satellite's copy
}
# The four operating functions a command is attributed to.
FUNCTIONS = ('mission_composition', 'observation_analysis', 'storage_placement', 'transmission_control')


class SatelliteModel(Protocol):
    """Orbit propagation and power: one satellite's state at a time."""

    def state(self, satellite_id: str, time_s: float, step_s: float, load_w: float, battery_soc: float) -> Mapping: ...


class CommunicationModel(Protocol):
    """Contact opportunities, delay and loss: the state of every link at a time."""

    def links(self, time_s: float, satellites: Mapping[str, Mapping]) -> Sequence[Mapping]: ...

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
