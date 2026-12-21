"""An air MUMT scenario: reading the JSON, and the phase machine that walks through it.

A scenario (data/simulation/examples/mumt_air/*.json) is self-contained data: the aircraft, the
threats, jammers and targets, the tasks, the ingress plans to compute at load, the parameters
(radar R0, jamming, datalink, GNSS, INS drift, Pk, approval delay) and the phases. A phase has
a Korean name and detail for the operator, orders for aircraft and actions for the run when
it starts, and an `until` condition with a minimum and maximum duration. The machine moves on
when the condition holds (and minS has passed) or when maxS runs out, so a run always ends.

Points are [latitude, longitude(, altitude m MSL)]. The parts:
- aircraft: id, callsign, role, model, start {latitude, longitude, altitude, heading}, speed,
  weapons {code: count}, leader (a blue UAV's manned lead), home, performance / sensors overrides.
- threats: id, type (SAM-A | SAM-B | SAM-C | SAM-P), a position or a placement {alongPlan, fraction,
  offsetM} (beside a computed ingress plan), emitting, hidden (unknown until it fires), known
  (pre-briefed), radarR0M, engagementRangeM, missiles, fireAfterS, reloadS, popupTask and
  popupAuction {bidders, approver, approvalDelayS}.
- jammers: id, side, kind (radar | datalink | gnss), a carrier aircraft, a site threat or a
  position, on; radar: targetID, beamwidthDeg, jnrRefDb at refRangeM; datalink: jnrRefDb at
  refRangeM; gnss: eirpDbm.
- targets: id, type (TEL | LRA | CP), a position or a path with speedMps, departS, stops {index:
  seconds} and stopEvents; known, concealedUntilS, firesEveryS / firstFireS / revealErrorM.
- tasks: id, name, kind, value, after [tasks], hidden, steps. A step is a strike {weapon, alt,
  threat | target, aim (radar | launcher | site), launchRangeM (or {weapon: m}), popAglM, popupM,
  altM, via, maxAimErrorM}, an intercept {weapon, alt, air: [aircraft], launchRangeM} or a battle
  damage assessment {bda: threat | target, aglM, radiusM}.
- plans: id, from, to, against [threats], model, aglM, speedMps, replanOnPopup (A* at load).

Orders ({"who": [...], "do": ...}): route (points or pointsBy, aglM, speed, then 'done'), orbit
(center or centerBy, radiusM, alt), hold, formation (leader, slot or slots [right, back, up] m),
ingress (plan, trail [right, back], fromFraction/toFraction for one aircraft flying a stretch),
tasks (carry out approved tasks; aglM, wait point, then order), track (target, radiusM, alt), rtb,
cap (two points, widthM: a racetrack). Actions: jammer (id, on), emit (threat, on, text), auction
(id, tasks, bidders, approver, approvalDelayS, execute 'now'), assign (task, to, approver,
approvalDelayS, execute), event (kind, text). The approver 'command' is 상급 지휘소, off board.

Conditions (evaluated by the run; a list means all of them):
    {"after": s}                      time in the phase
    {"arrived": [ids]}                these aircraft finished their route, or are lost
    {"formed": [ids]}                 these aircraft hold their formation slot
    {"located": [threats], "errorM": m}   located with an estimate this good or better
    {"dfErrorM": {threat: m}}         the swarm's direction-finding fix this good or better
    {"jamming": [threats]}            jammed by a blue jammer
    {"approved": [tasks]}             approved (or done)
    {"tasksDone": [tasks]}            finished (done or failed)
    {"threats": [ids], "state": [...]}    every threat in one of these states
    {"targets": [ids], "state": [...]}    every target in one of these states
    {"bda": [ids]}                    battle damage assessed (threats or targets)
    {"found": [targets]}              found by a blue sensor
    {"detected": [aircraft]}          red aircraft tracked by blue sensors (all of them)
    {"anyDetected": [aircraft]}       at least one of them
    {"down": [aircraft]}              lost or gone home (red aircraft no longer a threat)
    {"home": true}                    every blue aircraft still flying is done
    {"any": [conditions]} / {"all": [conditions]}
"""
from __future__ import annotations

import copy
from dataclasses import dataclass, field

from digital_twin.contracts.mumt_air import AIRCRAFT_MODELS, ROLES, TARGET_TYPES, THREAT_TYPES, WEAPONS

CONDITION_KEYS = {
    'after', 'arrived', 'formed', 'located', 'dfErrorM', 'jamming', 'approved', 'tasksDone', 'threats', 'targets', 'bda',
    'found', 'detected', 'anyDetected', 'down', 'home', 'any', 'all',
}
ORDER_KINDS = {'route', 'orbit', 'formation', 'ingress', 'tasks', 'track', 'rtb', 'hold', 'cap'}
ACTION_KINDS = {'jammer', 'auction', 'assign', 'emit', 'event'}


