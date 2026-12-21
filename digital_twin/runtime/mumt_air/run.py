"""AirTeamingRun: a fighter–UAV manned-unmanned teaming scenario (전투기–무인 편대기 MUM-T) carried out
step by step.

A scenario (data/simulation/examples/mumt_air/*.json) puts ROKAF KF-21 leads, loyal wingmen, an
EW UAV and a small-drone swarm against a fictional air-defence network and walks through phases
(simulation/mumt_air/scenario.py). The run owns all current state and hands out fresh JSON-ready
snapshots; it never imports the application layer.

The step (STEP_S = 0.1 s): every aircraft flies its order (point-mass kinematics), ground targets
move, weapons in flight fly and resolve. Every tenth step (the slow clock, 1 s) the sensor and
decision side runs: GNSS jamming and INS drift, datalink quality and delegated authority, radar
coverage under jamming, red air defence (track, fire, command guidance), red fighters, blue
sensors (direction finding, EO/IR search, air radar tracks, battle damage assessment), the
exposure count, approvals and re-auctions, and then the phase machine. Lines of sight from fixed
sites come from horizon tables built at load, and the ingress plans are computed at load, so a
mean step stays well under a millisecond.

Fidelity: flight, weapons and the red side's behaviour are simple and visual. The sensor and
jamming side carries a little physics (simulation/mumt_air/jamming.py, geolocation.py,
terrain_masking.py): radar range under stand-off and self-protection noise jamming with
burn-through, datalink SINR, GNSS J/S with INS drift, direction-finding least squares with its
GDOP, A* terrain masking, auction rounds.

Detection rules the run applies:
- A red radar sees a blue aircraft inside R(θ) · (σ/σ_fighter)^(1/4) with a terrain line of sight
  (its horizon table). A SAM fires once it has tracked the aircraft for fireAfterS inside its
  engagement range; its missile is command-guided and loses guidance after 3 s without track.
- A SAM-P team sees by infrared (range x the aircraft's IR factor, below its ceiling, line of
  sight) and stays hidden until it fires; then it is a pop-up threat: the ingress is re-planned
  around it and its task is auctioned.
- Air-to-air radar has no terrain masking (both sides fly high); a field of regard of ±60°.
- The datalink and GNSS jammers are free-space (no terrain), see jamming.py.
- Exposure seconds (metrics.exposureS) are counted for the ingress leader the way the plan counts
  them: inside a known radar's clear-sky range for that aircraft and in its line of sight.
- EO/IR finds an uncued ground target inside eoSearchM; a cued object (a fix, a launch flash, a
  brief) is looked at out to eoRangeM, and a sighting only replaces a fixed object's position
  when it is better. A sighting is off by the observer's own navigation error (GNSS/INS).

Tasks and engagement:
- Tasks are allocated by auction (simulation/mumt_air/auction.py) or assigned, and carried out only
  once approved (by the approver's delay; an unmanned assignee needs its datalink for the
  approval to arrive). Re-auctions follow a loss (the lost aircraft's unfinished tasks) and a pop-up
  threat (its task); both may move tasks other bidders have not started yet. Open tasks go to the
  next aircraft that becomes free. A manned aircraft does not bid into a live air-defence ring.
- A strike step may name an approach point (`via`): the attack then runs down the line from there
  to the target and does not pop up or release until lined up within 2° (inside a jamming notch).
  A bomb guided to coordinates waits for an aimpoint good to 3 lethal radii.
- A blue UAV with its datalink lost carries on with its approved task under delegated authority for
  delegationS, then holds, returns home or flies back toward its lead (afterDelegation); it never
  starts a task approved after the loss, receives no new orders until the link is back, and is left
  out of auctions meanwhile.

Snapshot (snapshot()): the keys of the page contract, plus `leaderID`, `tracked` and `radar` on
aircraft, `altitude` on threats, targets, jammers and estimates, `tasks`, `approvals` and `auction`
(the latest), and metrics `auctions`, `linkLossTotalS`, `lossesBlue`, `lossesRed`, `replans`.
"""
from __future__ import annotations

import copy
import math
import random
from collections import deque
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

from digital_twin.contracts.mumt_air import (AIRCRAFT_MODELS, JAMMER_KINDS, JAMMER_VISUALS, TARGET_TYPES, TARGET_VISUALS,
                                            THREAT_TYPES, THREAT_VISUALS, WEAPONS)
from digital_twin.simulation.mumt.geo import GeoConverter
from digital_twin.simulation.mumt_air import jamming as ew
from digital_twin.simulation.mumt_air.auction import Bid, run_auction
from digital_twin.simulation.mumt_air.geolocation import BearingFix
from digital_twin.simulation.mumt_air.kinematics import (
    Mover, Route, bearing, formation_command, orbit_heading, performance_for, pursuit_heading,
)
from digital_twin.simulation.mumt_air.scenario import PhaseMachine, parse, phases_of
from digital_twin.simulation.mumt_air.terrain_masking import (
    HorizonTable, MaskingGrid, exposure_seconds, line_of_sight, path_length,
)
from digital_twin.simulation.mumt_air.weapons import (
    ARM_QUIET_FACTOR, GUIDANCE_LOST_AFTER_S, GUIDANCE_LOST_FACTOR, SHOT_SHOWN_AFTER_END_S, Shot, aim_factor,
    base_pk, shot_rng, weapon as weapon_spec,
)

Ground = Callable[[float, float], Optional[float]]

STEP_S = 0.1
SLOW_STEPS = 10                 # the slow clock (1 s)
TF_STEPS = 5                    # terrain-following altitude refresh (0.5 s)
HIGH_ABOVE_GROUND_M = 1500.0    # above this the ground under an aircraft is refreshed on the slow clock
EVENTS_SHOWN = 12
DEFAULT_MAX_S = 1800.0
FALL_MPS = 60.0
SENSOR_ERROR_M = 10.0           # an EO/IR sensor's own target location error (1 σ per axis)
MAX_TABLE_RANGE_M = 60_000.0
CORRIDOR_ALIGN = math.tan(math.radians(2.0))   # an attack run down a corridor: lined up within 2°
COMMAND = 'command'             # an approver off board (상급 지휘소)
COMMAND_LABEL = '상급 지휘소'

# Radar cross-section relative to a fighter: detection range scales with its fourth root.
RCS_RATIO = {'kf21': 1.0, 'lowus': 0.3, 'ew_uav': 1.0, 'swarm_drone': 0.02, 'bandit_fighter': 1.0}
# Infrared signature factor on a MANPADS seeker's acquisition range.
IR_FACTOR = {'kf21': 1.0, 'lowus': 0.7, 'ew_uav': 0.8, 'swarm_drone': 0.5, 'bandit_fighter': 1.0}
# Sensors by model (scenario-scale): air radar range against a fighter, its field of regard,
# EO/IR range on a cued ground object (tracking, refining a fix, damage assessment), EO/IR
# search range for an uncued one (finding it), direction-finding (ESM) range.
SENSORS = {
    'kf21': {'airRadarM': 55_000.0, 'radarFovDeg': 60.0, 'eoRangeM': 25_000.0, 'eoSearchM': 8_000.0, 'dfRangeM': 0.0},
    'lowus': {'airRadarM': 45_000.0, 'radarFovDeg': 60.0, 'eoRangeM': 12_000.0, 'eoSearchM': 8_000.0, 'dfRangeM': 0.0},
    'ew_uav': {'airRadarM': 0.0, 'radarFovDeg': 60.0, 'eoRangeM': 0.0, 'eoSearchM': 0.0, 'dfRangeM': 0.0},
    'swarm_drone': {'airRadarM': 0.0, 'radarFovDeg': 60.0, 'eoRangeM': 4_000.0, 'eoSearchM': 3_000.0, 'dfRangeM': 45_000.0},
    'bandit_fighter': {'airRadarM': 22_000.0, 'radarFovDeg': 60.0, 'eoRangeM': 0.0, 'eoSearchM': 0.0, 'dfRangeM': 0.0},
}
# Threat sites by type (scenario-scale): radar range on a fighter, missile reach, magazine,
# seconds of track before firing, reload, height of the antenna or team above the ground.
THREAT_DEFAULTS = {
    'SAM-A': {'radarR0M': 11_000.0, 'engagementRangeM': 15_000.0, 'missiles': 4, 'fireAfterS': 6.0, 'reloadS': 10.0, 'mastM': 10.0},
    'SAM-B': {'radarR0M': 40_000.0, 'engagementRangeM': 60_000.0, 'missiles': 2, 'fireAfterS': 10.0, 'reloadS': 20.0, 'mastM': 15.0},
    'SAM-C': {'radarR0M': 18_000.0, 'engagementRangeM': 30_000.0, 'missiles': 4, 'fireAfterS': 8.0, 'reloadS': 10.0, 'mastM': 15.0},
    'SAM-P': {'radarR0M': None, 'engagementRangeM': 5_200.0, 'missiles': 2, 'fireAfterS': 3.0, 'reloadS': 12.0, 'mastM': 2.0,
              'ceilingAglM': 3_500.0},
}
RED_FIGHTER_FIRE_AFTER_S = 4.0
RED_FIGHTER_RELOAD_S = 8.0
RED_FIGHTER_LAUNCH_M = 25_000.0

DEFAULT_PARAMETERS = {
    'radar': {'beamwidthDeg': ew.RADAR_BEAMWIDTH_DEG, 'sidelobeDb': ew.RADAR_SIDELOBE_DB},
    'rcs': {},
    'datalink': {'snrRefDb': 25.0, 'refRangeM': 50_000.0, 'lostBelowDb': 0.0, 'goodAboveDb': 15.0,
                 'delegationS': 90.0, 'afterDelegation': 'hold', 'nominalLeadRangeM': 30_000.0},
    'gnss': {'signalDbm': ew.GNSS_SIGNAL_DBM, 'lostAboveDb': ew.GNSS_LOST_ABOVE_DB, 'rxGainDb': ew.GNSS_RX_GAIN_DB,
             'antiJamDb': {'swarm_drone': 0.0, 'lowus': 15.0, 'ew_uav': 10.0, 'kf21': 25.0, 'bandit_fighter': 0.0},
             'insDriftMps2': {}},
    'df': {'sigmaDeg': 2.0, 'windowS': 60.0, 'minSpanS': 10.0, 'locatedBelowM': 300.0},
    'auction': {'exposureWeight': 3.0, 'alternateWeaponS': 90.0, 'mannedRiskS': 240.0},
    'approvalDelayS': 6.0,
    'masking': {'cellM': 400.0, 'exposureWeight': 25.0, 'marginM': 8_000.0},
    'eoDwellS': 3.0,
    'bdaDwellS': 5.0,
    'pk': {},
    'weapons': {},
    'performance': {},
    'sensors': {},
    'featured': {'df': None, 'radar': None, 'plan': None, 'auction': None},
}
ORDER_TEXT = {
    'route': '이동', 'orbit': '선회 대기', 'hold': '선회 대기', 'formation': '편대 유지', 'ingress': '지형 차폐 침투',
    'tasks': '임무 수행', 'track': '표적 추적', 'rtb': '기지 복귀', 'cap': '초계 비행',
}
REASON_TEXT = {'plan': '임무 할당', 'loss': '재할당', 'popup': '재할당', 'free': '재할당', 'failed': '재할당'}


# ------------------------------------------------------------------------------- helpers


def _merge(base: dict, extra: dict | None) -> dict:
    out = copy.deepcopy(base)
    for key, value in (extra or {}).items():
        if isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key] = _merge(out[key], value)
        else:
            out[key] = copy.deepcopy(value)
    return out


def _as_list(value) -> list:
    if value is None:
        return []
    return list(value) if isinstance(value, (list, tuple)) else [value]


def _lla(point) -> tuple[float, float, float | None]:
    """[lat, lon(, alt)] or {latitude, longitude(, altitude)} -> (lat, lon, alt or None)."""
    if isinstance(point, dict):
        alt = point.get('altitude')
        return float(point['latitude']), float(point['longitude']), None if alt is None else float(alt)
    alt = point[2] if len(point) > 2 else None
    return float(point[0]), float(point[1]), None if alt is None else float(alt)


def _height_function(geo: GeoConverter, ground: Ground | None) -> Callable[[float, float], float]:
    """height_xy(x, y): the ground under local (x, y) in metres above sea level, 0 without data."""
    if ground is None:
        return lambda x, y: 0.0
    ref_lat, ref_lon = geo.ref_lat, geo.ref_lon
    m_lat, m_lon = geo.m_per_deg_lat, geo.m_per_deg_lon

    def height_xy(x: float, y: float) -> float:
        value = ground(ref_lat + y / m_lat, ref_lon + x / m_lon)
        if value is None:
            return 0.0
        value = float(value)
        return value if -1e5 < value < 1e5 else 0.0

    return height_xy


def _round(value, digits=1):
    return None if value is None else round(float(value), digits)


def ew_name(kind: str) -> str:
    return JAMMER_KINDS.get(kind, kind)


def _names(callsigns: list[str]) -> str:
    return '·'.join(callsigns)


def _plan_stretch(path, start: float, end: float) -> list[tuple[float, float]]:
    """The part of a path between two fractions of its length (reversed when end < start)."""
    lengths = [math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(path, path[1:])]
    total = sum(lengths) or 1.0

    def point_at(fraction):
        goal, walked = max(0.0, min(1.0, fraction)) * total, 0.0
        for (a, b), length in zip(zip(path, path[1:]), lengths):
            if walked + length >= goal and length > 0.0:
                f = (goal - walked) / length
                return (a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f), walked + length
            walked += length
        return tuple(path[-1]), total

    lo, hi = sorted((start, end))
    first, _ = point_at(lo)
    last, _ = point_at(hi)
    inner, walked = [], 0.0
    for point, length in zip(path[1:], lengths):
        walked += length
        if lo * total < walked < hi * total:
            inner.append(tuple(point))
    points = [first] + inner + [last]
    return points if end >= start else points[::-1]


# ------------------------------------------------------------------------------- records


class _Order:
    """What an aircraft is doing now and how it flies it."""

    __slots__ = ('kind', 'text', 'route', 'cx', 'cy', 'radius', 'clockwise', 'alt', 'agl', 'speed', 'leader', 'slot',
                 'then', 'arrived', 'target', 'plan', 'sub', 'follower', 'waiting', 'end', 'wait_at')

    def __init__(self, kind: str, text: str) -> None:
        self.kind, self.text = kind, text
        self.route = None
        self.cx = self.cy = 0.0
        self.radius = 3000.0
        self.clockwise = True
        self.alt = None
        self.agl = None
        self.speed = None
        self.leader = None
        self.slot = (0.0, 0.0, 0.0)
        self.then = None
        self.arrived = False
        self.target = None
        self.plan = None
        self.sub = None          # a tasks order: the hold or the egress it flies between attacks
        self.follower = False
        self.waiting = False     # a tasks order: it was holding for approval on the last step
        self.end = 'orbit'       # a route: what follows its last point ('orbit' or 'done')
        self.wait_at = None      # a tasks order: where to hold while a task waits (None: where it is)


@dataclass(eq=False)
class _Aircraft:
    id: str
    callsign: str
    role: str
    side: str
    model: str
    manned: bool
    perf: Any
    mover: Mover
    k_rcs: float
    sensors: dict
    home: tuple
    leader: str | None
    drift: float
    anti_jam_db: float
    weapons: dict = field(default_factory=dict)
    state: str = 'flying'
    order: Any = None
    saved_order: Any = None
    pending_order: Any = None
    suspended: bool = False
    tasking: bool = False      # a phase put it on its tasks: tasks approved later start at once
    tasks: list = field(default_factory=list)
    ground_z: float = 0.0
    ground_step: int = -10_000
    tf_z: float | None = None
    tf_step: int = -10_000
    tf_agl: float | None = None
    link_quality: float | None = None
    link_state: str | None = None
    link_sinr_db: float | None = None
    link_lost_since: float | None = None
    link_warned: bool = False
    gnss_jammed: bool = False
    gnss_since: float = 0.0
    gnss_dir: tuple = (1.0, 0.0)
    tracks: dict = field(default_factory=dict)
    next_fire_t: float = 0.0
    tracked: bool = False
    tracked_by: str | None = None
    lost_t: float | None = None
    radar_jams: list = field(default_factory=list)
    radar_coverage: list | None = None
    radar_jammed_m: float | None = None
    start: tuple = (0.0, 0.0, 0.0)


