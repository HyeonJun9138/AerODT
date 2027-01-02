"""Batch flight application: consume prepared intent, execute, keep evidence.

This is NOT a traffic clearance authority. The current batch scenario assumes
clearances are prearranged. A player pause is not a pilot hold command.
"""
import copy
import threading
import uuid

from engine.simulation import flight_simulation, native_flight_engine


def flight_wind(plan, changes):
    """Map the player's elapsed seconds to the plant's first airborne leg."""
    from engine.runtime.vdt_kp2 import WindProgram

    block = native_flight_engine.air_block(plan)
    if not block or not isinstance(changes, list) or len(changes) > 64:
        raise ValueError('wind_changes: 비행당 최대 64개의 변경을 지정하세요.')
    request = plan.get('request') or {}
    station = request.get('flight_weather') or {}
    program = WindProgram(station.get('wind_north_mps', 0.), station.get('wind_east_mps', 0.),
                          request.get('wind_profile', 'steady'), plan['legs'][block[0]]['start_s'])
    for row in changes:
        if (not isinstance(row, dict) or set(row) != {'time_s', 'north_mps', 'east_mps', 'profile'}
                or not isinstance(row['profile'], str)
                or any(type(row[key]) not in (int, float) for key in ('time_s', 'north_mps', 'east_mps'))):
            raise ValueError('wind_changes: 비행 시각과 바람 설정을 확인하세요.')
        try:
            program.change(row['time_s'], row['north_mps'], row['east_mps'], row['profile'])
        except (TypeError, OverflowError):
            raise ValueError('wind_changes: 비행 시각과 풍속을 확인하세요.') from None
    return program


class FlightExecution:
    def __init__(self, *, planning, runs, root, engine='auto', native=None, kinematic=None, electric=None):
        self.planning, self.runs, self.root = planning, runs, root
        self.engine = engine if engine in ('auto', 'native', 'kinematic') else 'auto'
        self._native = native or native_flight_engine.run
        self._kinematic = kinematic or flight_simulation.run
        self._electric = electric
        # Current dashboard is a single-flight batch tool. Keep expensive native
        # jobs bounded while HTTP reads and the live twin remain responsive.
        self._calculation = threading.BoundedSemaphore(1)

    def list(self):
        return self.runs.list()

    def get(self, run_id):
        return self.runs.get(run_id)

    def plan(self, run_id):
        return self.runs.plan(run_id)

    def states(self, run_id, since=None, until=None):
        return self.runs.states(run_id, since=since, until=until)

    def delete(self, run_id):
        return self.runs.delete(run_id)

    def fly(self, body):
        if not self._calculation.acquire(blocking=False):
            raise BlockingIOError('another batch flight is being calculated')
        try:
            return self._fly(body)
        finally:
            self._calculation.release()

    def _fly(self, body):
        if not isinstance(body, dict):
            raise ValueError('run: JSON object expected')
        # Fail closed instead of silently pretending a mid-flight command ran.
        if 'commands' in body or body.get('execution_mode', 'batch_precleared') != 'batch_precleared':
            raise ValueError('execution_mode: only batch_precleared execution is available; live commands are not supported')
        if 'plan_id' in body:
            if set(body) - {'plan_id', 'rate_hz', 'execution_mode', 'wind_changes'}:
                raise ValueError('plan_id: prepared plans cannot be overridden; prepare a new plan')
            prepared = self.planning.get(body['plan_id'])
            if prepared is None:
                raise ValueError('plan_id: prepared plan is missing or damaged')
        else:
            # Legacy clients still work, but even they now leave prepared intent.
            prepared = self.planning.prepare(body)
        plan = copy.deepcopy(prepared['plan'])
        changes = body.get('wind_changes', [])
        if 'wind_changes' in body and (not isinstance(changes, list) or not changes
                                       or plan.get('control_mode') == 'manual' or 'plan_id' not in body):
            raise ValueError('wind_changes: 저장된 단일 자동 비행과 변경 시각이 필요합니다.')
        execution_id = uuid.uuid4().hex
        execution = {
            'schema_version': 1, 'execution_id': execution_id,
            'plan_id': prepared['plan_id'], 'plan_sha256': prepared['content_sha256'],
            'mode': 'batch_precleared', 'live_commands_supported': False,
            'vehicle_instance_id': 'vehicle-' + execution_id,
            'pilot_id': 'pilot-' + execution_id,
        }
        rate = body.get('rate_hz', flight_simulation.DEFAULT_RATE_HZ)
        flown, refused = None, None
        weather = (plan.get('request') or {}).get('flight_weather')
        program = None
        wind_options = {}
        if changes or (plan.get('request') or {}).get('wind_profile'):
            program = flight_wind(plan, changes)
            if changes:
                wind_options['wind_wire'] = program.encode()
        if (plan.get("aircraft") or {}).get("electric_visual"):
            if self._electric is None:
                raise ValueError("electric_design: 내 설계 기체의 비행 모델 미설치")
            flown = self._electric(plan, self.planning.planned_design(plan), rate, **wind_options)
        elif (weather is not None or changes) and self.engine == 'kinematic':
            raise ValueError('flight_weather: 기상 모사에는 네이티브 비행 엔진이 필요합니다.')
        if flown is None and self.engine != 'kinematic':
            try:
                flown = self._native(plan, rate, root=self.root, **wind_options)
            except ValueError as problem:
                if (changes or weather is not None or self.engine == 'native' or (plan.get('aircraft') or {}).get('flight_model')
                        or str(problem).startswith('flight_model:')):
                    raise
                # Existing auto fallback policy is preserved and disclosed.
                refused = str(problem)
        if flown is None:
            flown = self._kinematic(plan, rate)
            if refused:
                flown['summary']['engine_note'] = refused
        # Re-timing belongs to the result, never to the original planned intent.
        plan = flown.get('plan') or plan
        if program is not None:
            if changes and changes[-1]['time_s'] >= flown['states'][-1]['t']:
                raise ValueError('wind_changes: 비행이 끝난 뒤에는 바람을 바꿀 수 없습니다.')
            program.record(flown['states'])
        if changes:
            execution['wind_changes'] = copy.deepcopy(changes)
        plan['execution'] = execution
        summary = dict(flown['summary'], execution=execution)
        manifest = self.runs.create(plan, flown['states'], summary)
        return {'run': manifest, 'plan': plan, 'states': flown['states']}