@dataclass
class Phase:
    id: str
    name: str
    detail: str
    orders: list = field(default_factory=list)
    actions: list = field(default_factory=list)
    until: object = None
    min_s: float = 0.0
    max_s: float = 600.0


def _ids(entries, label):
    seen = set()
    for entry in entries:
        identifier = entry.get('id')
        if not isinstance(identifier, str) or not identifier:
            raise ValueError(f'every {label} needs an id')
        if identifier in seen:
            raise ValueError(f'duplicate {label} id {identifier!r}')
        seen.add(identifier)
    return seen


def _as_list(value):
    if value is None:
        return []
    return list(value) if isinstance(value, (list, tuple)) else [value]


def check_condition(condition, path='until') -> None:
    if condition is None:
        return
    if isinstance(condition, list):
        for index, item in enumerate(condition):
            check_condition(item, f'{path}[{index}]')
        return
    if not isinstance(condition, dict) or not condition:
        raise ValueError(f'{path}: a condition is an object')
    unknown = set(condition) - CONDITION_KEYS - {'errorM', 'state'}
    if unknown:
        raise ValueError(f'{path}: unknown condition {sorted(unknown)}')
    for key in ('any', 'all'):
        if key in condition:
            check_condition(list(condition[key]), f'{path}.{key}')


def parse(document: dict) -> dict:
    """A scenario as the run uses it: a deep copy, checked, with defaults filled in.

    Raises ValueError with what is wrong."""
    if not isinstance(document, dict):
        raise ValueError('a scenario is a JSON object')
    scenario = copy.deepcopy(document)
    for key in ('id', 'title', 'aircraft', 'phases'):
        if not scenario.get(key):
            raise ValueError(f'scenario needs {key!r}')
    scenario.setdefault('summary', '')
    scenario.setdefault('parameters', {})
    for key in ('threats', 'jammers', 'targets', 'tasks', 'plans'):
        scenario.setdefault(key, [])
    aircraft_ids = _ids(scenario['aircraft'], 'aircraft')
    threat_ids = _ids(scenario['threats'], 'threat')
    target_ids = _ids(scenario['targets'], 'target')
    _ids(scenario['jammers'], 'jammer')
    task_ids = _ids(scenario['tasks'], 'task')
    plan_ids = _ids(scenario['plans'], 'plan')
    phase_ids = _ids(scenario['phases'], 'phase')
    del phase_ids
    for entry in scenario['aircraft']:
        if entry.get('model') not in AIRCRAFT_MODELS:
            raise ValueError(f"aircraft {entry['id']}: unknown model {entry.get('model')!r}")
        if entry.get('role') not in ROLES:
            raise ValueError(f"aircraft {entry['id']}: unknown role {entry.get('role')!r}")
        entry.setdefault('side', 'red' if entry['role'] == 'bandit' else 'blue')
        entry.setdefault('callsign', entry['id'])
        leader = entry.get('leader')
        if leader is not None and leader not in aircraft_ids:
            raise ValueError(f"aircraft {entry['id']}: unknown leader {leader!r}")
        for code in (entry.get('weapons') or {}):
            if code not in WEAPONS:
                raise ValueError(f"aircraft {entry['id']}: unknown weapon {code!r}")
        start = entry.get('start') or {}
        if 'latitude' not in start or 'longitude' not in start:
            raise ValueError(f"aircraft {entry['id']}: needs a start position")
    for entry in scenario['threats']:
        if entry.get('type') not in THREAT_TYPES:
            raise ValueError(f"threat {entry['id']}: unknown type {entry.get('type')!r}")
        if 'placement' not in entry and ('latitude' not in entry or 'longitude' not in entry):
            raise ValueError(f"threat {entry['id']}: needs a position or a placement")
    for entry in scenario['targets']:
        if entry.get('type') not in TARGET_TYPES:
            raise ValueError(f"target {entry['id']}: unknown type {entry.get('type')!r}")
        if not entry.get('path') and ('latitude' not in entry or 'longitude' not in entry):
            raise ValueError(f"target {entry['id']}: needs a position or a path")
    for entry in scenario['jammers']:
        if entry.get('kind') not in ('radar', 'datalink', 'gnss'):
            raise ValueError(f"jammer {entry['id']}: unknown kind {entry.get('kind')!r}")
        carrier = entry.get('carrier')
        if carrier is not None and carrier not in aircraft_ids:
            raise ValueError(f"jammer {entry['id']}: unknown carrier {carrier!r}")
        site = entry.get('site')
        if site is not None and site not in threat_ids:
            raise ValueError(f"jammer {entry['id']}: unknown site {site!r}")
        if carrier is None and site is None and 'placement' not in entry and 'latitude' not in entry:
            raise ValueError(f"jammer {entry['id']}: needs a carrier, a site, a position or a placement")
    objectives = threat_ids | target_ids | aircraft_ids
    for task in scenario['tasks']:
        task.setdefault('name', task['id'])
        task.setdefault('kind', 'strike')
        if not task.get('steps'):
            raise ValueError(f"task {task['id']}: needs steps")
        for step in task['steps']:
            for key in ('threat', 'target', 'bda'):
                if key in step and step[key] not in objectives:
                    raise ValueError(f"task {task['id']}: unknown {key} {step[key]!r}")
            for name in _as_list(step.get('air')):
                if name not in aircraft_ids:
                    raise ValueError(f"task {task['id']}: unknown aircraft {name!r}")
            for code in [step.get('weapon')] + _as_list(step.get('alt')):
                if code is not None and code not in WEAPONS:
                    raise ValueError(f"task {task['id']}: unknown weapon {code!r}")
    for plan in scenario['plans']:
        for key in ('from', 'to'):
            if key not in plan:
                raise ValueError(f"plan {plan['id']}: needs {key!r}")
        for name in plan.get('against', []):
            if name not in threat_ids:
                raise ValueError(f"plan {plan['id']}: unknown threat {name!r}")
    for entry in scenario['threats'] + scenario['jammers']:
        placement = entry.get('placement')
        if placement and placement.get('alongPlan') not in plan_ids:
            raise ValueError(f"{entry['id']}: placement on unknown plan {placement.get('alongPlan')!r}")
    for phase in scenario['phases']:
        for order in phase.get('orders', []):
            if order.get('do') not in ORDER_KINDS:
                raise ValueError(f"phase {phase['id']}: unknown order {order.get('do')!r}")
            for name in _as_list(order.get('who')):
                if name not in aircraft_ids:
                    raise ValueError(f"phase {phase['id']}: unknown aircraft {name!r}")
            if order['do'] == 'ingress' and order.get('plan') not in plan_ids:
                raise ValueError(f"phase {phase['id']}: unknown plan {order.get('plan')!r}")
        for action in phase.get('actions', []):
            if action.get('act') not in ACTION_KINDS:
                raise ValueError(f"phase {phase['id']}: unknown action {action.get('act')!r}")
            for name in _as_list(action.get('tasks')) + _as_list(action.get('task')):
                if name not in task_ids:
                    raise ValueError(f"phase {phase['id']}: unknown task {name!r}")
        check_condition(phase.get('until'), f"phase {phase['id']}.until")
    return scenario


