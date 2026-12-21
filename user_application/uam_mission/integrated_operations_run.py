"""Isolated, operator-clocked native rehearsal of an integrated operations plan."""

from copy import deepcopy
from dataclasses import dataclass, field
from pathlib import Path
import threading
import time
import uuid

from data.python.aerodt.data.run_logger import RunLogger
from digital_twin.contracts import flight_weather
from digital_twin.model_library import vehicle_flight_models
from digital_twin.simulation import decision_policy
from digital_twin.simulation.scenario_engine import ScenarioEngine
from user_application.uam_mission.ground_control import VertiportGroundControl
from user_application.uam_mission.vertiport_operator import VertiportOperators


NATIVE_ENGINE = 'native-fastphysics-simpleflight'
SPEEDS = (1, 2, 4, 6, 8, 10)
MAX_FLIGHTS = 1000
MAX_AIRCRAFT = 160
MAX_ADVANCE_S = 12

_AIRCRAFT_FIELDS = (
    'aircraft_id', 'flight_id', 'latitude_deg', 'longitude_deg', 'altitude_m',
    'heading_deg', 'pitch_deg', 'roll_deg', 'speed_mps', 'climb_mps', 'phase',
    'airborne', 'engine', 'asset_id', 'flight_model', 'origin', 'destination',
    'pilot_failed', 'velocity_ned_mps', 'tilt_deg', 'battery_pct',
    'flight_mode', 'flight_mode_label', 'rotor_radps', 'control_surface_deg',
    'actuator_observation',
)


@dataclass
class _Run:
    run_id: str
    engine: ScenarioEngine
    log: RunLogger | None
    rulebook_name: str
    rule_application: dict
    last_seen: float
    state: str = 'ready'
    speed: int = 1
    last_tick: float | None = None
    substep_s: float = 0.
    problem: str = ''
    native_started: bool = False
    lock: threading.Lock = field(default_factory=threading.Lock)

    def record(self, event, message, **extra):
        if self.log:
            self.log.log(event, message, data={'time_s': self.engine.time_s, **extra})

    def snapshot(self):
        summary = self.engine.summary()
        aircraft = []
        for state in self.engine.states():
            row = {key: state[key] for key in _AIRCRAFT_FIELDS}
            row['instruction'] = deepcopy(state.get('instruction') or {})
            row.update(id=row['aircraft_id'], latitude=row['latitude_deg'],
                       longitude=row['longitude_deg'], heading=row['heading_deg'],
                       state=row['phase'])
            aircraft.append(row)
        return {
            'run_id': self.run_id, 'status': self.state, 'problem': self.problem,
            'time_s': self.engine.time_s, 'clock': summary['clock'], 'speed': self.speed, 'speeds': SPEEDS,
            'start_s': self.engine.opens_s, 'end_s': self.engine.closes_s,
            'window': {'start_s': self.engine.opens_s, 'end_s': self.engine.closes_s},
            'aircraft': aircraft, 'summary': summary, 'rulebook_name': self.rulebook_name,
            'rule_application': dict(self.rule_application),
            **flight_weather.fields(getattr(self.engine.pilots, 'flight_weather', None)),
        }

    def tick(self, now):
        if self.state != 'playing':
            return
        elapsed = max(0, now - self.last_tick) * self.speed
        self.last_tick = now
        if elapsed <= 0:
            return
        try:
            target = self.engine.time_s + self.substep_s + min(elapsed, MAX_ADVANCE_S)
            self.substep_s = self.engine.advance_playback(target)
        except (RuntimeError, ValueError, OSError) as error:
            self.fail(str(error))
            return
        if any(a.failed for a in self.engine.aircraft.values()):
            self.fail(self.engine.problems[-1] if self.engine.problems else '기체 동역학 실행 오류')
        elif self.engine.time_s >= self.engine.closes_s and all(
            a.finished and a.energy.charge_state not in ('connecting', 'charging')
            for a in self.engine.aircraft.values()
        ):
            self.state = 'finished'
            self.last_tick = None
            self.record('finished', '운항 완료', summary=self.engine.summary())
        if not self.native_started:
            first = next((a for a in self.engine.aircraft.values() if a.pilot_active and a.airborne), None)
            if first is not None:
                self.native_started = True
                self.record('native_airborne', '첫 네이티브 비행 상태',
                            aircraft_id=first.aircraft_id, phase=first.phase, altitude_m=first.altitude)

    def fail(self, message):
        self.state, self.problem, self.last_tick = 'error', message, None
        self.record('error', message)

    def close(self):
        if self.state == 'closed':
            return
        previous = self.state
        self.state, self.last_tick = 'closed', None
        try:
            self.engine.close()
        finally:
            if self.log:
                self.log.finish('failed' if previous == 'error' else
                                'finished' if previous == 'finished' else 'closed', self.problem or None)