@dataclass(eq=False)
class _Threat:
    id: str
    type: str
    name: str
    label: str
    x: float
    y: float
    z: float
    r0: float | None
    mast: float
    engagement: float
    missiles: int
    fire_after: float
    reload: float
    ceiling_agl: float | None
    table: Any
    fix: Any
    hidden: bool = False
    known: bool = False
    located: bool = False
    radar_alive: bool = True
    launcher_alive: bool = True
    emitting: bool = True
    estimate: tuple | None = None
    jams: list = field(default_factory=list)
    coverage: list = field(default_factory=list)
    jammed_m: float | None = None
    jammed: bool = False
    tracks: dict = field(default_factory=dict)
    next_fire_t: float = 0.0
    bda: str | None = None
    popup_task: str | None = None
    announced: set = field(default_factory=set)
    source: str | None = None      # where the estimate came from: df | eo | brief | launch
    eo_dwell: float = 0.0
    visual: str | None = None      # the display model the map draws it with (contract THREAT_VISUALS)

    @property
    def state(self) -> str:
        if not self.launcher_alive:
            return 'destroyed'
        if self.r0 is not None and not self.radar_alive:
            return 'suppressed'
        if self.jammed:
            return 'jammed'
        if self.located:
            return 'located'
        return 'unknown'


@dataclass(eq=False)
class _Target:
    id: str
    type: str
    name: str
    label: str
    x: float
    y: float
    z: float
    table: Any
    path: list | None = None
    speed: float = 0.0
    stops: dict = field(default_factory=dict)
    depart_t: float = 0.0
    segment: int = 0
    hold_until: float = 0.0
    heading: float = 0.0
    alive: bool = True
    known: bool = False
    found: bool = False
    dwell: float = 0.0
    estimate: tuple | None = None
    seen_t: float | None = None
    tracker: str | None = None
    bda: str | None = None
    fires_every: float | None = None
    next_fire_t: float = 0.0
    reveal_error: float = 150.0
    stop_events: dict = field(default_factory=dict)
    concealed_until: float = 0.0   # under cover (no EO/IR sighting) until then
    visual: str | None = None      # the display model the map draws it with (contract TARGET_VISUALS)


@dataclass(eq=False)
class _Jammer:
    id: str
    side: str
    kind: str
    carrier: str | None
    x: float
    y: float
    z: float
    on: bool
    target: str | None = None
    beamwidth: float | None = None
    pointing: float | None = None
    jnr_ref: float = 0.0
    jnr_ref_db: float = 0.0
    ref_range: float = 25_000.0
    eirp_dbm: float = 40.0
    radius: float | None = None
    site: str | None = None     # the threat site it stands at: it goes when that site is destroyed
    visual: str | None = None   # a ground jammer's display model (contract JAMMER_VISUALS)


@dataclass(eq=False)
class _Task:
    id: str
    name: str
    kind: str
    steps: list
    hidden: bool = False
    state: str = 'open'
    assignee: str | None = None
    approver: str | None = None
    pool: list | None = None
    execute_now: bool = False
    delay: float = 0.0
    approved_t: float | None = None
    auction: str | None = None
    step_state: list = field(default_factory=list)
    attempts: list = field(default_factory=list)
    shots: list = field(default_factory=list)
    dwell: float = 0.0
    reopened: int = 0
    value: float = 0.0
    after: list = field(default_factory=list)   # tasks that must be finished before this one starts
    via_done: set = field(default_factory=set)  # steps whose approach point has been flown through


@dataclass(eq=False)
class _Approval:
    id: str
    task: str
    aircraft: str
    approver: str
    requested: float
    due: float
    auction: str | None
    state: str = 'waiting'
    approved_t: float | None = None


@dataclass(eq=False)
class _Plan:
    id: str
    start: tuple
    goal: tuple
    path: list
    grid: Any
    sites: list
    agl: float
    speed: float
    k: float
    weight: float
    straight_s: float
    masked_s: float
    replan: bool


# ------------------------------------------------------------------------------- the run