def phases_of(scenario: dict) -> list[Phase]:
    return [
        Phase(
            id=entry['id'], name=entry.get('name', entry['id']), detail=entry.get('detail', ''),
            orders=list(entry.get('orders', [])), actions=list(entry.get('actions', [])), until=entry.get('until'),
            min_s=float(entry.get('minS', 0.0)), max_s=float(entry.get('maxS', 600.0)),
        )
        for entry in scenario['phases']
    ]


class PhaseMachine:
    """The phases in order: which one is active, when each started and ended."""

    def __init__(self, phases: list[Phase]) -> None:
        self.phases = phases
        self.index = -1
        self.starts: list[float | None] = [None] * len(phases)
        self.ends: list[float | None] = [None] * len(phases)

    @property
    def active(self) -> Phase | None:
        return self.phases[self.index] if 0 <= self.index < len(self.phases) else None

    @property
    def finished(self) -> bool:
        return self.index >= len(self.phases)

    def elapsed(self, t: float) -> float:
        if self.active is None:
            return 0.0
        return float(t) - float(self.starts[self.index])

    def begin(self, t: float) -> Phase | None:
        """Start the first phase."""
        self.index = 0
        self.starts[0] = float(t)
        return self.active

    def due(self, t: float, check) -> bool:
        """Whether the active phase is over: its condition holds after minS, or maxS ran out."""
        phase = self.active
        if phase is None:
            return False
        elapsed = self.elapsed(t)
        if elapsed >= phase.max_s:
            return True
        return elapsed >= phase.min_s and (phase.until is None or check(phase.until))

    def advance(self, t: float) -> Phase | None:
        """End the active phase and start the next; the new phase, or None at the end."""
        if self.active is None:
            return None
        self.ends[self.index] = float(t)
        self.index += 1
        if self.index < len(self.phases):
            self.starts[self.index] = float(t)
        return self.active

    def rows(self) -> list[dict]:
        rows = []
        for index, phase in enumerate(self.phases):
            if index < self.index:
                state = 'done'
            elif index == self.index:
                state = 'active'
            else:
                state = 'pending'
            start, end = self.starts[index], self.ends[index]
            rows.append({
                'id': phase.id, 'name': phase.name, 'state': state,
                'startS': None if start is None else round(start, 1), 'endS': None if end is None else round(end, 1),
            })
        return rows
