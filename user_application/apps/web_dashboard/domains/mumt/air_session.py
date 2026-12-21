"""MUMT · FighterSim in the dashboard process: one fighter–UAV teaming scenario at a time, paced
here. The run owns the state (digital_twin/runtime/mumt_air/run.py); the scenarios are data
(data/simulation/examples/mumt_air/*.json). Steps run on a worker thread, as for the helicopter
run (session.py), and the page reads the last snapshot the worker left.
ADR 20261120_mumt_air_teaming.
"""
import asyncio
import json
import threading
import time
from pathlib import Path

from user_application.apps.web_dashboard.domains.mumt.session import CachedGround

TICK_S = 0.1
SPEEDS = (1, 2, 5, 10, 30)
MAX_STEPS_PER_TICK = 240
MAX_BEHIND_S = 1.0


def _new_run(**options):
    # Imported when the first run is made, so a dashboard without it still starts.
    from digital_twin.runtime.mumt_air.run import AirTeamingRun
    return AirTeamingRun(**options)


class AirTeamingSession:
    """`ground(lat, lon)` is the height above sea level (m) or None; `geoid(lat, lon)` how far the
    map's ellipsoid lies below sea level there, so the page draws heights where the terrain is."""

    def __init__(self, scenarios_directory, *, ground=None, geoid=None, run_factory=_new_run, clock=time.monotonic):
        self.scenarios_directory = Path(scenarios_directory)
        self.ground = CachedGround(ground) if ground is not None else None
        self.geoid, self.geoid_m = geoid, 0.0
        self.run_factory, self.clock = run_factory, clock
        self.run, self.scenario_id, self.latest, self.revision = None, None, None, 0
        self.playing, self.speed = False, 5
        self.debt, self.last_tick, self.task = 0.0, None, None
        self.lock = asyncio.Lock()
        self.state_lock = threading.Lock()

    # ---- what can be carried out
    def _files(self):
        if not self.scenarios_directory.is_dir():
            return {}
        return {path.stem: path for path in sorted(self.scenarios_directory.glob('*.json'))}

    def scenarios(self):
        rows = []
        for scenario_id, path in self._files().items():
            try:
                document = json.loads(path.read_text(encoding='utf-8'))
            except (OSError, ValueError):
                continue
            rows.append({'id': scenario_id, 'title': document.get('title') or scenario_id, 'summary': document.get('summary') or '',
                         'order': document.get('order', 99)})
        rows.sort(key=lambda row: (row['order'], row['id']))
        return {'schema_version': 1, 'scenarios': rows}

    # ---- what is shown
    def _state(self):
        if self.run is None:
            return 'empty'
        if self.run.finished:
            return 'finished'
        if self.playing:
            return 'running'
        return 'paused' if self.run.sim_time_s > 0 else 'ready'

    def status(self):
        snapshot = dict(self.latest or {})
        run = {'state': self._state(), 'speed': self.speed, 'speeds': list(SPEEDS), 'revision': self.revision,
               'scenarioID': self.scenario_id, 'simTimeS': snapshot.get('simTimeS', 0.0)}
        return {'schema_version': 1, 'run': run, 'geoidM': self.geoid_m,
                **{key: value for key, value in snapshot.items() if key not in ('simTimeS', 'geoidM')}}

    def _geoid_at(self, snapshot):
        points = [(item.get('latitude'), item.get('longitude')) for key in ('aircraft', 'threats', 'targets')
                  for item in snapshot.get(key) or [] if isinstance(item, dict)]
        points = [(lat, lon) for lat, lon in points if isinstance(lat, (int, float)) and isinstance(lon, (int, float))]
        if self.geoid is None or not points:
            return 0.0
        try:
            value = float(self.geoid(sum(p[0] for p in points) / len(points), sum(p[1] for p in points) / len(points)))
        except (TypeError, ValueError, OSError):
            return 0.0
        return round(value, 2) if value == value else 0.0

    # ---- the run
    def _keep(self):
        self.latest = self.run.snapshot() if self.run is not None else None

    def _load(self, scenario_id):
        path = self._files().get(scenario_id) if isinstance(scenario_id, str) else None
        if path is None:
            raise ValueError('시나리오를 찾을 수 없습니다.')
        try:
            scenario = json.loads(path.read_text(encoding='utf-8'))
            run = self.run_factory(ground=self.ground)
            run.load(scenario)
        except (OSError, ValueError, KeyError, IndexError, TypeError, AttributeError) as error:
            raise ValueError('이 시나리오는 수행할 수 없습니다.') from error
        with self.state_lock:
            self.run, self.scenario_id = run, scenario_id
            self.revision += 1
            self._keep()
            self.geoid_m = self._geoid_at(self.latest or {})

    def _advance(self, steps):
        with self.state_lock:
            for _ in range(steps):
                if not self.playing or self.run is None or self.run.finished:
                    break
                self.run.step()
            self._keep()

    def _reset(self):
        with self.state_lock:
            self.run.reset()
            self._keep()

    def _ensure_loop(self):
        if self.task is None or self.task.done():
            self.last_tick = None
            self.task = asyncio.create_task(self._loop())

    async def _loop(self):
        try:
            while self.playing and self.run is not None:
                started = self.clock()
                elapsed = 0.0 if self.last_tick is None else min(1.0, max(0.0, started - self.last_tick))
                self.last_tick = started
                step_s = self.run.STEP_S
                self.debt = min(self.debt + elapsed * self.speed, self.speed * MAX_BEHIND_S)
                steps = min(MAX_STEPS_PER_TICK, int(self.debt / step_s))
                if steps:
                    await asyncio.to_thread(self._advance, steps)
                    self.debt = max(0.0, self.debt - steps * step_s)
                if self.run is None or self.run.finished:
                    self.playing = False
                    break
                await asyncio.sleep(max(0.01, TICK_S - (self.clock() - started)))
        finally:
            self.last_tick = None

    async def control(self, action, value=None):
        async with self.lock:
            if action == 'load':
                self.playing, self.debt = False, 0.0
                await asyncio.to_thread(self._load, value)
            elif action == 'play':
                if self.run is None:
                    raise ValueError('수행할 시나리오를 먼저 고르세요.')
                if self.run.finished:
                    await asyncio.to_thread(self._reset)
                self.playing, self.debt = True, 0.0
                self._ensure_loop()
            elif action == 'pause':
                self.playing = False
            elif action == 'speed':
                if value not in SPEEDS:
                    raise ValueError(f'배속은 {", ".join(map(str, SPEEDS))} 가운데 하나입니다.')
                self.speed = value
            elif action == 'reset':
                if self.run is None:
                    raise ValueError('수행할 시나리오를 먼저 고르세요.')
                self.playing, self.debt = False, 0.0
                await asyncio.to_thread(self._reset)
            else:
                raise ValueError('모르는 동작입니다.')
            return self.status()

    async def close(self):
        self.playing = False
        if self.task is not None:
            self.task.cancel()