class OperationsRunner:
    """Own a bounded set of rehearsals and their clocks, separate from the live dashboard.

    `pilots_factory(policy)` builds the existing ScenarioPilots for this run.
    A client polling a playing run drives it in bounded wall-clock increments.
    """

    speeds = SPEEDS
    max_flights = MAX_FLIGHTS
    max_aircraft = MAX_AIRCRAFT

    def __init__(self, pilots_factory, *, elevation=None, policy=None, profile=None,
                 workspace=None, now=time.monotonic, max_runs=4, idle_s=1800, obstacles_for=None):
        self._pilots_factory = pilots_factory
        self._obstacles_for = obstacles_for
        self._elevation, self._policy, self._profile = elevation, policy, profile
        self._workspace = Path(workspace) if workspace is not None else None
        self._now, self._max_runs, self._idle_s = now, max_runs, idle_s
        self._runs = {}
        self._preparing = 0
        self._closed = False
        self._lock = threading.Lock()

    def _reap(self, now):
        expired = []
        with self._lock:
            for identifier, run in tuple(self._runs.items()):
                if now - run.last_seen >= self._idle_s:
                    expired.append(self._runs.pop(identifier))
        for run in expired:
            with run.lock:
                run.close()

    def start(self, plan):
        self._reap(self._now())
        with self._lock:
            if self._closed or len(self._runs) + self._preparing >= self._max_runs:
                raise RuntimeError('가상 통합 운용 실행 공간이 가득 찼습니다. 기존 실행을 닫고 다시 시도하세요.')
            self._preparing += 1
        try:
            return self._prepare(plan)
        finally:
            with self._lock:
                self._preparing -= 1

    def _prepare(self, plan):
        if not plan.get('schedule') or not plan['schedule'].get('flights'):
            raise ValueError('실행할 수 있는 비행계획이 없습니다')
        schedule = deepcopy(plan['schedule'])
        flights = schedule['flights']
        if len(flights) > MAX_FLIGHTS or len(schedule['aircraft']) > MAX_AIRCRAFT:
            raise ValueError(f'한 실행에 {MAX_FLIGHTS:,}편과 {MAX_AIRCRAFT}대까지 준비할 수 있습니다')
        if schedule.get('problems'):
            raise ValueError(f"비행계획 오류: {schedule['problems'][0]}")
        if any(not row.get('resolved') or not row.get('route_path') for row in flights):
            raise ValueError('누락 또는 오류가 있는 비행계획은 동역학 실행 전에 수정해야 합니다')

        vertiports = deepcopy(plan['scenario_vertiports'])
        network = deepcopy(plan['scenario_network'])
        policy = decision_policy.validate(self._policy() if callable(self._policy) else self._policy)
        pilots = self._pilots_factory(policy)
        engine = log = None
        try:
            if getattr(pilots, 'mode', None) != NATIVE_ENGINE:
                raise RuntimeError('FastPhysics / SimpleFlight 네이티브 실행기가 필요합니다')
            assets = {row.get('asset_id') for row in flights}
            weather = flight_weather.normalize(plan.get("flight_weather"))
            if weather is not None:
                pilots.set_departure_weather(weather, assets)
            for asset in assets:
                model = vehicle_flight_models.for_aircraft(asset)
                pilots.library.for_model(model.id)
            engine = ScenarioEngine(schedule, vertiports=vertiports, network=network,
                                    obstacles=self._obstacles_for(vertiports) if self._obstacles_for else None,
                                    elevation=self._elevation, profile=self._profile, policy=policy, pilots=pilots,
                                    ground_control=VertiportGroundControl(), vertiport_operators=VertiportOperators(vertiports))
            schedule = engine.schedule
            flights = schedule['flights']
            if schedule['problems']:
                raise ValueError(schedule['problems'][0])

            rulebook_name = plan.get('rulebook_name') or '기본 규칙'
            rule_application = {'phase': 'planning', 'decision_count': len(plan.get('decisions') or ()),
                                'runtime_separation': 'native_scenario_guards'}
            if self._workspace:
                log = RunLogger(self._workspace, 'integrated_operations',
                                {'schedule_id': schedule['schedule_id'], 'flights': len(flights),
                                 'rulebook_name': rulebook_name, 'rule_application': rule_application,
                                 'flight_engine': NATIVE_ENGINE, **flight_weather.fields(weather)})
            identifier = log.run_id if log else uuid.uuid4().hex
            run = _Run(identifier, engine, log, rulebook_name, rule_application, self._now())
            result = run.snapshot()
            run.record('prepared', '운항 준비', window=result['window'])
            with self._lock:
                if self._closed:
                    raise RuntimeError('가상 통합 운용이 종료되었습니다')
                self._runs[identifier] = run
            return result
        except BaseException as error:
            if engine is not None:
                engine.close()
            elif pilots is not None:
                pilots.close()
            if log is not None:
                log.finish('failed', str(error))
            raise

    def _get(self, identifier, now):
        self._reap(now)
        with self._lock:
            run = self._runs[identifier]
            run.last_seen = now
            return run

    def status(self, identifier):
        run = self._get(identifier, self._now())
        with run.lock:
            if run.state == 'closed':
                raise KeyError(identifier)
            run.tick(self._now())
            return run.snapshot()

    def control(self, identifier, body):
        if not isinstance(body, dict):
            raise ValueError('재생 조작이 올바르지 않습니다')
        action = body.get('action')
        if action not in ('play', 'pause', 'reset', 'speed', 'close'):
            raise ValueError('알 수 없는 재생 조작입니다')
        speed = body.get('speed')
        if action == 'speed' and (type(speed) not in (int, float) or speed not in SPEEDS):
            raise ValueError(f'배속은 {", ".join(map(str, SPEEDS))} 중에 선택하세요')
        run = self._get(identifier, self._now())
        with run.lock:
            if run.state == 'closed':
                raise KeyError(identifier)
            if action in ('pause', 'speed'):
                run.tick(self._now())
            if action == 'play':
                if run.state == 'error':
                    raise ValueError('동역학 오류가 있습니다. 초기화 후 다시 실행하세요')
                if run.state in ('ready', 'paused'):
                    run.state, run.last_tick = 'playing', self._now()
            elif action == 'pause' and run.state == 'playing':
                run.state, run.last_tick = 'paused', None
            elif action == 'speed':
                run.speed = int(speed)
            elif action == 'reset':
                run.engine.reset()
                run.substep_s = 0.
                run.state, run.last_tick, run.problem = 'ready', None, ''
                run.native_started = False
            elif action == 'close':
                with self._lock:
                    self._runs.pop(identifier, None)
                try:
                    run.record('close', '운항 화면 종료')
                finally:
                    run.close()
                return run.snapshot()
            run.record(action, '운항 재생 조작', status=run.state, speed=run.speed)
            return run.snapshot()

    def close(self):
        with self._lock:
            self._closed = True
            runs = tuple(self._runs.values())
            self._runs.clear()
        for run in runs:
            with run.lock:
                run.close()