class AirTeamingRun:
    """A fighter–UAV teaming scenario carried out step by step (STEP_S of simulated time a step)."""

    STEP_S = STEP_S

    def __init__(self, ground: Ground | None = None, *, seed: int = 0) -> None:
        self.ground = ground
        self.seed = int(seed)
        self._doc: dict | None = None
        self._prep: dict | None = None
        self._clear()

    # ----------------------------------------------------------------- lifecycle

    def load(self, scenario: dict) -> None:
        """Load a scenario (the JSON of data/simulation/examples/mumt_air as a dict).

        The ingress plans and the horizon tables are computed here, once; reset() reuses them."""
        doc = parse(scenario)
        prep = self._prepare(doc)
        previous = (self._doc, self._prep)
        self._doc, self._prep = doc, prep
        try:
            self._build()
        except Exception:
            # A scenario that cannot be built leaves the one before it as it was loaded.
            self._doc, self._prep = previous
            if self._doc is not None:
                self._build()
            else:
                self._clear()
            raise

    def reset(self) -> None:
        """Back to the state right after load (same seed, same run)."""
        if self._doc is None:
            self._clear()
            return
        self._build()

    @property
    def sim_time_s(self) -> float:
        return float(self.sim_time)

    @property
    def finished(self) -> bool:
        return bool(self._finished)

    def step(self) -> None:
        """Advance exactly one STEP_S."""
        if self._doc is None or self._finished:
            return
        self.step_count += 1
        self.sim_time = self.step_count * STEP_S
        dt = STEP_S
        for a in self._fleet:
            if a.state == 'flying' or a.state == 'rtb':
                self._fly(a, dt)
            elif a.state == 'lost':
                self._fall(a, dt)
        for target in self._movers:
            self._move_target(target, dt)
        if self.shots:
            self._fly_shots(dt)
        if self.step_count % SLOW_STEPS == 0:
            self._slow_tick()
            self._phase_tick()
            if not self._finished and self.sim_time >= self._max_s - 1e-6:
                self._finish(timeout=True)

    # ----------------------------------------------------------------- state

    def _clear(self) -> None:
        self.sim_time = 0.0
        self.step_count = 0
        self._finished = False
        self.params: dict = copy.deepcopy(DEFAULT_PARAMETERS)
        self.geo: GeoConverter | None = None
        self.height_xy = lambda x, y: 0.0
        self.aircraft: dict[str, _Aircraft] = {}
        self._fleet: list[_Aircraft] = []
        self.threats: dict[str, _Threat] = {}
        self.targets: dict[str, _Target] = {}
        self._movers: list[_Target] = []
        self.jammers: dict[str, _Jammer] = {}
        self.tasks: dict[str, _Task] = {}
        self.approvals: list[_Approval] = []
        self.auctions: list = []
        self.shots: list[Shot] = []
        self.bearings: list = []
        self.events: deque = deque(maxlen=EVENTS_SHOWN)
        self.event_log: list[dict] = []
        self.machine: PhaseMachine | None = None
        self._serial = 0
        self._approval_serial = 0
        self._auction_serial = 0
        self._link_loss_s = 0.0
        self._longest_outage_s = 0.0
        self._exposure_flown = 0.0
        self._replans = 0
        self._reauction_key = None
        self._announced_air: set = set()
        self._announced_unassigned: set = set()
        self._pair_shots: dict = {}
        self._plans: dict = {}
        self._max_s = DEFAULT_MAX_S
        self._has_red_air = False
        self._finish_reason = None
        self._rng_df = random.Random(f'{self.seed}:df')
        self._rng_ins = random.Random(f'{self.seed}:ins')
        self._rng_eo = random.Random(f'{self.seed}:eo')

    def _prepare(self, doc: dict) -> dict:
        """The load-time work: frame, ground function, positions, horizon tables, ingress plans."""
        params = _merge(DEFAULT_PARAMETERS, doc.get('parameters'))
        origin = doc.get('origin')
        if origin:
            lat0, lon0 = float(origin['latitude']), float(origin['longitude'])
        else:
            points = [_lla(entry['start'])[:2] for entry in doc['aircraft']]
            points += [(float(e['latitude']), float(e['longitude'])) for e in doc['threats'] + doc['targets'] if 'latitude' in e]
            lat0 = sum(p[0] for p in points) / len(points)
            lon0 = sum(p[1] for p in points) / len(points)
        geo = GeoConverter(lon0, lat0)
        height_xy = _height_function(geo, self.ground)

        def xy(lat, lon):
            return geo.lonlat_to_xy(lon, lat)

        blue_models = {entry['model'] for entry in doc['aircraft'] if entry.get('side', 'red' if entry['role'] == 'bandit' else 'blue') == 'blue'}
        sensor_table = {model: _merge(SENSORS[model], params['sensors'].get(model)) for model in SENSORS}
        df_reach = max([sensor_table[m]['dfRangeM'] for m in blue_models] + [0.0])
        eo_reach = max([sensor_table[m]['eoRangeM'] for m in blue_models] + [0.0])
        positions: dict[str, tuple] = {}
        ground_at: dict[str, float] = {}
        tables: dict[str, HorizonTable] = {}

        def threat_table(entry, x, y, z):
            defaults = _merge(THREAT_DEFAULTS[entry['type']], {k: v for k, v in entry.items() if k in THREAT_DEFAULTS['SAM-A']})
            mast = float(defaults['mastM'])
            r0 = defaults.get('radarR0M')
            reach = max(float(defaults['engagementRangeM']), eo_reach, float(r0 or 0.0), df_reach if r0 else 0.0)
            return HorizonTable(height_xy, x, y, z + mast, min(MAX_TABLE_RANGE_M, reach))

        for entry in doc['threats']:
            if 'placement' in entry:
                continue
            x, y = xy(entry['latitude'], entry['longitude'])
            z = height_xy(x, y)
            positions[entry['id']], ground_at[entry['id']] = (x, y), z
            tables[entry['id']] = threat_table(entry, x, y, z)
        plans: dict[str, _Plan] = {}
        masking = params['masking']
        for entry in doc['plans']:
            start = xy(*_lla(entry['from'])[:2])
            goal = xy(*_lla(entry['to'])[:2])
            model = entry.get('model', 'lowus')
            k = float(params['rcs'].get(model, RCS_RATIO[model])) ** 0.25
            agl = float(entry.get('aglM', 150.0))
            speed = float(entry.get('speedMps', performance_for(model, params['performance'].get(model)).cruise_mps))
            sites = []
            for name in entry.get('against', []):
                threat = next(t for t in doc['threats'] if t['id'] == name)
                defaults = _merge(THREAT_DEFAULTS[threat['type']], {k2: v for k2, v in threat.items() if k2 in THREAT_DEFAULTS['SAM-A']})
                if defaults.get('radarR0M') and name in tables:
                    sites.append((tables[name], float(defaults['radarR0M']) * k))
            margin = float(entry.get('marginM', masking['marginM']))
            bounds = (min(start[0], goal[0]) - margin, min(start[1], goal[1]) - margin,
                      max(start[0], goal[0]) + margin, max(start[1], goal[1]) + margin)
            cell = float(entry.get('cellM', masking['cellM']))
            weight = float(entry.get('exposureWeight', masking['exposureWeight']))
            grid = MaskingGrid(height_xy, bounds, cell, agl)
            for table, reach in sites:
                grid.mark(table, reach)
            path = grid.plan(start, goal, weight)
            straight_s = exposure_seconds([start, goal], speed, agl, height_xy, sites)
            masked_s = exposure_seconds(path, speed, agl, height_xy, sites)
            plans[entry['id']] = _Plan(
                id=entry['id'], start=start, goal=goal, path=path, grid=grid, sites=sites, agl=agl, speed=speed, k=k,
                weight=weight, straight_s=straight_s, masked_s=masked_s, replan=bool(entry.get('replanOnPopup', True)),
            )
        for entry in doc['threats'] + doc['jammers']:
            placement = entry.get('placement')
            if not placement:
                continue
            x, y = self._place(plans[placement['alongPlan']].path, placement)
            z = height_xy(x, y)
            positions[entry['id']], ground_at[entry['id']] = (x, y), z
            if entry in doc['threats']:
                tables[entry['id']] = threat_table(entry, x, y, z)
        for entry in doc['jammers']:
            if entry.get('site') is not None:
                positions[entry['id']], ground_at[entry['id']] = positions[entry['site']], ground_at[entry['site']]
            elif entry.get('carrier') is None and 'placement' not in entry:
                x, y = xy(entry['latitude'], entry['longitude'])
                positions[entry['id']], ground_at[entry['id']] = (x, y), height_xy(x, y)
        for entry in doc['targets']:
            if 'latitude' in entry:
                x, y = xy(entry['latitude'], entry['longitude'])
            else:
                x, y = xy(*_lla(entry['path'][0])[:2])
            z = height_xy(x, y)
            positions[entry['id']], ground_at[entry['id']] = (x, y), z
            if not entry.get('path') and eo_reach > 0.0:
                tables[entry['id']] = HorizonTable(height_xy, x, y, z + 3.0, min(MAX_TABLE_RANGE_M, eo_reach), rays=120)
        paths = {}
        for entry in doc['targets']:
            if entry.get('path'):
                paths[entry['id']] = [xy(*_lla(p)[:2]) for p in entry['path']]
        return {'params': params, 'geo': geo, 'height_xy': height_xy, 'positions': positions, 'ground': ground_at,
                'tables': tables, 'plans': plans, 'paths': paths, 'sensors': sensor_table}

    @staticmethod
    def _place(path, placement) -> tuple[float, float]:
        """A point a fraction along a plan's path, offset to the right of the way (negative: left)."""
        fraction = float(placement.get('fraction', 0.5))
        offset = float(placement.get('offsetM', 0.0))
        total = path_length(path)
        goal = fraction * total
        walked = 0.0
        for (ax, ay), (bx, by) in zip(path, path[1:]):
            length = math.hypot(bx - ax, by - ay)
            if length <= 0.0:
                continue
            if walked + length >= goal:
                f = (goal - walked) / length
                ux, uy = (bx - ax) / length, (by - ay) / length
                px, py = ax + (bx - ax) * f, ay + (by - ay) * f
                return px + offset * uy, py - offset * ux
            walked += length
        return path[-1]

    def _build(self) -> None:
        doc, prep = self._doc, self._prep
        self._clear()
        self.params = prep['params']
        self.geo, self.height_xy = prep['geo'], prep['height_xy']
        self._plans = prep['plans']
        self._max_s = float(doc.get('maxS', DEFAULT_MAX_S))
        for spec in doc['aircraft']:
            self._add_aircraft(spec)
        self._fleet = list(self.aircraft.values())
        self._has_red_air = any(a.side == 'red' for a in self._fleet)
        for spec in doc['threats']:
            self._add_threat(spec)
        for spec in doc['targets']:
            self._add_target(spec)
        for spec in doc['jammers']:
            self._add_jammer(spec)
        for spec in doc['tasks']:
            steps = [dict(step) for step in spec['steps']]
            self.tasks[spec['id']] = _Task(
                id=spec['id'], name=spec.get('name', spec['id']), kind=spec.get('kind', 'strike'), steps=steps,
                hidden=bool(spec.get('hidden', False)), step_state=['pending'] * len(steps), attempts=[0] * len(steps),
                value=float(spec.get('value', 0.0)), after=_as_list(spec.get('after')),
            )
        for spec in doc['threats']:
            if spec.get('popupTask'):
                self.threats[spec['id']].popup_task = spec['popupTask']
        self.machine = PhaseMachine(phases_of(doc))
        self._enter_phase(self.machine.begin(0.0))
        self._slow_tick()

    def _add_aircraft(self, spec: dict) -> None:
        p = self.params
        model = spec['model']
        perf = performance_for(model, _merge(p['performance'].get(model) or {}, spec.get('performance')))
        lat, lon, alt = _lla(spec['start'])
        x, y = self.geo.lonlat_to_xy(lon, lat)
        ground = self.height_xy(x, y)
        start_spec = spec['start'] if isinstance(spec['start'], dict) else {}
        heading = math.radians(float(start_spec.get('heading', spec.get('heading', 0.0))))
        z = alt if alt is not None else ground + 1000.0
        speed = float(spec.get('speed', perf.cruise_mps))
        mover = Mover(x, y, max(z, ground + perf.min_agl_m), heading, speed)
        side = spec.get('side', 'blue')
        manned = AIRCRAFT_MODELS[model]['manned']
        home_spec = spec.get('home') or self._doc.get('home')
        if side == 'blue' and home_spec:
            hlat, hlon, halt = _lla(home_spec)
            hx, hy = self.geo.lonlat_to_xy(hlon, hlat)
            home = (hx, hy, halt if halt is not None else mover.z)
        else:
            home = (x, y, mover.z)
        sensors = _merge(self._prep['sensors'][model], spec.get('sensors'))
        drift = float(p['gnss']['insDriftMps2'].get(model, ew.INS_DRIFT_MPS2.get(model, 0.003)))
        a = _Aircraft(
            id=spec['id'], callsign=spec.get('callsign', spec['id']), role=spec['role'], side=side, model=model,
            manned=manned, perf=perf, mover=mover,
            k_rcs=float(p['rcs'].get(model, RCS_RATIO[model])) ** 0.25, sensors=sensors, home=home,
            leader=spec.get('leader') if side == 'blue' and not manned else None,
            drift=drift, anti_jam_db=float(p['gnss']['antiJamDb'].get(model, 0.0)),
            weapons={code: int(count) for code, count in (spec.get('weapons') or {}).items()},
            start=(x, y, mover.z),
        )
        a.ground_z, a.ground_step = ground, 0
        a.order = self._hold_order(a)
        self.aircraft[a.id] = a

    def _add_threat(self, spec: dict) -> None:
        prep = self._prep
        kind = spec['type']
        d = _merge(THREAT_DEFAULTS[kind], {k: v for k, v in spec.items() if k in THREAT_DEFAULTS['SAM-A'] or k == 'ceilingAglM'})
        x, y = prep['positions'][spec['id']]
        z = prep['ground'][spec['id']]
        r0 = d.get('radarR0M')
        df = self.params['df']
        th = _Threat(
            id=spec['id'], type=kind, name=spec.get('name') or THREAT_TYPES[kind]['name'], label=spec.get('label') or kind,
            x=x, y=y, z=z, r0=None if r0 is None else float(r0), mast=float(d['mastM']),
            engagement=float(d['engagementRangeM']), missiles=int(d['missiles']), fire_after=float(d['fireAfterS']),
            reload=float(d['reloadS']), ceiling_agl=d.get('ceilingAglM'), table=prep['tables'].get(spec['id']),
            fix=BearingFix(df['windowS'], df['sigmaDeg']) if r0 else None,
        )
        th.radar_alive = r0 is not None
        th.emitting = th.radar_alive and bool(spec.get('emitting', True))
        th.hidden = bool(spec.get('hidden', False))
        th.visual = spec.get('visual') or THREAT_VISUALS.get(kind)
        th.known = bool(spec.get('known', False))
        if th.known:
            th.located = True
            th.estimate = self._briefed(x, y, z, float(spec.get('knownErrorM', 50.0)))
            th.source = 'brief'
        self.threats[th.id] = th

    def _briefed(self, x: float, y: float, z: float, error: float) -> tuple:
        """A pre-briefed position: off by a draw of its stated error (2·DRMS)."""
        sigma = error / (2.0 * math.sqrt(2.0))
        return x + self._rng_eo.gauss(0.0, sigma), y + self._rng_eo.gauss(0.0, sigma), error, z

    def _add_target(self, spec: dict) -> None:
        prep = self._prep
        x, y = prep['positions'][spec['id']]
        z = prep['ground'][spec['id']]
        kind = spec['type']
        target = _Target(
            id=spec['id'], type=kind, name=spec.get('name') or TARGET_TYPES[kind], label=spec.get('label') or TARGET_TYPES[kind],
            x=x, y=y, z=z, table=prep['tables'].get(spec['id']),
        )
        path = prep['paths'].get(spec['id'])
        if path:
            target.path = path
            target.speed = float(spec.get('speedMps', 8.0))
            target.stops = {int(k): float(v) for k, v in (spec.get('stops') or {}).items()}
            target.stop_events = {int(k): str(v) for k, v in (spec.get('stopEvents') or {}).items()}
            target.depart_t = float(spec.get('departS', 0.0))
            target.x, target.y = path[0]
            if len(path) > 1:
                target.heading = bearing(path[0][0], path[0][1], path[1][0], path[1][1])
            self._movers.append(target)
        target.concealed_until = float(spec.get('concealedUntilS', target.depart_t if path else 0.0))
        target.visual = spec.get('visual') or TARGET_VISUALS.get(kind)
        target.known = bool(spec.get('known', False))
        if target.known:
            target.estimate = self._briefed(target.x, target.y, target.z, float(spec.get('knownErrorM', 20.0)))
        if spec.get('firesEveryS'):
            target.fires_every = float(spec['firesEveryS'])
            target.next_fire_t = float(spec.get('firstFireS', spec['firesEveryS']))
            target.reveal_error = float(spec.get('revealErrorM', 150.0))
        self.targets[target.id] = target

    def _add_jammer(self, spec: dict) -> None:
        prep = self._prep
        kind, side = spec['kind'], spec.get('side', 'red')
        carrier = spec.get('carrier')
        if carrier:
            m = self.aircraft[carrier].mover
            x, y, z = m.x, m.y, m.z
        else:
            x, y = prep['positions'][spec['id']]
            z = prep['ground'][spec['id']]
        j = _Jammer(id=spec['id'], side=side, kind=kind, carrier=carrier, x=x, y=y, z=z, on=bool(spec.get('on', side == 'red')),
                    target=spec.get('targetID'), beamwidth=spec.get('beamwidthDeg'), site=spec.get('site'))
        if not carrier:
            j.visual = spec.get('visual') or JAMMER_VISUALS.get(kind)
        dl, gn = self.params['datalink'], self.params['gnss']
        if kind == 'radar':
            j.jnr_ref_db = float(spec.get('jnrRefDb', ew.DECK_JNR_REF_DB))
            j.jnr_ref = ew.db_to_lin(j.jnr_ref_db)
            j.ref_range = float(spec.get('refRangeM', ew.DECK_JAMMER_RANGE_M))
        elif kind == 'datalink':
            j.jnr_ref_db = float(spec.get('jnrRefDb', 20.0))
            j.ref_range = float(spec.get('refRangeM', 10_000.0))
            j.radius = ew.link_jammer_radius_m(dl['nominalLeadRangeM'], dl['snrRefDb'], dl['refRangeM'], j.jnr_ref_db,
                                               j.ref_range, dl['lostBelowDb'])
        else:
            j.eirp_dbm = float(spec.get('eirpDbm', 40.0))
            j.radius = ew.gnss_denial_radius_m(j.eirp_dbm, gn['rxGainDb'], 0.0, gn['signalDbm'], gn['lostAboveDb'])
        self.jammers[j.id] = j

    # ----------------------------------------------------------------- phases

    def _enter_phase(self, phase) -> None:
        if phase is None:
            self._finish()
            return
        self._event('phase', phase.name)
        for spec in phase.orders:
            self._apply_order(spec)
        for spec in phase.actions:
            self._apply_action(spec)

    def _phase_tick(self) -> None:
        machine = self.machine
        guard = 0
        while machine.active is not None and machine.due(self.sim_time, self._check) and guard < 3:
            guard += 1
            self._enter_phase(machine.advance(self.sim_time))
            if self._finished:
                return

    def _finish(self, timeout: bool = False) -> None:
        if self._finished:
            return
        machine = self.machine
        if machine is not None and machine.active is not None:
            machine.advance(self.sim_time)
            while machine.active is not None:
                machine.advance(self.sim_time)
        self._finished = True
        self._finish_reason = 'time' if timeout else 'phases'
        blue = [a for a in self._fleet if a.side == 'blue']
        lost = sum(1 for a in blue if a.state == 'lost')
        if timeout:
            self._event('info', '모의 시간 종료')
        else:
            self._event('rtb', f'임무 종료 — 아군 {len(blue) - lost}대 귀환' + (f', {lost}대 손실' if lost else ''))

    def _check(self, condition) -> bool:
        if isinstance(condition, list):
            return all(self._check(item) for item in condition)
        for key, value in condition.items():
            if key in ('errorM', 'state'):
                continue
            if not self._check_one(key, value, condition):
                return False
        return True

    def _check_one(self, key: str, value, condition: dict) -> bool:
        if key == 'after':
            return self.machine.elapsed(self.sim_time) >= float(value)
        if key == 'arrived':
            return all(self._arrived(name) for name in _as_list(value))
        if key == 'formed':
            return all(self._formed(name) for name in _as_list(value))
        if key == 'located':
            limit = condition.get('errorM')
            for name in _as_list(value):
                th = self.threats[name]
                if th.state in ('suppressed', 'destroyed'):
                    continue
                if not th.located or th.estimate is None or (limit is not None and th.estimate[2] > float(limit)):
                    return False
            return True
        if key == 'dfErrorM':
            for name, limit in value.items():
                th = self.threats[name]
                if th.state in ('suppressed', 'destroyed'):
                    continue
                if th.fix is None or th.fix.error_m is None or th.fix.error_m > float(limit):
                    return False
            return True
        if key == 'jamming':
            return all(self.threats[name].jammed or self.threats[name].state in ('suppressed', 'destroyed') for name in _as_list(value))
        if key == 'approved':
            return all(self.tasks[name].state in ('approved', 'active', 'done', 'failed') for name in _as_list(value))
        if key == 'tasksDone':
            return all(self.tasks[name].state in ('done', 'failed') for name in _as_list(value))
        if key == 'threats':
            states = set(_as_list(condition.get('state')))
            return all(self.threats[name].state in states for name in _as_list(value))
        if key == 'targets':
            states = set(_as_list(condition.get('state')))
            return all(self._target_state(self.targets[name]) in states for name in _as_list(value))
        if key == 'bda':
            return all(self._objective_bda(name) is not None for name in _as_list(value))
        if key == 'found':
            return all(self.targets[name].found or self.targets[name].known or not self.targets[name].alive for name in _as_list(value))
        if key == 'detected':
            return all(self.aircraft[name].tracked or self.aircraft[name].state in ('lost', 'done') for name in _as_list(value))
        if key == 'anyDetected':
            return any(self.aircraft[name].tracked for name in _as_list(value))
        if key == 'down':
            return all(self.aircraft[name].state in ('lost', 'done') for name in _as_list(value))
        if key == 'home':
            return all(a.state in ('lost', 'done') for a in self._fleet if a.side == 'blue')
        if key == 'any':
            return any(self._check(item) for item in value)
        if key == 'all':
            return all(self._check(item) for item in value)
        return False

    def _arrived(self, name: str) -> bool:
        a = self.aircraft[name]
        if a.state in ('lost', 'done'):
            return True
        order = a.order
        if order.kind in ('ingress', 'formation') and order.follower:
            leader = self.aircraft.get(order.leader)
            return leader is None or leader.state in ('lost', 'done') or bool(leader.order.arrived)
        return bool(order.arrived)

    def _formed(self, name: str) -> bool:
        a = self.aircraft[name]
        if a.state in ('lost', 'done'):
            return True
        return a.order.kind in ('formation', 'ingress') and bool(a.order.arrived)

    def _apply_order(self, spec: dict) -> None:
        group = [name for name in _as_list(spec['who']) if self.aircraft[name].state == 'flying']
        for index, name in enumerate(group):
            a = self.aircraft[name]
            self._deliver(a, self._make_order(a, spec, index, group))

    def _deliver(self, a: _Aircraft, order: _Order) -> None:
        """Give an aircraft a new order. A UAV without its datalink gets it when the link is back;
        an aircraft in the middle of its tasks finishes them first and then takes the order."""
        if a.side == 'blue' and not a.manned and a.link_state == 'lost':
            a.pending_order = order
            return
        a.tasking = order.kind == 'tasks'
        current = a.saved_order if a.suspended else a.order
        if current is not None and current.kind == 'tasks' and order.kind not in ('tasks', 'rtb') and self._unfinished(a):
            current.then = order
            current.sub = None
            return
        if a.suspended:
            a.saved_order = order
        else:
            a.order = order

    def _apply_action(self, spec: dict) -> None:
        act = spec['act']
        if act == 'jammer':
            j = self.jammers[spec['id']]
            j.on = bool(spec.get('on', True))
            if j.side == 'blue':
                carrier = self.aircraft.get(j.carrier)
                who = carrier.callsign if carrier else j.id
                target = self.threats.get(j.target)
                self._event('jam', f'{who} 재밍 {"시작" if j.on else "중지"}' + (f' — {target.label} 레이더' if target and j.on else ''))
        elif act == 'emit':
            th = self.threats[spec['threat']]
            th.emitting = bool(spec.get('on', True)) and th.radar_alive
            if spec.get('text'):
                self._event('threat', spec['text'])
        elif act == 'auction':
            self._auction(spec.get('id') or f'a{self._auction_serial + 1}', 'plan', _as_list(spec['tasks']),
                          _as_list(spec['bidders']), spec.get('approver', COMMAND),
                          float(spec.get('approvalDelayS', self.params['approvalDelayS'])), spec.get('execute') == 'now')
        elif act == 'assign':
            task = self.tasks[spec['task']]
            approver = spec.get('approver', COMMAND)
            delay = float(spec.get('approvalDelayS', self.params['approvalDelayS']))
            task.pool = _as_list(spec.get('pool')) or [spec['to']]
            task.approver, task.execute_now, task.delay = approver, spec.get('execute') == 'now', delay
            task.hidden = False
            if task.state == 'open' and self._can_bid(spec['to']):
                self._award(task, spec['to'], approver, delay, None)
                if delay >= 10.0:
                    self._event('approve', f'{task.name} 승인 요청 — {self._approver_label(approver)}')
        elif act == 'event':
            self._event(spec.get('kind', 'info'), spec['text'])

    # ----------------------------------------------------------------- orders

    def _hold_order(self, a: _Aircraft, text: str | None = None) -> _Order:
        o = _Order('hold', text or ORDER_TEXT['hold'])
        m = a.mover
        o.cx, o.cy = m.x, m.y
        o.radius = max(1500.0, 1.3 * a.perf.turn_radius_m(a.perf.cruise_mps))
        o.alt = m.z
        o.arrived = True
        return o

    def _point(self, point) -> tuple[float, float, float | None]:
        lat, lon, alt = _lla(point)
        x, y = self.geo.lonlat_to_xy(lon, lat)
        return x, y, alt

    def _make_order(self, a: _Aircraft, spec, index: int = 0, group: list | None = None) -> _Order:
        if isinstance(spec, _Order):
            return spec
        kind = spec['do']
        o = _Order(kind, spec.get('task') or ORDER_TEXT[kind])
        m, perf = a.mover, a.perf
        o.speed = float(spec['speed']) if spec.get('speed') is not None else None
        o.agl = float(spec['aglM']) if spec.get('aglM') is not None else None
        o.alt = float(spec['alt']) if spec.get('alt') is not None else None
        o.clockwise = bool(spec.get('clockwise', True))
        min_radius = 1.3 * perf.turn_radius_m(o.speed or perf.cruise_mps)
        o.radius = max(float(spec.get('radiusM', 0.0)), min_radius, 600.0)
        if kind == 'route':
            points = spec.get('pointsBy', {}).get(a.id) if spec.get('pointsBy') else spec['points']
            route = [self._point(p) for p in points]
            o.route = Route(route, loop=bool(spec.get('loop', False)))
            o.cx, o.cy = route[-1][0], route[-1][1]
            o.end = 'done' if spec.get('then') == 'done' else 'orbit'
            if o.alt is None:
                o.alt = route[0][2] if route[0][2] is not None else m.z
        elif kind in ('orbit', 'hold'):
            center = spec.get('centerBy', {}).get(a.id) if spec.get('centerBy') else spec.get('center')
            if center is not None:
                x, y, alt = self._point(center)
                o.cx, o.cy = x, y
                if o.alt is None and alt is not None:
                    o.alt = alt
            else:
                o.cx, o.cy = m.x, m.y
            if o.alt is None:
                o.alt = m.z
        elif kind == 'formation':
            o.leader = spec['leader']
            slots = spec.get('slots')
            o.slot = tuple(float(v) for v in (slots[a.id] if slots else spec.get('slot', (0.0, 1000.0, 0.0))))
            o.follower = True
        elif kind == 'ingress':
            plan = self._plans[spec['plan']]
            o.plan = plan.id
            if o.agl is None:
                o.agl = plan.agl
            if o.speed is None:
                o.speed = plan.speed
            if 'fromFraction' in spec or 'toFraction' in spec:
                # A stretch of the planned way flown by itself (a scout ahead of the package).
                points = _plan_stretch(plan.path, float(spec.get('fromFraction', 0.0)), float(spec.get('toFraction', 1.0)))
                o.route = Route([(px, py, None) for px, py in points])
                o.cx, o.cy = points[-1]
                o.plan = None
            elif index == 0 or not group:
                o.route = Route([(px, py, None) for px, py in self._ingress_path(plan, (m.x, m.y), a)])
                o.cx, o.cy = plan.goal
            else:
                trail = spec.get('trail', [300.0, 1500.0])
                o.follower = True
                o.leader = group[0]
                o.slot = (float(trail[0]) * (1 if index % 2 else -1), float(trail[1]) * index, 0.0)
        elif kind == 'tasks':
            o.then = spec.get('then') or {'do': 'hold'}
            if spec.get('wait') is not None:
                x, y, _alt = self._point(spec['wait'])
                o.wait_at = (x, y)
        elif kind == 'track':
            o.target = spec['target']
        elif kind == 'rtb':
            hx, hy, hz = a.home
            o.route = Route([(hx, hy, hz)])
            o.alt = hz
        elif kind == 'cap':
            (x1, y1, alt1), (x2, y2, _alt2) = self._point(spec['points'][0]), self._point(spec['points'][1])
            width = float(spec.get('widthM', 2.2 * perf.turn_radius_m(o.speed or perf.cruise_mps)))
            length = math.hypot(x2 - x1, y2 - y1) or 1.0
            ux, uy = (x2 - x1) / length, (y2 - y1) / length
            rx, ry = uy * width, -ux * width
            o.route = Route([(x1, y1, alt1), (x2, y2, alt1), (x2 + rx, y2 + ry, alt1), (x1 + rx, y1 + ry, alt1)], loop=True)
            if o.alt is None:
                o.alt = alt1 if alt1 is not None else m.z
        return o

    # ----------------------------------------------------------------- flight

    def _fly(self, a: _Aircraft, dt: float) -> None:
        a.state = 'rtb' if a.order.kind == 'rtb' else 'flying'  # the order in force says which
        heading, speed, z = self._command(a, a.order)
        if a.state == 'done':
            return
        m = a.mover
        steps = SLOW_STEPS if m.z - a.ground_z > HIGH_ABOVE_GROUND_M else 1
        if self.step_count - a.ground_step >= steps:
            a.ground_z = self.height_xy(m.x, m.y)
            a.ground_step = self.step_count
        m.step(dt, a.perf, heading, speed, z, a.ground_z + a.perf.min_agl_m)

    def _fall(self, a: _Aircraft, dt: float) -> None:
        m = a.mover
        if m.speed <= 0.0:
            return
        m.speed = max(0.0, m.speed - 12.0 * dt)
        m.x += m.speed * math.sin(m.heading) * dt
        m.y += m.speed * math.cos(m.heading) * dt
        m.z -= FALL_MPS * dt
        m.gamma = -0.5
        if self.step_count % SLOW_STEPS == 0:
            a.ground_z = self.height_xy(m.x, m.y)
        if m.z <= a.ground_z:
            m.z, m.speed, m.gamma, m.turn_rate = a.ground_z, 0.0, 0.0, 0.0

    def _tf_z(self, a: _Aircraft, agl: float) -> float:
        """Terrain-following altitude: the highest ground here, 2 s and 4 s ahead, plus agl."""
        if self.step_count - a.tf_step >= TF_STEPS or a.tf_z is None or a.tf_agl != agl:
            m = a.mover
            vx, vy = math.sin(m.heading) * m.speed, math.cos(m.heading) * m.speed
            here = self.height_xy(m.x, m.y)
            ahead = max(here, self.height_xy(m.x + 2.0 * vx, m.y + 2.0 * vy), self.height_xy(m.x + 4.0 * vx, m.y + 4.0 * vy))
            a.ground_z, a.ground_step = here, self.step_count
            a.tf_z, a.tf_step, a.tf_agl = ahead + agl, self.step_count, agl
        return a.tf_z

    def _altitude(self, a: _Aircraft, o: _Order) -> float:
        if o.agl is not None:
            return self._tf_z(a, o.agl)
        return o.alt if o.alt is not None else a.mover.z

    def _command(self, a: _Aircraft, o: _Order) -> tuple[float, float, float]:
        kind = o.kind
        m, perf = a.mover, a.perf
        speed = o.speed or perf.cruise_mps
        if o.route is not None and not o.follower:
            route = o.route
            if not route.done:
                heading, z = route.command(m, perf)
                if z is not None:
                    o.alt = z
                if route.loop and route.index > 0:
                    o.arrived = True
                if not route.done:
                    return heading, speed, self._altitude(a, o)
                o.arrived = True
                last = route.points[-1]
                o.cx, o.cy = last[0], last[1]
                if kind == 'rtb' or o.end == 'done':
                    self._arrive_home(a)
                    return heading, speed, m.z
            return orbit_heading(m, o.cx, o.cy, o.radius, o.clockwise), speed, self._altitude(a, o)
        if kind in ('orbit', 'hold'):
            if not o.arrived and math.hypot(m.x - o.cx, m.y - o.cy) <= o.radius + 1500.0:
                o.arrived = True
            return orbit_heading(m, o.cx, o.cy, o.radius, o.clockwise), speed, self._altitude(a, o)
        if o.follower:
            leader = self.aircraft.get(o.leader)
            if leader is None or leader.state in ('lost', 'done'):
                if kind == 'ingress' and o.plan in self._plans:
                    # The ingress leader is gone: the next aircraft takes the planned way on.
                    plan = self._plans[o.plan]
                    takeover = _Order('ingress', o.text)
                    takeover.plan, takeover.agl, takeover.speed = plan.id, o.agl, o.speed
                    takeover.route = Route([(px, py, None) for px, py in self._ingress_path(plan, (m.x, m.y), a, announce=False)[1:]]
                                           or [(plan.goal[0], plan.goal[1], None)])
                    takeover.cx, takeover.cy = plan.goal
                    a.order = takeover
                elif leader is not None and leader.state == 'done':
                    a.order = self._make_order(a, {'do': 'rtb'})
                else:
                    a.order = self._hold_order(a)
                return self._command(a, a.order)
            heading, speed, z, gap = formation_command(m, perf, leader.mover, o.slot)
            o.arrived = gap < 600.0
            if o.agl is not None:
                z = self._tf_z(a, o.agl)
            return heading, speed, z
        if kind == 'tasks':
            return self._task_command(a, o)
        if kind == 'track':
            target = self.targets[o.target]
            if target.estimate is not None:
                cx, cy = target.estimate[0], target.estimate[1]
            else:
                cx, cy = target.x, target.y
            if not o.arrived and math.hypot(m.x - cx, m.y - cy) <= o.radius + 1500.0:
                o.arrived = True
            return orbit_heading(m, cx, cy, o.radius, o.clockwise), speed, self._altitude(a, o)
        return m.heading, speed, m.z

    def _arrive_home(self, a: _Aircraft) -> None:
        a.state = 'done'
        a.order.arrived = True
        a.mover.speed = 0.0
        a.mover.turn_rate = 0.0
        a.mover.gamma = 0.0
        blue_left = [b for b in self._fleet if b.side == 'blue' and b.state not in ('lost', 'done')]
        if a.side == 'blue' and not blue_left:
            self._event('rtb', '전 편대 기지 복귀 완료')
        elif a.side == 'red' and a.model == 'swarm_drone':
            self._event('threat', f'{a.callsign} 목표 상공 도달')

    # ----------------------------------------------------------------- tasks

    def _objective(self, step: dict):
        for key in ('threat', 'target', 'bda'):
            name = step.get(key)
            if name is None:
                continue
            if name in self.threats:
                return 'threat', self.threats[name]
            if name in self.targets:
                return 'target', self.targets[name]
            if name in self.aircraft:
                return 'aircraft', self.aircraft[name]
        return None, None

    def _objective_label(self, kind: str, obj, step: dict | None = None) -> str:
        if kind == 'threat':
            aim = (step or {}).get('aim')
            return f'{obj.label} {"레이더" if aim == "radar" else "발사대" if aim == "launcher" else "기지" if obj.r0 else ""}'.strip()
        if kind == 'target':
            return obj.label
        if kind == 'aircraft':
            return obj.callsign
        return ''

    def _objective_bda(self, name: str):
        if name in self.threats:
            return self.threats[name].bda
        if name in self.targets:
            return self.targets[name].bda
        return None

    def _step_moot(self, task: _Task, index: int) -> bool:
        step = task.steps[index]
        if 'air' in step:
            return all(self.aircraft[name].state in ('lost', 'done') for name in _as_list(step['air']))
        if 'bda' in step:
            return False
        kind, obj = self._objective(step)
        if kind == 'threat':
            if step.get('aim') == 'radar':
                return not obj.radar_alive or not obj.launcher_alive
            return not obj.launcher_alive
        if kind == 'target':
            return not obj.alive
        return False

    def _task_moot(self, task: _Task) -> bool:
        return all(self._step_moot(task, index) for index in range(len(task.steps)))

    def _ready(self, task: _Task) -> bool:
        return all(self.tasks[name].state in ('done', 'failed') for name in task.after if name in self.tasks)

    def _next_step(self, a: _Aircraft):
        if self._delegation_over(a):
            return None
        for name in a.tasks:
            task = self.tasks[name]
            if task.assignee != a.id or task.state not in ('approved', 'active') or not self._ready(task):
                continue
            for index, state in enumerate(task.step_state):
                if state != 'pending':
                    continue
                if self._step_moot(task, index):
                    task.step_state[index] = 'done'
                    self._task_progress(task)
                    continue
                return task, index
        return None

    def _peek_step(self, a: _Aircraft):
        """What _next_step would pick, without marking anything (for snapshots)."""
        if self._delegation_over(a):
            return None
        for name in a.tasks:
            task = self.tasks[name]
            if task.assignee != a.id or task.state not in ('approved', 'active') or not self._ready(task):
                continue
            for index, state in enumerate(task.step_state):
                if state == 'pending' and not self._step_moot(task, index):
                    return task, index
        return None

    def _unfinished(self, a: _Aircraft) -> bool:
        return any(self.tasks[name].assignee == a.id and self.tasks[name].state in ('assigned', 'approved', 'active') for name in a.tasks)

    def _delegation_over(self, a: _Aircraft) -> bool:
        if a.manned or a.side != 'blue' or a.link_state != 'lost' or a.link_lost_since is None:
            return False
        return self.sim_time - a.link_lost_since > float(self.params['datalink']['delegationS'])

    def _may_launch(self, a: _Aircraft, task: _Task) -> bool:
        if task.state not in ('approved', 'active') or task.assignee != a.id:
            return False
        return not self._delegation_over(a)

    def _weapon(self, code: str):
        return weapon_spec(code, self.params['weapons'].get(code))

    def _weapon_for(self, a: _Aircraft, step: dict) -> str | None:
        for code in [step.get('weapon')] + _as_list(step.get('alt')):
            if code and a.weapons.get(code, 0) > 0:
                return code
        return None

    def _aimpoint(self, kind: str, obj, step: dict | None = None):
        if kind == 'threat':
            # An anti-radiation missile homes on the emission: a rough fix is enough to launch it.
            homing = (step or {}).get('weapon') == 'ARM' and obj.radar_alive and obj.emitting
            if obj.estimate is not None and (obj.located or obj.known or homing):
                return obj.estimate[0], obj.estimate[1], obj.estimate[3] + obj.mast
            return None
        if kind == 'target':
            if obj.estimate is not None and (obj.found or obj.known):
                return obj.estimate[0], obj.estimate[1], obj.estimate[3] + 2.0
            return None
        return None

    def _wait_command(self, a: _Aircraft, o: _Order):
        """Hold where the wait began (a new hold each time a wait starts)."""
        if not o.waiting or o.sub is None or o.sub.kind != 'hold':
            o.sub = self._hold_order(a, '승인 대기')
            o.sub.agl = o.agl
            o.sub.alt = o.alt if o.alt is not None else a.mover.z
            if o.wait_at is not None:
                o.sub.cx, o.sub.cy = o.wait_at
                o.sub.arrived = False
        o.waiting = True
        return self._command(a, o.sub)

    def _awaiting_results(self, a: _Aircraft) -> bool:
        return any(self.tasks[name].assignee == a.id and self.tasks[name].state == 'active'
                   and 'launched' in self.tasks[name].step_state for name in a.tasks)

    def _task_command(self, a: _Aircraft, o: _Order):
        pick = self._next_step(a)
        if pick is None:
            if self._unfinished(a):
                if not self._awaiting_results(a):
                    return self._wait_command(a, o)
                # Weapons away: egress the way the order says while they fly.
                if o.sub is None or o.sub.kind == 'hold':
                    o.sub = self._make_order(a, o.then)
                o.waiting = False
                return self._command(a, o.sub)
            a.order = o.sub if (o.sub is not None and o.sub.kind != 'hold') else self._make_order(a, o.then)
            return self._command(a, a.order)
        task, index = pick
        step = task.steps[index]
        if 'bda' in step:
            return self._bda_command(a, o, task, index, step)
        if 'air' in step:
            return self._intercept_command(a, o, task, index, step)
        return self._strike_command(a, o, task, index, step)

    def _strike_command(self, a: _Aircraft, o: _Order, task: _Task, index: int, step: dict):
        m = a.mover
        kind, obj = self._objective(step)
        aim = self._aimpoint(kind, obj, step)
        if aim is None:
            return self._wait_command(a, o)
        code = self._weapon_for(a, step)
        if code is None:
            task.step_state[index] = 'failed'
            self._task_progress(task)
            return self._wait_command(a, o)
        launch = self._launch_range(step, code)
        speed = o.speed or a.perf.cruise_mps
        via = step.get('via')
        if via is not None and index not in task.via_done:
            # The attack starts from its approach point (a jamming corridor's mouth): go there first.
            vx, vy, _vz = self._point(via)
            # Captured anywhere within one and a half turn radii: a point inside the turn circle
            # could otherwise be circled for ever.
            if math.hypot(vx - m.x, vy - m.y) > max(2000.0, 1.5 * a.perf.turn_radius_m(m.speed)):
                o.waiting = False
                return bearing(m.x, m.y, vx, vy), speed, self._altitude(a, o)
            task.via_done.add(index)
        ax, ay, _az = aim
        distance = math.hypot(ax - m.x, ay - m.y)
        heading = bearing(m.x, m.y, ax, ay)
        aligned = True
        if via is not None:
            # Fly the line from the approach point to the target (down the corridor), steering at a
            # point a little ahead on it, rather than straight at the target from wherever the turn
            # ended; and stay low, without popping up or launching, until lined up on it (within 2°
            # as seen from the target: inside a jamming notch).
            vx, vy, _vz = self._point(via)
            lx, ly = ax - vx, ay - vy
            length = math.hypot(lx, ly)
            if length > 1.0:
                ux, uy = lx / length, ly / length
                along = (m.x - vx) * ux + (m.y - vy) * uy + max(1500.0, 0.8 * a.perf.turn_radius_m(m.speed))
                if along < length:
                    heading = bearing(m.x, m.y, vx + ux * along, vy + uy * along)
                cross = abs((m.x - vx) * uy - (m.y - vy) * ux)
                aligned = cross <= max(250.0, CORRIDOR_ALIGN * distance)
        pop = step.get('popAglM')
        if not aligned:
            z = self._altitude(a, o)
        elif pop is not None and distance <= launch + float(step.get('popupM', 5000.0)):
            z = a.ground_z + float(pop)
        elif step.get('altM') is not None:
            z = float(step['altM'])
        else:
            z = self._altitude(a, o)
        precise = True
        spec = self._weapon(code)
        if not spec.homing and obj.estimate is not None:
            # A bomb guided to coordinates needs good ones: it waits for the attacker's own sensor
            # to refine a rough fix, unless it is already well inside its launch range.
            precise = obj.estimate[2] <= float(step.get('maxAimErrorM', 3.0 * spec.lethal_m)) or distance <= 0.4 * launch
        if aligned and precise and distance <= launch and self._may_launch(a, task) and self._launch_ok(step, kind, obj):
            self._launch(a, task, index, code, step, kind, obj, aim)
        o.waiting = False
        return heading, speed, z

    def _launch_range(self, step: dict, code: str, default_fraction: float = 0.7) -> float:
        """The step's launch range for this weapon (a number, or {weapon: range}), never beyond
        the weapon's reach."""
        spec = self._weapon(code)
        ranges = step.get('launchRangeM')
        if isinstance(ranges, dict):
            value = ranges.get(code)
        else:
            value = ranges
        value = default_fraction * spec.range_m if value is None else float(value)
        return min(value, spec.range_m)

    def _launch_ok(self, step: dict, kind: str, obj) -> bool:
        if step.get('weapon') == 'ARM' and kind == 'threat':
            return obj.radar_alive and obj.emitting
        return True

    def _intercept_command(self, a: _Aircraft, o: _Order, task: _Task, index: int, step: dict):
        m = a.mover
        alive = [self.aircraft[name] for name in _as_list(step['air']) if self.aircraft[name].state in ('flying', 'rtb')]
        if not alive:
            task.step_state[index] = 'done'
            self._task_progress(task)
            return self._wait_command(a, o)
        target = min(alive, key=lambda t: math.hypot(t.mover.x - m.x, t.mover.y - m.y))
        tm = target.mover
        vx, vy, _vz = tm.velocity()
        heading = pursuit_heading(m, tm.x, tm.y, vx, vy)
        distance = math.sqrt((tm.x - m.x) ** 2 + (tm.y - m.y) ** 2 + (tm.z - m.z) ** 2)
        z = max(tm.z, a.ground_z + 300.0)
        code = self._weapon_for(a, step)
        if code is None:
            task.step_state[index] = 'failed'
            self._task_progress(task)
            return self._wait_command(a, o)
        launch = self._launch_range(step, code, 0.6)
        in_flight = any(s.state == 'flying' and s.shooter == a.id and s.target == target.id for s in self.shots)
        if not in_flight and distance <= launch and target.tracked and self._may_launch(a, task):
            self._launch(a, task, index, code, step, 'aircraft', target, (tm.x, tm.y, tm.z))
        o.waiting = False
        return heading, min(a.perf.max_mps, a.perf.cruise_mps * 1.25), z

    def _bda_command(self, a: _Aircraft, o: _Order, task: _Task, index: int, step: dict):
        kind, obj = self._objective(step)
        radius = max(float(step.get('radiusM', 1500.0)), 1.3 * a.perf.turn_radius_m(a.perf.cruise_mps))
        z = obj.z + float(step.get('aglM', 700.0))
        o.waiting = False
        return orbit_heading(a.mover, obj.x, obj.y, radius, True), o.speed or a.perf.cruise_mps, z

    def _launch(self, a: _Aircraft, task: _Task, index: int, code: str, step: dict, kind: str, obj, aim) -> None:
        spec = self._weapon(code)
        m = a.mover
        self._serial += 1
        pitch = {'bomb': -0.05, 'cruise': 0.0, 'arm': 0.25, 'aam': 0.0}.get(spec.kind, 0.0)
        if spec.kind == 'aam':
            pitch = math.atan2(aim[2] - m.z, max(1.0, math.hypot(aim[0] - m.x, aim[1] - m.y)))
        heading = bearing(m.x, m.y, aim[0], aim[1]) if spec.kind != 'bomb' else m.heading
        shot = Shot(f'shot-{self._serial}', self._serial, spec, a.id, obj.id, kind, m.x, m.y, m.z, heading, pitch,
                    self.sim_time, aim)
        shot.task, shot.step_index = task.id, index
        if kind == 'threat':
            shot.effect = step.get('aim') or 'site'
        else:
            shot.effect = 'target' if kind == 'target' else 'aircraft'
        a.weapons[code] = a.weapons.get(code, 0) - 1
        if 'air' not in step:
            task.step_state[index] = 'launched'
        task.shots.append(shot.id)
        task.state = 'active'
        self.shots.append(shot)
        self._event('launch', f'{a.callsign} {WEAPONS[code]["name"]} 발사 → {self._objective_label(kind, obj, step)}')

    def _task_progress(self, task: _Task) -> None:
        if task.state in ('done', 'failed', 'open'):
            return
        if any(state in ('pending', 'launched') for state in task.step_state):
            return
        if any(s.state == 'flying' and s.task == task.id for s in self.shots):
            return
        success = all(state == 'done' for state in task.step_state)
        task.state = 'done' if success else 'failed'
        if task.kind != 'bda':
            self._event('info', f'{task.name} {"완료" if success else "실패"}')
        if not success and not self._task_moot(task) and task.reopened < 1 and task.pool:
            self._reopen(task)

    def _reopen(self, task: _Task) -> None:
        holder = self.aircraft.get(task.assignee) if task.assignee else None
        if holder is not None and task.id in holder.tasks:
            holder.tasks.remove(task.id)
        task.reopened += 1
        task.state = 'open'
        task.assignee = None
        task.step_state = ['done' if state == 'done' else 'pending' for state in task.step_state]
        task.attempts = [0] * len(task.steps)

    def _start_tasks(self, a: _Aircraft) -> None:
        """An approved task to carry out now: the aircraft breaks off and resumes afterwards."""
        if a.state != 'flying' or a.order.kind == 'tasks':
            return
        previous = a.order
        o = _Order('tasks', ORDER_TEXT['tasks'])
        o.then = previous
        o.agl = previous.agl
        o.alt = previous.alt if previous.alt is not None else a.mover.z
        if a.suspended:
            a.saved_order = o
        else:
            a.order = o

    # ----------------------------------------------------------------- weapons in flight

    def _fly_shots(self, dt: float) -> None:
        t = self.sim_time
        keep = []
        for shot in self.shots:
            if shot.state != 'flying':
                if t - shot.end_t <= SHOT_SHOWN_AFTER_END_S:
                    keep.append(shot)
                continue
            velocity = (0.0, 0.0, 0.0)
            if shot.target_kind == 'aircraft':
                target = self.aircraft[shot.target]
                if target.state in ('lost', 'done'):
                    self._end_shot(shot, 'miss', '표적 소멸')
                    keep.append(shot)
                    continue
                tm = target.mover
                shot.aim = (tm.x, tm.y, tm.z)
                velocity = tm.velocity()
            elif shot.target_kind == 'target':
                target = self.targets[shot.target]
                if target.path is not None and target.estimate is not None and target.seen_t is not None and t - target.seen_t <= 2.0:
                    shot.aim = (target.estimate[0], target.estimate[1], target.estimate[3] + 2.0)
            ground = self.height_xy(shot.x, shot.y) if shot.weapon.kind == 'cruise' else None
            if shot.step(dt, velocity, ground):
                self._resolve(shot)
            elif shot.expired(t):
                self._end_shot(shot, 'miss', '시간 초과')
            keep.append(shot)
        self.shots = keep

    def _end_shot(self, shot: Shot, state: str, note: str = '') -> None:
        shot.state, shot.end_t = state, self.sim_time
        if note and not shot.note:
            shot.note = note
        if state == 'miss' and note != '표적 소멸':
            self._event('miss', f'{self._shot_label(shot)} 빗나감')
        self._shot_resolved(shot, state == 'hit')

    def _shooter_label(self, shot: Shot) -> str:
        if shot.shooter in self.aircraft:
            return self.aircraft[shot.shooter].callsign
        if shot.shooter in self.threats:
            return self.threats[shot.shooter].label
        return shot.shooter

    def _shot_label(self, shot: Shot) -> str:
        """'매 11 유도폭탄', or 'A형 미사일' for a site's missile."""
        if shot.shooter in self.threats:
            return f'{self.threats[shot.shooter].label} 미사일'
        return f'{self._shooter_label(shot)} {WEAPONS[shot.weapon.code]["name"]}'

    def _air_class(self, a: _Aircraft) -> str:
        if a.side == 'red':
            return 'drone' if a.model == 'swarm_drone' else 'fighter'
        return a.model

    def _resolve(self, shot: Shot) -> None:
        code = shot.weapon.code
        table = self.params['pk']
        if shot.target_kind == 'aircraft':
            target = self.aircraft[shot.target]
            pk = base_pk(code, self._air_class(target), table)
            if shot.weapon.kind == 'sam' and shot.guidance_lost_s >= GUIDANCE_LOST_AFTER_S:
                pk *= GUIDANCE_LOST_FACTOR
        elif shot.target_kind == 'threat':
            th = self.threats[shot.target]
            pk = base_pk(code, 'radar' if shot.effect == 'radar' else 'ground', table)
            if code == 'ARM' and not (th.radar_alive and th.emitting):
                pk *= ARM_QUIET_FACTOR
            if not shot.weapon.homing:
                pk *= aim_factor(math.hypot(shot.aim[0] - th.x, shot.aim[1] - th.y), shot.weapon.lethal_m)
        else:
            target = self.targets[shot.target]
            pk = base_pk(code, 'ground', table)
            if not shot.weapon.homing:
                pk *= aim_factor(math.hypot(shot.aim[0] - target.x, shot.aim[1] - target.y), shot.weapon.lethal_m)
        shot.pk = pk
        pair = (shot.shooter, shot.target)
        self._pair_shots[pair] = self._pair_shots.get(pair, 0) + 1
        hit = shot_rng(self.seed, shot.shooter, shot.target, self._pair_shots[pair]).random() < pk
        shot.state, shot.end_t = ('hit' if hit else 'miss'), self.sim_time
        label = self._shot_label(shot)
        if shot.target_kind == 'aircraft':
            target = self.aircraft[shot.target]
            if hit:
                self._lose(target, self._shooter_label(shot))
            else:
                lost_guidance = shot.weapon.kind == 'sam' and shot.guidance_lost_s >= GUIDANCE_LOST_AFTER_S
                self._event('miss', f'{label} 빗나감 — ' + ('유도 상실' if lost_guidance else f'{target.callsign} 회피'))
        elif shot.target_kind == 'threat':
            th = self.threats[shot.target]
            if hit:
                if shot.effect == 'radar':
                    if th.radar_alive:
                        th.radar_alive, th.emitting, th.jammed = False, False, False
                        th.coverage, th.jams = [], []
                        self._event('hit', f'{th.label} 레이더 파괴 — 방공망 제압')
                else:
                    if th.launcher_alive:
                        th.launcher_alive = False
                        th.radar_alive, th.emitting, th.jammed = False, False, False
                        th.coverage, th.jams = [], []
                        self._event('hit', f'{th.label} {"발사대" if shot.effect == "launcher" else "기지"} 파괴')
            else:
                self._event('miss', f'{label} 빗나감 — {th.label}')
        else:
            target = self.targets[shot.target]
            if hit and target.alive:
                target.alive = False
                self._event('hit', f'{target.label} 명중')
            elif not hit:
                self._event('miss', f'{label} 빗나감 — {target.label}')
        self._shot_resolved(shot, hit)

    def _shot_resolved(self, shot: Shot, hit: bool) -> None:
        if shot.task is None or shot.task not in self.tasks:
            return
        task = self.tasks[shot.task]
        index = shot.step_index
        step = task.steps[index]
        if 'air' in step:
            if self._step_moot(task, index):
                task.step_state[index] = 'done'
        elif task.step_state[index] == 'launched':
            if hit or self._step_moot(task, index):
                task.step_state[index] = 'done'
            else:
                holder = self.aircraft.get(task.assignee) if task.assignee else None
                if holder is not None and holder.state == 'flying' and task.attempts[index] < 1 and self._weapon_for(holder, step):
                    task.attempts[index] += 1
                    task.step_state[index] = 'pending'
                    self._event('info', f'{holder.callsign} 재공격 — {self._objective_label(*self._objective(step), step)}')
                else:
                    task.step_state[index] = 'failed'
        self._task_progress(task)

    def _lose(self, a: _Aircraft, by: str) -> None:
        if a.state in ('lost', 'done'):
            return
        a.state = 'lost'
        a.lost_t = self.sim_time
        a.tracked = False
        for j in self.jammers.values():
            if j.carrier == a.id:
                j.on = False
        if a.side == 'red':
            self._event('hit', f'{a.callsign} 격추')
            return
        self._event('loss', f'{a.callsign} 피격 — 손실 ({by})')
        reopened = []
        for name in list(a.tasks):
            task = self.tasks[name]
            if task.assignee == a.id and task.state in ('assigned', 'approved', 'active') and not self._task_moot(task):
                for approval in self.approvals:
                    if approval.task == task.id and approval.state == 'waiting':
                        approval.state = 'cancelled'
                self._reopen(task)
                task.reopened = 0
                reopened.append(task)
        if a.manned:
            for b in self._fleet:
                if b.leader == a.id and b.state not in ('lost', 'done'):
                    b.leader = self._nearest_manned(b)
        if reopened:
            pools = {}
            for task in reopened:
                pools.setdefault((task.approver, task.delay), []).append(task)
            for (approver, delay), tasks in pools.items():
                bidders = sorted({name for task in tasks for name in (task.pool or [])}, key=list(self.aircraft).index)
                self._auction(f'a{self._auction_serial + 1}', 'loss', [task.id for task in tasks], bidders,
                              self._live_approver(approver), delay, True, lost=a)

    def _nearest_manned(self, a: _Aircraft) -> str | None:
        candidates = [b for b in self._fleet if b.side == 'blue' and b.manned and b.state in ('flying', 'rtb')]
        if not candidates:
            return None
        m = a.mover
        return min(candidates, key=lambda b: math.hypot(b.mover.x - m.x, b.mover.y - m.y)).id

    def _live_approver(self, approver: str | None) -> str:
        if approver is None or approver == COMMAND:
            return approver or COMMAND
        a = self.aircraft.get(approver)
        if a is not None and a.state in ('flying', 'rtb'):
            return approver
        backup = [b for b in self._fleet if b.side == 'blue' and b.manned and b.state in ('flying', 'rtb')]
        return backup[0].id if backup else COMMAND

    def _approver_label(self, approver: str) -> str:
        if approver == COMMAND or approver not in self.aircraft:
            return COMMAND_LABEL
        return self.aircraft[approver].callsign

    # ----------------------------------------------------------------- auctions

    def _can_bid(self, name: str) -> bool:
        a = self.aircraft.get(name)
        if a is None or a.side != 'blue' or a.state != 'flying' or a.suspended:
            return False
        if not a.manned and a.link_state == 'lost':
            return False
        return not self._unfinished(a)

    def _unstarted(self, task: _Task) -> bool:
        return task.state in ('assigned', 'approved') and not task.shots and 'launched' not in task.step_state

    def _release(self, a: _Aircraft) -> list[str]:
        """A re-auction may move work around: a bidder gives back tasks it has not started yet."""
        if a.state != 'flying' or a.suspended or (not a.manned and a.link_state == 'lost'):
            return []
        mine = [self.tasks[name] for name in a.tasks
                if self.tasks[name].assignee == a.id and self.tasks[name].state in ('assigned', 'approved', 'active')]
        if not mine or not all(self._unstarted(task) for task in mine):
            return []
        for task in mine:
            for approval in self.approvals:
                if approval.task == task.id and approval.state == 'waiting':
                    approval.state = 'cancelled'
            a.tasks.remove(task.id)
            task.state, task.assignee = 'open', None
        return [task.id for task in mine]

    def _auction(self, auction_id: str, reason: str, task_ids: list, bidders: list, approver: str, delay: float,
                 execute_now: bool, lost: _Aircraft | None = None):
        self._auction_serial += 1
        task_ids = list(task_ids)
        for name in task_ids:
            task = self.tasks[name]
            if task.pool is None:
                # First time out: the auction says when it is carried out. A task auctioned again
                # keeps its own timing (an air-defence task waits for its phase however often it moves).
                task.execute_now = execute_now
            task.pool = sorted(set(task.pool or []) | set(bidders), key=list(self.aircraft).index)
            task.approver, task.delay = approver, delay
            task.hidden = False
        if reason in ('loss', 'popup'):
            for name in bidders:
                if name in self.aircraft:
                    task_ids += [task for task in self._release(self.aircraft[name]) if task not in task_ids]
        tasks = [name for name in task_ids if self.tasks[name].state == 'open' and not self._task_moot(self.tasks[name])]
        if not tasks:
            return None
        eligible = [name for name in bidders if self._can_bid(name)]
        excluded = [self.aircraft[name].callsign for name in bidders
                    if name in self.aircraft and self.aircraft[name].state == 'flying' and self.aircraft[name].link_state == 'lost'
                    and not self.aircraft[name].manned]
        result = run_auction(auction_id, reason, self.sim_time, approver, eligible, tasks, self._bid)
        self.auctions.append(result)
        prefix = REASON_TEXT.get(reason, '임무 할당')
        if lost is not None:
            self._event('auction', f'{lost.callsign} 손실 — 남은 임무 재경매')
        if excluded:
            self._event('link', f'{_names(excluded)} 통신 두절 — 입찰 제외')
        for rnd in result.rounds:
            parts = []
            for name, group in rnd.conflicts.items():
                callsigns = [self.aircraft[bid.bidder].callsign for bid in group]
                parts.append(f'{_names(callsigns)} 모두 {self.tasks[name].name} 입찰 → {self.aircraft[rnd.awards[name].bidder].callsign} 낙찰')
            for name, bid in rnd.awards.items():
                if name not in rnd.conflicts:
                    parts.append(f'{self.aircraft[bid.bidder].callsign} {self.tasks[name].name} 낙찰')
            text = ', '.join(parts[:2]) + (f' 외 {len(parts) - 2}건' if len(parts) > 2 else '')
            self._event('auction', f'{prefix} {rnd.number}라운드: {text}')
        fresh = [name for name in result.unassigned if name not in self._announced_unassigned]
        if fresh:
            self._announced_unassigned.update(fresh)
            self._event('auction', f'{prefix}: 맡을 기체 없음 — {", ".join(self.tasks[name].name for name in fresh)}')
        for name, bid in result.awards.items():
            self._award(self.tasks[name], bid.bidder, approver, delay, result.id)
        return result

    def _award(self, task: _Task, bidder: str, approver: str, delay: float, auction_id: str | None) -> None:
        a = self.aircraft[bidder]
        task.state, task.assignee, task.auction = 'assigned', bidder, auction_id
        task.step_state = ['done' if state == 'done' else 'pending' for state in task.step_state]
        task.via_done = set()
        if task.id not in a.tasks:
            a.tasks.append(task.id)
        self._approval_serial += 1
        due = self.sim_time + (0.0 if approver == bidder else float(delay))
        self.approvals.append(_Approval(id=f'ap-{self._approval_serial}', task=task.id, aircraft=bidder, approver=approver,
                                        requested=self.sim_time, due=due, auction=auction_id))

    def _objective_position(self, step: dict):
        if 'air' in step:
            alive = [self.aircraft[name] for name in _as_list(step['air']) if self.aircraft[name].state in ('flying', 'rtb')]
            if not alive:
                return None
            return alive[0].mover.x, alive[0].mover.y
        kind, obj = self._objective(step)
        if obj is None:
            return None
        if kind in ('threat', 'target') and obj.estimate is not None:
            return obj.estimate[0], obj.estimate[1]
        return obj.x, obj.y

    def _bid(self, bidder: str, task_name: str) -> Bid | None:
        a = self.aircraft[bidder]
        task = self.tasks[task_name]
        params = self.params['auction']
        fit = 0.0
        need: dict[str, int] = {}
        for index, step in enumerate(task.steps):
            if task.step_state[index] == 'done':
                continue
            if 'bda' in step:
                if a.sensors.get('eoRangeM', 0.0) <= 0.0:
                    return None
                continue
            choice = None
            for rank, code in enumerate([step.get('weapon')] + _as_list(step.get('alt'))):
                if code and a.weapons.get(code, 0) - need.get(code, 0) > 0:
                    choice = (rank, code)
                    break
            if choice is None:
                return None
            need[choice[1]] = need.get(choice[1], 0) + 1
            if choice[0] > 0:
                fit += float(params['alternateWeaponS'])
        first = next((step for index, step in enumerate(task.steps) if task.step_state[index] != 'done'), task.steps[0])
        position = self._objective_position(first)
        if position is None:
            return None
        m = a.mover
        if 'bda' in first:
            reach = 1500.0
        else:
            code = self._weapon_for(a, first) or first.get('weapon')
            reach = self._launch_range(first, code, 0.6 if 'air' in first else 0.7)
        distance = math.hypot(position[0] - m.x, position[1] - m.y)
        travel = max(0.0, distance - reach)
        cruise = a.perf.cruise_mps
        flight_s = travel / cruise
        if travel > 0.0:
            f = travel / distance
            exposure_s = self._ring_exposure(a, m.x, m.y, m.x + (position[0] - m.x) * f, m.y + (position[1] - m.y) * f)
        else:
            exposure_s = 0.0
        if a.manned and exposure_s > float(params.get('mannedMaxExposureS', 0.0)):
            return None  # the lead does not commit itself into a live air-defence ring
        risk = float(params['mannedRiskS']) if a.manned else 0.0
        cost = flight_s + float(params['exposureWeight']) * exposure_s + fit + risk
        return Bid(bidder=bidder, task=task_name, cost=round(cost, 3), flight_s=flight_s, exposure_s=exposure_s, fit_s=fit,
                   risk_s=risk, value=task.value)

    def _ring_exposure(self, a: _Aircraft, x0: float, y0: float, x1: float, y1: float) -> float:
        """Seconds inside the known live threats' rings on the straight way (no terrain)."""
        rings = []
        for th in self.threats.values():
            if not th.launcher_alive or not (th.located or th.known) or th.hidden or th.estimate is None:
                continue
            if th.r0 is not None:
                if not th.radar_alive:
                    continue
                reach = th.r0 * a.k_rcs
            else:
                if th.ceiling_agl is not None and a.mover.z - a.ground_z > float(th.ceiling_agl):
                    continue  # flying above a shoulder-launched missile's reach
                reach = th.engagement * IR_FACTOR.get(a.model, 1.0)
            rings.append((th.estimate[0], th.estimate[1], reach))
        if not rings:
            return 0.0
        length = math.hypot(x1 - x0, y1 - y0)
        n = max(1, int(length / 500.0))
        exposed = 0
        for k in range(n):
            f = (k + 0.5) / n
            px, py = x0 + (x1 - x0) * f, y0 + (y1 - y0) * f
            if any(math.hypot(px - rx, py - ry) <= reach for rx, ry, reach in rings):
                exposed += 1
        return exposed * (length / n) / a.perf.cruise_mps

    def _approvals(self) -> None:
        t = self.sim_time
        finished = []
        for approval in self.approvals:
            if approval.state != 'waiting' or t < approval.due:
                continue
            task = self.tasks[approval.task]
            a = self.aircraft[approval.aircraft]
            if task.assignee != a.id or task.state != 'assigned' or a.state != 'flying':
                approval.state = 'cancelled'
                continue
            if not a.manned and a.link_state == 'lost':
                continue
            approval.state, approval.approved_t = 'approved', t
            task.state, task.approved_t = 'approved', t
            finished.append(approval)
            if task.execute_now or a.tasking:
                self._start_tasks(a)
        groups: dict = {}
        for approval in finished:
            groups.setdefault(approval.auction or approval.id, []).append(approval)
        for key, group in groups.items():
            approver = self._approver_label(group[0].approver)
            if all(ap.approver == ap.aircraft for ap in group):
                continue
            waited = t - min(ap.requested for ap in group)
            if len(group) == 1:
                ap = group[0]
                text = f'{approver} 승인 — {self.aircraft[ap.aircraft].callsign} {self.tasks[ap.task].name}'
            else:
                text = f'{approver} 임무 할당 승인 ({len(group)}건)'
            if waited >= 10.0:
                text += f' ({waited:.0f}초 소요)'
            self._event('approve', text)

    def _reauction_open(self) -> None:
        open_tasks = [task for task in self.tasks.values()
                      if task.state == 'open' and task.pool and not task.hidden and not self._task_moot(task)]
        if not open_tasks:
            self._reauction_key = None
            return
        free = sorted({name for task in open_tasks for name in task.pool if self._can_bid(name)})
        key = (tuple(task.id for task in open_tasks), tuple(free))
        if key == self._reauction_key:
            return
        self._reauction_key = key
        if not free:
            return
        groups: dict = {}
        for task in open_tasks:
            groups.setdefault((self._live_approver(task.approver), task.delay), []).append(task)
        for (approver, delay), tasks in groups.items():
            bidders = sorted({name for task in tasks for name in task.pool}, key=list(self.aircraft).index)
            # Only when a free aircraft can actually take one of them (no empty auctions).
            if any(self._bid(name, task.id) is not None for name in bidders if self._can_bid(name) for task in tasks):
                self._auction(f'a{self._auction_serial + 1}', 'free', [task.id for task in tasks], bidders, approver, delay, True)

    # ----------------------------------------------------------------- the slow clock

    def _slow_tick(self) -> None:
        for a in self._fleet:
            if a.side == 'blue':
                a.tracked = False
        self._update_jammers()
        self._update_gnss()
        self._update_links()
        self._update_coverage()
        self._red_air_defence()
        self._red_fighters()
        self._blue_sensors()
        self._exposure_tick()
        self._targets_fire()
        self._approvals()
        self._reauction_open()

    def _update_jammers(self) -> None:
        for j in self.jammers.values():
            if j.site and j.on and not self.threats[j.site].launcher_alive:
                j.on = False
                self._event('jam', f'{self.threats[j.site].label} 기지와 함께 {ew_name(j.kind)} 중지')
            if j.carrier:
                carrier = self.aircraft[j.carrier]
                if carrier.state == 'lost':
                    j.on = False
                m = carrier.mover
                j.x, j.y, j.z = m.x, m.y, m.z
            if j.kind == 'radar' and j.side == 'blue' and j.target in self.threats:
                th = self.threats[j.target]
                j.pointing = math.degrees(bearing(j.x, j.y, th.x, th.y))

    def _nav_error(self, a: _Aircraft) -> tuple[float, float, float]:
        """(error m, east, north) of where the aircraft believes it is."""
        if a.gnss_jammed:
            error = ew.ins_error_m(a.drift, self.sim_time - a.gnss_since)
        else:
            error = ew.INS_BASE_ERROR_M
        return error, error * a.gnss_dir[0], error * a.gnss_dir[1]

    def _update_gnss(self) -> None:
        jammers = [j for j in self.jammers.values() if j.kind == 'gnss' and j.on]
        g = self.params['gnss']
        lost_now, back_now = [], []
        for a in self._fleet:
            if a.side != 'blue' or a.state in ('lost', 'done'):
                continue
            m = a.mover
            if jammers:
                terms = [ew.gnss_js_db(j.eirp_dbm, math.sqrt((m.x - j.x) ** 2 + (m.y - j.y) ** 2 + (m.z - j.z) ** 2),
                                       g['rxGainDb'], a.anti_jam_db, g['signalDbm']) for j in jammers]
                js = ew.gnss_js_sum_db(terms)
            else:
                js = -100.0
            lost = ew.gnss_lost(js, a.gnss_jammed, g['lostAboveDb'])
            if lost and not a.gnss_jammed:
                a.gnss_jammed, a.gnss_since = True, self.sim_time
                angle = self._rng_ins.uniform(0.0, 2.0 * math.pi)
                a.gnss_dir = (math.sin(angle), math.cos(angle))
                lost_now.append(a.callsign)
            elif not lost and a.gnss_jammed:
                error = ew.ins_error_m(a.drift, self.sim_time - a.gnss_since)
                a.gnss_jammed = False
                back_now.append((a.callsign, error))
        if lost_now:
            self._event('gnss', f'{_names(lost_now)} GNSS 재밍 — 관성항법 전환')
        if back_now:
            worst = max(error for _name, error in back_now)
            self._event('gnss', f'{_names([name for name, _e in back_now])} GNSS 복구 — 위치 오차 {worst:.0f} m 해소')

    def _update_links(self) -> None:
        dl = self.params['datalink']
        jammers = [j for j in self.jammers.values() if j.kind == 'datalink' and j.on]
        t = self.sim_time
        for a in self._fleet:
            if a.side != 'blue' or a.manned or a.state in ('lost', 'done'):
                continue
            leader = self.aircraft.get(a.leader) if a.leader else None
            if leader is None or leader.state == 'lost':
                a.leader = self._nearest_manned(a)
                leader = self.aircraft.get(a.leader) if a.leader else None
            m = a.mover
            if leader is None:
                sinr = -100.0
            else:
                lm = leader.mover
                snr = ew.link_snr_db(math.sqrt((m.x - lm.x) ** 2 + (m.y - lm.y) ** 2 + (m.z - lm.z) ** 2), dl['snrRefDb'], dl['refRangeM'])
                jnrs = [ew.link_jnr_db(math.sqrt((m.x - j.x) ** 2 + (m.y - j.y) ** 2 + (m.z - j.z) ** 2), j.jnr_ref_db, j.ref_range)
                        for j in jammers]
                sinr = ew.link_sinr_db(snr, jnrs)
            quality = ew.link_quality(sinr, dl['lostBelowDb'], dl['goodAboveDb'])
            was = a.link_state
            state = ew.link_state(sinr, quality, was == 'lost', dl['lostBelowDb'])
            a.link_quality, a.link_state, a.link_sinr_db = quality, state, sinr
            if state == 'lost':
                self._link_loss_s += 1.0
                if a.link_lost_since is not None:
                    self._longest_outage_s = max(self._longest_outage_s, t - a.link_lost_since + 1.0)
            if was is None:
                if state == 'lost':
                    a.link_lost_since = t
                continue
            if state == 'lost' and was != 'lost':
                a.link_lost_since = t
                self._event('link', f'{a.callsign} 데이터링크 두절 — 위임 권한으로 임무 계속')
            elif state != 'lost' and was == 'lost':
                lasted = t - (a.link_lost_since or t)
                a.link_lost_since = None
                a.link_warned = False
                self._event('link', f'{a.callsign} 데이터링크 복구 ({lasted:.0f}초 두절)')
                if a.suspended:
                    a.suspended = False
                    a.order = a.saved_order or a.order
                    a.saved_order = None
                if a.pending_order is not None:
                    order, a.pending_order = a.pending_order, None
                    self._deliver(a, order)
                a.state = 'rtb' if a.order.kind == 'rtb' else 'flying'
            elif state == 'degraded' and was == 'good' and not a.link_warned:
                a.link_warned = True
                self._event('link', f'{a.callsign} 데이터링크 약화')
            if state == 'lost' and not a.suspended and self._delegation_over(a):
                a.suspended = True
                a.saved_order = a.order
                after = dl.get('afterDelegation', 'hold')
                if isinstance(after, dict):
                    after = after.get(a.model, after.get('default', 'hold'))
                if after == 'rtb':
                    a.order = self._make_order(a, {'do': 'rtb', 'task': '통신 두절 — 기지 복귀'})
                    self._event('link', f'{a.callsign} 위임 시간 초과 — 기지 복귀')
                elif after == 'rejoin' and leader is not None:
                    # Lost-link procedure: fly back toward the lead until the link comes back.
                    a.order = self._make_order(a, {'do': 'formation', 'leader': leader.id, 'slot': [0.0, 6000.0, -300.0],
                                                   'task': '통신 두절 — 편대장기 쪽으로 복귀'})
                    self._event('link', f'{a.callsign} 위임 시간 초과 — 통신 회복 위해 편대장기 쪽으로 복귀')
                else:
                    a.order = self._hold_order(a, '통신 두절 — 선회 대기')
                    self._event('link', f'{a.callsign} 위임 시간 초과 — 선회 대기')

    def _update_coverage(self) -> None:
        radar = self.params['radar']
        bw, sl = float(radar['beamwidthDeg']), float(radar['sidelobeDb'])
        jammers = [j for j in self.jammers.values() if j.kind == 'radar' and j.side == 'blue' and j.on]
        for th in self.threats.values():
            if th.r0 is None:
                continue
            if not (th.radar_alive and th.emitting):
                th.jams, th.coverage, th.jammed = [], [], False
                continue
            jams = []
            hz = th.z + th.mast
            for j in jammers:
                distance = math.sqrt((j.x - th.x) ** 2 + (j.y - th.y) ** 2 + (j.z - hz) ** 2)
                if th.table is not None:
                    if math.hypot(j.x - th.x, j.y - th.y) <= th.table.max_range:
                        if not th.table.visible(j.x, j.y, j.z):
                            continue  # the terrain shields the radar from the jammer
                    elif not line_of_sight(self.height_xy, th.x, th.y, hz, j.x, j.y, j.z):
                        continue
                off = None
                if j.pointing is not None:
                    off = ew.angle_diff_deg(j.pointing, math.degrees(bearing(j.x, j.y, th.x, th.y)))
                gain = ew.jammer_transmit_gain(off, j.beamwidth)
                jams.append((math.degrees(bearing(th.x, th.y, j.x, j.y)), ew.main_lobe_jnr(j.jnr_ref, j.ref_range, distance, gain)))
            was = th.jammed
            th.jams = jams
            th.coverage = ew.coverage(th.r0, jams, ew.COVERAGE_SAMPLES, bw, sl)
            th.jammed_m = min(row[1] for row in th.coverage) if jams else th.r0
            th.jammed = bool(jams) and th.jammed_m < 0.6 * th.r0
            if th.jammed and not was:
                self._event('jam', f'{th.label} 탐지거리 {th.r0 / 1000:.0f} km → {th.jammed_m / 1000:.1f} km (재밍 방향)')
        if not self._has_red_air:
            return
        spjs = [j for j in self.jammers.values() if j.kind == 'radar' and j.side == 'red' and j.on]
        for a in self._fleet:
            reach = a.sensors.get('airRadarM', 0.0)
            if a.side != 'blue' or reach <= 0.0 or a.state not in ('flying', 'rtb'):
                a.radar_coverage = None
                continue
            m = a.mover
            jams = []
            for j in spjs:
                distance = math.sqrt((j.x - m.x) ** 2 + (j.y - m.y) ** 2 + (j.z - m.z) ** 2)
                jams.append((math.degrees(bearing(m.x, m.y, j.x, j.y)), ew.main_lobe_jnr(j.jnr_ref, j.ref_range, distance)))
            a.radar_jams = jams
            fov = float(a.sensors.get('radarFovDeg', 60.0))
            a.radar_coverage = ew.coverage(reach, jams, ew.COVERAGE_SAMPLES, bw, sl, field=(math.degrees(m.heading), fov))
            if jams:
                a.radar_jammed_m = min(ew.range_toward(reach, jams, jam[0], bw, sl) for jam in jams)
            elif a.radar_jammed_m is None:
                a.radar_jammed_m = reach  # (after the jammers are gone the last jammed range stands)

    def _radar_sees(self, th: _Threat, a: _Aircraft) -> bool:
        m = a.mover
        dx, dy = m.x - th.x, m.y - th.y
        horizontal = math.hypot(dx, dy)
        reach = th.r0 * a.k_rcs
        if horizontal > reach:
            return False
        dz = m.z - (th.z + th.mast)
        distance = math.sqrt(horizontal * horizontal + dz * dz)
        if distance > reach:
            return False
        if th.jams:
            radar = self.params['radar']
            limit = ew.range_toward(reach, th.jams, math.degrees(math.atan2(dx, dy)) % 360.0, radar['beamwidthDeg'], radar['sidelobeDb'])
            if distance > limit:
                return False
        return th.table.visible(m.x, m.y, m.z) if th.table is not None else True

    def _ir_sees(self, th: _Threat, a: _Aircraft) -> bool:
        m = a.mover
        reach = th.engagement * IR_FACTOR.get(a.model, 1.0)
        distance = math.sqrt((m.x - th.x) ** 2 + (m.y - th.y) ** 2 + (m.z - th.z) ** 2)
        if distance > reach:
            return False
        if th.ceiling_agl is not None and m.z - a.ground_z > float(th.ceiling_agl):
            return False
        return th.table.visible(m.x, m.y, m.z) if th.table is not None else True

    def _red_air_defence(self) -> None:
        t = self.sim_time
        blue = [a for a in self._fleet if a.side == 'blue' and a.state in ('flying', 'rtb')]
        for th in self.threats.values():
            if not th.launcher_alive:
                th.tracks = {}
                continue
            radar = th.r0 is not None
            if radar and not (th.radar_alive and th.emitting):
                th.tracks = {}
            else:
                seen = {}
                for a in blue:
                    if self._radar_sees(th, a) if radar else self._ir_sees(th, a):
                        seen[a.id] = th.tracks.get(a.id, 0.0) + 1.0
                        a.tracked = True
                        if radar and a.id not in th.announced:
                            th.announced.add(a.id)
                            self._event('detect', f'{a.callsign} {th.label} 레이더에 포착')
                th.tracks = seen
            if th.tracks and th.missiles > 0 and t >= th.next_fire_t:
                engaged = {s.target for s in self.shots if s.state == 'flying' and s.shooter == th.id}
                candidates = []
                for name, seconds in th.tracks.items():
                    if seconds < th.fire_after or name in engaged:
                        continue
                    m = self.aircraft[name].mover
                    distance = math.sqrt((m.x - th.x) ** 2 + (m.y - th.y) ** 2 + (m.z - th.z) ** 2)
                    if distance <= th.engagement:
                        candidates.append((distance, name))
                if candidates:
                    self._sam_launch(th, self.aircraft[min(candidates)[1]])
            if radar:
                for shot in self.shots:
                    if shot.state != 'flying' or shot.shooter != th.id:
                        continue
                    if th.radar_alive and th.emitting and shot.target in th.tracks:
                        shot.guidance_lost_s = 0.0
                    else:
                        shot.guidance_lost_s += 1.0
                        if shot.guidance_lost_s >= GUIDANCE_LOST_AFTER_S and not shot.note:
                            shot.note = '유도 상실'
                            self._event('threat', f'{th.label} 미사일 유도 상실')

    def _sam_launch(self, th: _Threat, a: _Aircraft) -> None:
        code = THREAT_TYPES[th.type]['missile']
        spec = self._weapon(code)
        m = a.mover
        self._serial += 1
        shot = Shot(f'shot-{self._serial}', self._serial, spec, th.id, a.id, 'aircraft', th.x, th.y, th.z + th.mast,
                    bearing(th.x, th.y, m.x, m.y), math.radians(45.0), self.sim_time, (m.x, m.y, m.z))
        shot.effect = 'aircraft'
        self.shots.append(shot)
        th.missiles -= 1
        th.next_fire_t = self.sim_time + th.reload
        self._event('launch', f'{th.label} 미사일 발사 → {a.callsign}')
        if th.hidden:
            self._reveal(th)

    def _reveal(self, th: _Threat) -> None:
        """A hidden threat gives itself away (a SAM-P launch): it is a pop-up threat now."""
        th.hidden = False
        th.located = True
        error = 80.0
        angle = self._rng_eo.uniform(0.0, 2.0 * math.pi)
        ex, ey = th.x + 0.5 * error * math.sin(angle), th.y + 0.5 * error * math.cos(angle)
        th.estimate = (ex, ey, error, self.height_xy(ex, ey))
        th.source = 'launch'
        self._event('threat', f'{th.label} 기습 — 발사 지점 확인')
        replanned = []
        for a in self._fleet:
            o = a.order
            target_order = a.saved_order if a.suspended else (a.pending_order or o)
            for order in (o, target_order):
                if (order is not None and order.kind == 'ingress' and order.plan is not None and not order.follower
                        and order.route is not None and not order.route.done):
                    plan = self._plans[order.plan]
                    if plan.replan and a.state == 'flying':
                        self._replan(a, order, plan)
                        replanned.append(a.callsign)
                        break
        if replanned:
            self._event('replan', f'침투 경로 재계획 — {th.label} 회피')
        if th.popup_task and th.popup_task in self.tasks:
            spec = next((t for t in self._doc['threats'] if t['id'] == th.id), {})
            options = spec.get('popupAuction') or {}
            task = self.tasks[th.popup_task]
            task.hidden = False
            self._auction(f'a{self._auction_serial + 1}', 'popup', [task.id], _as_list(options.get('bidders')),
                          options.get('approver', COMMAND), float(options.get('approvalDelayS', self.params['approvalDelayS'])), True)

    def _replan(self, a: _Aircraft, order: _Order, plan: _Plan) -> None:
        m = a.mover
        path = self._ingress_path(plan, (m.x, m.y), a, announce=False)
        order.route = Route([(px, py, None) for px, py in path[1:]] or [(plan.goal[0], plan.goal[1], None)])

    def _ingress_path(self, plan: _Plan, start: tuple, a: _Aircraft, announce: bool = True) -> list:
        """The way from start to the plan's goal: the plan made at load, or, once pop-up threats
        have shown themselves, a new A* plan on the same grid that also keeps out of their reach
        (a circle, line of sight or not: a missile team moves to find one)."""
        popups = [th for th in self.threats.values() if th.r0 is None and not th.hidden and th.launcher_alive]
        if not popups and math.hypot(start[0] - plan.start[0], start[1] - plan.start[1]) < 3000.0:
            return list(plan.path)
        grid = plan.grid
        grid.reset_extra()
        for th in popups:
            x, y = (th.estimate[0], th.estimate[1]) if th.estimate is not None else (th.x, th.y)
            grid.mark_circle(x, y, th.engagement * IR_FACTOR.get(a.model, 1.0) * 1.15, base=False)
        path = grid.plan(start, plan.goal, plan.weight)
        grid.reset_extra()
        if popups:
            self._replans += 1
            if announce:
                self._event('replan', f'침투 경로 재계획 — {_names(sorted({th.label for th in popups}))} 회피')
        return path

    def _red_fighters(self) -> None:
        t = self.sim_time
        if not self._has_red_air:
            return
        blue = [a for a in self._fleet if a.side == 'blue' and a.state in ('flying', 'rtb')]
        for b in self._fleet:
            if b.side != 'red' or b.state != 'flying' or b.sensors.get('airRadarM', 0.0) <= 0.0:
                continue
            m = b.mover
            fov = float(b.sensors.get('radarFovDeg', 60.0))
            heading = math.degrees(m.heading)
            seen = {}
            for a in blue:
                am = a.mover
                distance = math.sqrt((am.x - m.x) ** 2 + (am.y - m.y) ** 2 + (am.z - m.z) ** 2)
                if distance > b.sensors['airRadarM'] * a.k_rcs:
                    continue
                if ew.angle_diff_deg(math.degrees(bearing(m.x, m.y, am.x, am.y)), heading) > fov:
                    continue
                seen[a.id] = b.tracks.get(a.id, 0.0) + 1.0
                a.tracked = True
            b.tracks = seen
            missiles = b.weapons.get('AAM-R', 0)
            if missiles > 0 and t >= b.next_fire_t:
                engaged = {s.target for s in self.shots if s.state == 'flying' and s.shooter == b.id}
                candidates = []
                for name, seconds in seen.items():
                    if seconds < RED_FIGHTER_FIRE_AFTER_S or name in engaged:
                        continue
                    am = self.aircraft[name].mover
                    distance = math.sqrt((am.x - m.x) ** 2 + (am.y - m.y) ** 2 + (am.z - m.z) ** 2)
                    if distance <= RED_FIGHTER_LAUNCH_M:
                        candidates.append((distance, name))
                if candidates:
                    target = self.aircraft[min(candidates)[1]]
                    tm = target.mover
                    self._serial += 1
                    shot = Shot(f'shot-{self._serial}', self._serial, self._weapon('AAM-R'), b.id, target.id, 'aircraft',
                                m.x, m.y, m.z, bearing(m.x, m.y, tm.x, tm.y), 0.0, t, (tm.x, tm.y, tm.z))
                    shot.effect = 'aircraft'
                    self.shots.append(shot)
                    b.weapons['AAM-R'] = missiles - 1
                    b.next_fire_t = t + RED_FIGHTER_RELOAD_S
                    self._event('launch', f'{b.callsign} 공대공 미사일 발사 → {target.callsign}')
            # A red fighter flies its attack run to the end and then turns for home.
            if b.order.kind == 'route' and b.order.arrived:
                b.order = self._make_order(b, {'do': 'rtb', 'task': '이탈'})

    def _blue_sensors(self) -> None:
        blue = [a for a in self._fleet if a.side == 'blue' and a.state in ('flying', 'rtb')]
        self._direction_finding(blue)
        self._eo_search(blue)
        if self._has_red_air:
            self._air_tracks(blue)
        self._bda_checks()

    def _direction_finding(self, blue: list) -> None:
        t = self.sim_time
        df = self.params['df']
        sigma = math.radians(float(df['sigmaDeg']))
        drones = [a for a in blue if a.sensors.get('dfRangeM', 0.0) > 0.0]
        self.bearings = []
        for th in self.threats.values():
            if th.fix is None:
                continue
            added = False
            if th.radar_alive and th.emitting:
                for a in drones:
                    m = a.mover
                    if math.hypot(m.x - th.x, m.y - th.y) > a.sensors['dfRangeM']:
                        continue
                    if th.table is not None and not th.table.visible(m.x, m.y, m.z):
                        continue
                    measured = math.atan2(th.x - m.x, th.y - m.y) + self._rng_df.gauss(0.0, sigma)
                    error, ex, ey = self._nav_error(a)
                    bx, by = m.x + ex, m.y + ey
                    th.fix.add(t, a.id, bx, by, measured, error)
                    self.bearings.append((a.id, th.id, math.degrees(measured) % 360.0, bx, by))
                    added = True
            if not added:
                continue  # no new bearings: the last fix stands (a quiet radar is not re-fitted)
            first = th.fix.first_error_m is None
            if th.fix.solve(t, min_span_s=float(df['minSpanS'])):
                fix = th.fix
                if th.source in (None, 'df') or th.estimate is None or fix.error_m < th.estimate[2]:
                    th.estimate = (fix.x, fix.y, fix.error_m, self.height_xy(fix.x, fix.y))
                    th.source = 'df'
                if first:
                    self._event('locate', f'{th.label} 레이더 방향 탐지 — 첫 위치 추정 오차 {fix.error_m:.0f} m')
                if not th.located and fix.error_m <= float(df['locatedBelowM']):
                    th.located = True
                    self._event('locate', f'{th.label} 레이더 위치 확인 — 오차 {fix.error_m:.0f} m')

    def _eo_search(self, blue: list) -> None:
        t = self.sim_time
        dwell_s = float(self.params['eoDwellS'])
        observers = [a for a in blue if a.sensors.get('eoRangeM', 0.0) > 0.0]
        for target in self.targets.values():
            if not target.alive or t < target.concealed_until:
                continue
            moving = target.path is not None
            if (target.found or target.known) and not moving and target.estimate is not None \
                    and target.estimate[2] <= 2.0 * SENSOR_ERROR_M * math.sqrt(2.0) * 1.5:
                continue  # a fixed target already known about as well as a sensor can tell
            best, best_d = None, math.inf
            tz = target.z + 3.0
            cued = target.found or target.known
            for a in observers:
                m = a.mover
                distance = math.sqrt((m.x - target.x) ** 2 + (m.y - target.y) ** 2 + (m.z - tz) ** 2)
                if distance > a.sensors['eoRangeM' if cued else 'eoSearchM'] or distance >= best_d:
                    continue
                if moving:
                    visible = line_of_sight(self.height_xy, target.x, target.y, tz, m.x, m.y, m.z)
                else:
                    visible = target.table.visible(m.x, m.y, m.z) if target.table is not None else True
                if visible:
                    best, best_d = a, distance
            if best is None:
                if not target.found:
                    target.dwell = 0.0
                continue
            if not target.found and not target.known:
                target.dwell += 1.0
                if target.dwell < dwell_s:
                    continue
                target.found = True
                self._event('detect', f'{best.callsign} {target.label} 발견')
            sighting = self._sighting(best, target.x, target.y, target.z)
            if moving or target.estimate is None or sighting[2] < target.estimate[2] - 0.5:
                if not moving and target.estimate is not None and target.estimate[2] > 2.0 * sighting[2]:
                    self._event('locate', f'{best.callsign} {target.label} 위치 정밀 확인 — 오차 {sighting[2]:.0f} m')
                target.estimate = sighting
            target.seen_t, target.tracker = t, best.id
        for th in self.threats.values():
            # A site is looked at once something cued the sensor to it (a fix, a launch, a brief).
            if th.hidden or not th.launcher_alive or th.estimate is None:
                continue
            best, best_d = None, math.inf
            for a in observers:
                m = a.mover
                distance = math.sqrt((m.x - th.x) ** 2 + (m.y - th.y) ** 2 + (m.z - th.z) ** 2)
                if distance > a.sensors['eoRangeM'] or distance >= best_d:
                    continue
                if th.table is not None and not th.table.visible(m.x, m.y, m.z):
                    continue
                best, best_d = a, distance
            if best is None:
                th.eo_dwell = 0.0
                continue
            th.eo_dwell += 1.0
            if th.eo_dwell < dwell_s:
                continue
            sighting = self._sighting(best, th.x, th.y, th.z)
            # A site does not move: a sighting only replaces a fix it improves on.
            if th.estimate is None or sighting[2] < th.estimate[2] - 0.5:
                if th.source != 'eo':
                    self._event('locate', f'{best.callsign} {th.label} 위치 정밀 확인 — 오차 {sighting[2]:.0f} m')
                th.estimate, th.source = sighting, 'eo'
                th.located = True

    def _sighting(self, a: _Aircraft, x: float, y: float, z: float) -> tuple:
        """Where an EO/IR sensor puts a ground object: off by the observer's own navigation error
        and the sensor's error; the error radius is 2·DRMS of the two."""
        error, ex, ey = self._nav_error(a)
        sx, sy = self._rng_eo.gauss(0.0, SENSOR_ERROR_M), self._rng_eo.gauss(0.0, SENSOR_ERROR_M)
        return x + ex + sx, y + ey + sy, 2.0 * math.hypot(error, SENSOR_ERROR_M * math.sqrt(2.0)), z

    def _air_tracks(self, blue: list) -> None:
        radar = self.params['radar']
        bw, sl = float(radar['beamwidthDeg']), float(radar['sidelobeDb'])
        sensors = [a for a in blue if a.sensors.get('airRadarM', 0.0) > 0.0]
        for r in self._fleet:
            if r.side != 'red':
                continue
            was = r.tracked
            r.tracked = False
            r.tracked_by = None
            if r.state not in ('flying', 'rtb'):
                continue
            rm = r.mover
            for a in sensors:
                m = a.mover
                dx, dy = rm.x - m.x, rm.y - m.y
                distance = math.sqrt(dx * dx + dy * dy + (rm.z - m.z) ** 2)
                reach = a.sensors['airRadarM'] * r.k_rcs
                if distance > reach:
                    continue
                direction = math.degrees(math.atan2(dx, dy)) % 360.0
                if ew.angle_diff_deg(direction, math.degrees(m.heading)) > float(a.sensors.get('radarFovDeg', 60.0)):
                    continue
                if a.radar_jams and distance > ew.range_toward(reach, a.radar_jams, direction, bw, sl):
                    continue
                r.tracked, r.tracked_by = True, a.id
                break
            if r.tracked and not was and r.id not in self._announced_air:
                self._announced_air.add(r.id)
                spj = any(j.carrier == r.id and j.on for j in self.jammers.values())
                note = f' (재밍 돌파 {distance / 1000:.0f} km)' if spj else f' ({distance / 1000:.0f} km)'
                self._event('detect', f'{self.aircraft[r.tracked_by].callsign} {r.callsign} 탐지{note}')

    def _bda_checks(self) -> None:
        dwell_s = float(self.params['bdaDwellS'])
        for task in self.tasks.values():
            if task.state not in ('approved', 'active') or task.assignee is None:
                continue
            a = self.aircraft[task.assignee]
            if a.state != 'flying' or self._delegation_over(a):
                continue
            pick = next(((index, step) for index, step in enumerate(task.steps)
                         if task.step_state[index] == 'pending' and 'bda' in step), None)
            if pick is None:
                continue
            first_pending = next(index for index, state in enumerate(task.step_state) if state == 'pending')
            index, step = pick
            if index != first_pending:
                continue
            kind, obj = self._objective(step)
            m = a.mover
            distance = math.sqrt((m.x - obj.x) ** 2 + (m.y - obj.y) ** 2 + (m.z - obj.z) ** 2)
            reach = max(a.sensors.get('eoRangeM', 0.0), 2500.0)
            if distance > reach:
                continue
            table = obj.table
            if table is not None and not table.visible(m.x, m.y, m.z):
                continue
            task.dwell += 1.0
            if task.dwell < dwell_s:
                continue
            task.dwell = 0.0
            if kind == 'threat':
                destroyed = not obj.launcher_alive
                obj.bda = 'destroyed' if destroyed else ('suppressed' if obj.r0 is not None and not obj.radar_alive else 'intact')
                text = {'destroyed': '파괴 확인', 'suppressed': '레이더 무력화 확인', 'intact': '기능 유지 — 재타격 필요'}[obj.bda]
            else:
                obj.bda = 'destroyed' if not obj.alive else 'intact'
                text = '파괴 확인' if not obj.alive else '기능 유지 — 재타격 필요'
            task.step_state[index] = 'done'
            task.state = 'active'
            self._event('bda', f'{obj.label} {text} ({a.callsign})')
            self._task_progress(task)

    def _exposure_tick(self) -> None:
        plan_id = self.params['featured'].get('plan')
        plan = self._plans.get(plan_id) if plan_id else None
        if plan is None:
            return
        for a in self._fleet:
            o = a.saved_order if a.suspended else a.order
            if o is None or o.kind != 'ingress' or o.follower or o.plan != plan_id or o.arrived or a.state != 'flying':
                continue
            m = a.mover
            for table, reach in plan.sites:
                th = next((x for x in self.threats.values() if x.table is table), None)
                if th is not None and not (th.radar_alive and th.launcher_alive):
                    continue
                if math.hypot(m.x - table.x, m.y - table.y) <= reach and table.visible(m.x, m.y, m.z):
                    self._exposure_flown += 1.0
                    break
            break

    def _move_target(self, target: _Target, dt: float) -> None:
        t = self.sim_time
        if not target.alive or t < target.depart_t or t < target.hold_until or target.segment + 1 >= len(target.path):
            return
        nx, ny = target.path[target.segment + 1]
        dx, dy = nx - target.x, ny - target.y
        distance = math.hypot(dx, dy)
        travel = target.speed * dt
        if distance <= travel:
            target.x, target.y = nx, ny
            target.segment += 1
            hold = target.stops.get(target.segment)
            if hold:
                target.hold_until = t + hold
                text = target.stop_events.get(target.segment)
                if text:
                    self._event('threat', text)
            if target.segment + 1 < len(target.path):
                px, py = target.path[target.segment + 1]
                target.heading = bearing(target.x, target.y, px, py)
            target.z = self.height_xy(target.x, target.y)
            return
        target.x += dx / distance * travel
        target.y += dy / distance * travel
        target.heading = math.atan2(dx, dy) % (2.0 * math.pi)
        if self.step_count % SLOW_STEPS == 0:
            target.z = self.height_xy(target.x, target.y)

    def _targets_fire(self) -> None:
        t = self.sim_time
        for target in self.targets.values():
            if target.fires_every is None or not target.alive or t < target.next_fire_t:
                continue
            target.next_fire_t = t + target.fires_every
            if target.found or target.known:
                self._event('threat', f'{target.label} 사격 재개')
                continue
            target.found = True
            error = target.reveal_error
            angle = self._rng_eo.uniform(0.0, 2.0 * math.pi)
            ex, ey = target.x + error * 0.5 * math.sin(angle), target.y + error * 0.5 * math.cos(angle)
            target.estimate = (ex, ey, error, target.z)
            self._event('detect', f'{target.label} 사격 — 대포병 레이더로 위치 확인')

    # ----------------------------------------------------------------- events and snapshot

    def _event(self, kind: str, text: str) -> None:
        entry = {'t': round(self.sim_time, 1), 'kind': kind, 'text': text}
        self.events.append(entry)
        self.event_log.append(entry)

    def _latlon(self, x: float, y: float) -> tuple[float, float]:
        lon, lat = self.geo.xy_to_lonlat(x, y)
        return lat, lon

    def _target_state(self, target: _Target) -> str:
        if not target.alive:
            return 'destroyed'
        if any(task.state in ('assigned', 'approved', 'active') and any(step.get('target') == target.id for step in task.steps)
               for task in self.tasks.values()):
            return 'assigned'
        if target.found or target.known:
            return 'found'
        return 'unknown'

    def _target_assignee(self, name: str) -> str | None:
        for task in self.tasks.values():
            if task.state in ('assigned', 'approved', 'active') and task.assignee and any(
                    step.get('target') == name or step.get('threat') == name for step in task.steps if 'bda' not in step):
                return task.assignee
        return None

    def _task_text(self, a: _Aircraft) -> str:
        if a.state == 'lost':
            return '격추됨'
        if a.state == 'done':
            return '임무 완료'
        o = a.order
        text = o.text
        if o.kind == 'tasks':
            pick = self._peek_step(a)
            if pick is not None:
                task, index = pick
                step = task.steps[index]
                if 'bda' in step:
                    text = f'전과 확인 — {self._objective_label(*self._objective(step))}'
                elif 'air' in step:
                    text = task.name
                else:
                    code = self._weapon_for(a, step)
                    text = f'{self._objective_label(*self._objective(step), step)} 공격' + (f' ({WEAPONS[code]["name"]})' if code else '')
            elif self._unfinished(a):
                mine = [self.tasks[name] for name in a.tasks if self.tasks[name].assignee == a.id]
                if self._awaiting_results(a):
                    text = '이탈 — 결과 확인'
                elif any(task.state in ('approved', 'active') and not self._ready(task) for task in mine):
                    text = '선행 임무 완료 대기'
                else:
                    text = '승인 대기'
            elif o.sub is not None:
                text = o.sub.text
        if a.side == 'blue' and not a.manned and a.link_state == 'lost' and not a.suspended:
            text = f'{text} (위임 권한)'
        return text

    def _aircraft_row(self, a: _Aircraft) -> dict:
        m = a.mover
        lat, lon = self._latlon(m.x, m.y)
        blue_unmanned = a.side == 'blue' and not a.manned
        if a.side == 'blue':
            error = self._nav_error(a)[0] if a.state not in ('lost', 'done') else ew.INS_BASE_ERROR_M
            gnss = {'state': 'jammed' if a.gnss_jammed and a.state not in ('lost', 'done') else 'ok', 'errorM': round(error, 1)}
        else:
            gnss = {'state': 'ok', 'errorM': ew.INS_BASE_ERROR_M}
        link = None
        if blue_unmanned:
            link = {'quality': round(a.link_quality if a.link_quality is not None else 0.0, 2), 'state': a.link_state or 'lost'}
        radar = None
        if a.radar_coverage is not None and a.side == 'blue' and a.state in ('flying', 'rtb'):
            radar = {'on': True, 'rangeM': a.sensors.get('airRadarM'), 'coverage': [list(row) for row in a.radar_coverage]}
        return {
            'id': a.id, 'callsign': a.callsign, 'role': a.role, 'side': a.side, 'model': a.model,
            'latitude': round(lat, 7), 'longitude': round(lon, 7), 'altitude': round(m.z, 1),
            'heading': round(math.degrees(m.heading) % 360.0, 1), 'pitch': round(math.degrees(m.gamma), 1),
            'roll': round(math.degrees(m.roll), 1), 'speed': round(m.speed, 1),
            'state': a.state, 'task': self._task_text(a), 'link': link, 'gnss': gnss,
            'weapons': {WEAPONS[code]['name']: int(count) for code, count in a.weapons.items()},
            'leaderID': a.leader if blue_unmanned else None, 'tracked': bool(a.tracked), 'radar': radar,
        }

    def _threat_row(self, th: _Threat) -> dict:
        lat, lon = self._latlon(th.x, th.y)
        estimate = None
        if th.estimate is not None and (th.located or th.fix is not None and th.fix.first_error_m is not None):
            elat, elon = self._latlon(th.estimate[0], th.estimate[1])
            estimate = {'latitude': round(elat, 7), 'longitude': round(elon, 7), 'errorM': round(th.estimate[2], 1),
                        'altitude': round(th.estimate[3], 1)}
        radar = None
        if th.r0 is not None:
            on = th.radar_alive and th.emitting and th.launcher_alive
            radar = {'on': on, 'rangeM': th.r0, 'coverage': [list(row) for row in th.coverage] if on else []}
        return {
            'id': th.id, 'type': th.type, 'name': th.name, 'latitude': round(lat, 7), 'longitude': round(lon, 7),
            'altitude': round(th.z, 1), 'state': th.state, 'estimate': estimate, 'radar': radar,
            'engagementRangeM': th.engagement, 'missiles': th.missiles, 'bda': th.bda, 'hidden': th.hidden,
            'visual': th.visual,
        }

    def _target_row(self, target: _Target) -> dict:
        lat, lon = self._latlon(target.x, target.y)
        estimate = None
        if target.estimate is not None and (target.found or target.known):
            elat, elon = self._latlon(target.estimate[0], target.estimate[1])
            estimate = {'latitude': round(elat, 7), 'longitude': round(elon, 7), 'errorM': round(target.estimate[2], 1),
                        'altitude': round(target.estimate[3], 1)}
        return {
            'id': target.id, 'type': target.type, 'name': target.name, 'latitude': round(lat, 7), 'longitude': round(lon, 7),
            'altitude': round(target.z, 1), 'state': self._target_state(target), 'assignedTo': self._target_assignee(target.id),
            'estimate': estimate, 'bda': target.bda, 'moving': target.path is not None and target.alive
            and self.sim_time >= target.depart_t and self.sim_time >= target.hold_until and target.segment + 1 < len(target.path),
            'heading': round(math.degrees(target.heading) % 360.0, 1), 'visual': target.visual,
        }

    def _jammer_row(self, j: _Jammer) -> dict:
        lat, lon = self._latlon(j.x, j.y)
        row = {'id': j.id, 'side': j.side, 'kind': j.kind, 'latitude': round(lat, 7), 'longitude': round(lon, 7),
               'altitude': round(j.z, 1), 'on': bool(j.on)}
        if j.target:
            row['targetID'] = j.target
        if j.pointing is not None:
            row['bearingDeg'] = round(j.pointing % 360.0, 1)
        if j.beamwidth:
            row['beamwidthDeg'] = float(j.beamwidth)
        if j.radius is not None and math.isfinite(j.radius):
            row['radiusM'] = round(j.radius, 1)
        if j.carrier:
            row['carrier'] = j.carrier
        if j.site:
            row['site'] = j.site
        if j.visual:
            row['visual'] = j.visual
        return row

    def _shot_row(self, shot: Shot) -> dict:
        lat, lon = self._latlon(shot.x, shot.y)
        return {'id': shot.id, 'from': shot.shooter, 'to': shot.target, 'kind': shot.weapon.code,
                'name': WEAPONS[shot.weapon.code]['name'], 'latitude': round(lat, 7), 'longitude': round(lon, 7),
                'altitude': round(shot.z, 1), 'heading': round(math.degrees(shot.heading), 1),
                'pitch': round(math.degrees(shot.pitch), 1), 'state': shot.state}

    def _metrics(self) -> dict:
        featured = self.params['featured']
        geoloc = {'start': None, 'now': None}
        th = self.threats.get(featured.get('df') or '')
        if th is not None and th.fix is not None and th.fix.first_error_m is not None:
            geoloc = {'start': round(th.fix.first_error_m), 'now': round(th.fix.error_m)}
        detect = {'clear': None, 'jammed': None}
        name = featured.get('radar') or ''
        if name in self.threats and self.threats[name].r0 is not None:
            radar = self.threats[name]
            jammed = radar.jammed_m if radar.jammed_m is not None else radar.r0
            detect = {'clear': round(radar.r0 / 1000.0, 1), 'jammed': round(jammed / 1000.0, 1)}
        elif name in self.aircraft:
            # An airborne radar against self-protection jammers: jammed is the burn-through range
            # (where the jamming target is first seen), the range that matters in that regime.
            a = self.aircraft[name]
            reach = a.sensors.get('airRadarM', 0.0)
            burn = [ew.self_protection_burn_through_m(reach * self.aircraft[j.carrier].k_rcs, j.jnr_ref, j.ref_range)
                    for j in self.jammers.values() if j.kind == 'radar' and j.side == 'red' and j.carrier in self.aircraft]
            jammed = min(burn) if burn else reach
            detect = {'clear': round(reach / 1000.0, 1), 'jammed': round(jammed / 1000.0, 1)}
        exposure = {'straight': None, 'masked': None, 'flown': None}
        plan = self._plans.get(featured.get('plan') or '')
        if plan is not None:
            exposure = {'straight': round(plan.straight_s, 1), 'masked': round(plan.masked_s, 1), 'flown': round(self._exposure_flown, 1)}
        objectives = set()
        for task in self.tasks.values():
            if task.hidden or task.kind == 'bda':
                continue
            for step in task.steps:
                for key in ('threat', 'target'):
                    if step.get(key):
                        objectives.add((key, step[key]))
                for air in _as_list(step.get('air')):
                    objectives.add(('air', air))
        destroyed = 0
        for key, value in objectives:
            if key == 'threat':
                destroyed += not self.threats[value].launcher_alive
            elif key == 'target':
                destroyed += not self.targets[value].alive
            else:
                destroyed += self.aircraft[value].state == 'lost'
        main = self._main_auction()
        return {
            'geolocErrorM': geoloc, 'detectRangeKm': detect,
            'auctionRounds': main.round_count if main else 0, 'auctions': len(self.auctions),
            'exposureS': exposure, 'targetsDestroyed': destroyed, 'targetsTotal': len(objectives),
            'linkLossS': round(self._longest_outage_s, 1), 'linkLossTotalS': round(self._link_loss_s, 1),
            'lossesBlue': sum(1 for a in self._fleet if a.side == 'blue' and a.state == 'lost'),
            'lossesRed': sum(1 for a in self._fleet if a.side == 'red' and a.state == 'lost'),
            'replans': self._replans,
        }

    def _main_auction(self):
        """The allocation the metrics quote: the scenario's featured auction, else its first planned one."""
        name = self.params['featured'].get('auction')
        for auction in self.auctions:
            if auction.id == name:
                return auction
        return next((auction for auction in self.auctions if auction.reason == 'plan'), None)

    def snapshot(self) -> dict:
        """The run now, as fresh JSON-ready dicts (see the module docstring and the contract)."""
        if self._doc is None:
            return {'simTimeS': 0.0, 'finished': False, 'scenario': None, 'phase': None, 'phases': [], 'aircraft': [],
                    'threats': [], 'jammers': [], 'targets': [], 'shots': [], 'bearings': [], 'events': [], 'metrics': {},
                    'tasks': [], 'approvals': [], 'auction': None}
        machine = self.machine
        active = machine.active if not self._finished else None
        phase = None
        if active is not None:
            phase = {'index': machine.index, 'id': active.id, 'name': active.name, 'detail': active.detail}
        bearings = []
        for observer, threat, degrees, bx, by in self.bearings:
            lat, lon = self._latlon(bx, by)
            bearings.append({'from': observer, 'threat': threat, 'bearingDeg': round(degrees, 2),
                             'latitude': round(lat, 7), 'longitude': round(lon, 7)})
        last = self.auctions[-1] if self.auctions else None
        auction = None
        if last is not None:
            auction = {
                'id': last.id, 'reason': last.reason, 't': round(last.t, 1), 'approver': last.approver,
                'rounds': [{'number': rnd.number,
                            'bids': [{'bidder': bid.bidder, 'task': bid.task, 'cost': round(bid.cost, 1)} for bid in rnd.bids],
                            'awards': {task: bid.bidder for task, bid in rnd.awards.items()},
                            'conflicts': sorted(rnd.conflicts)} for rnd in last.rounds],
                'unassigned': list(last.unassigned),
            }
        return {
            'simTimeS': round(self.sim_time, 1),
            'finished': bool(self._finished),
            'scenario': {'id': self._doc['id'], 'title': self._doc['title'], 'summary': self._doc.get('summary', '')},
            'phase': phase,
            'phases': machine.rows(),
            'aircraft': [self._aircraft_row(a) for a in self._fleet],
            'threats': [self._threat_row(th) for th in self.threats.values()],
            'jammers': [self._jammer_row(j) for j in self.jammers.values()],
            'targets': [self._target_row(target) for target in self.targets.values()],
            'shots': [self._shot_row(shot) for shot in self.shots],
            'bearings': bearings,
            'events': [dict(entry) for entry in self.events],
            'metrics': self._metrics(),
            'tasks': [{'id': task.id, 'name': task.name, 'kind': task.kind, 'state': task.state, 'assignedTo': task.assignee}
                      for task in self.tasks.values() if not task.hidden],
            'approvals': [{'id': ap.id, 'task': ap.task, 'aircraft': ap.aircraft, 'approver': ap.approver, 'state': ap.state,
                           'requestedS': round(ap.requested, 1), 'dueS': round(ap.due, 1),
                           'approvedS': _round(ap.approved_t)} for ap in self.approvals],
            'auction': auction,
        }
