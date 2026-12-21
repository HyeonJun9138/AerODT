"""Bounded read-only access to daily analysis inputs and older flight records."""
import csv
import copy
import json
import math
import os
import re
import uuid
from datetime import date
from pathlib import Path

MAX_BYTES = 32 * 1024 * 1024
# A real 100-aircraft daily archive already exceeds the old generic 32 MiB
# bound. Analysis still materializes the JSON object, so this is a finite input
# bound, not a constant-memory claim. Small summary/legacy files keep MAX_BYTES.
MAX_OPERATIONS_BYTES = 256 * 1024 * 1024
MAX_INDEX_BYTES = 256 * 1024
MAX_PLANS = 20000
MAX_EVENTS = 2000000


class OperationsSizeLimitError(ValueError):
    """The complete analysis document cannot fit the bounded JSON archive."""


class OperationsHistory:
    """Retain daily facts as the engine's short inspection ring rolls over."""
    def __init__(self):
        self.events, self.last, self.index = [], None, 0
        self.flight_outcomes = {}
        self.flight_times = {}

    def observe(self, events):
        start = self.index
        if self.last is not None and (start > len(events) or events[start-1] is not self.last):
            start = next((i+1 for i in range(len(events)-1, -1, -1) if events[i] is self.last), 0)
        added = copy.deepcopy(events[start:])
        self.events.extend(added)
        for event in added:
            flight, kind = event.get('flight_id'), event.get('kind')
            if not flight:
                continue
            if kind in ('in_block', 'cancelled'):
                self.flight_outcomes[flight] = kind
            if kind in ('off_block', 'takeoff', 'touchdown', 'in_block'):
                moment = event.get('time_s')
                if type(moment) in (int, float) and math.isfinite(moment) and moment >= 0:
                    # Keep the first observation even after the event ring rolls over.
                    self.flight_times.setdefault(flight, {}).setdefault(kind, moment)
        self.index = len(events)
        self.last = events[-1] if events else None
        return self.events


def _summary_index(source):
    return {'schema_version': 1, 'kind': 'operations_index', 'meta': source['meta'],
            'flights': len(source['plans']), 'events': len(source['events'])}


def write_operations(directory, source):
    path = Path(directory) / 'operations.json'
    _validate_source(source, path.parent.name)
    index = _summary_index(source)
    # Check the small metadata budget before replacing a previous good body.
    if len(json.dumps(index, ensure_ascii=False, allow_nan=False).encode('utf-8')) > MAX_INDEX_BYTES-1024:
        raise ValueError('분석 기록 메타데이터의 허용 크기를 초과했습니다.')
    path.parent.mkdir(parents=True, exist_ok=True)
    index['source'] = _atomic_json(path, source, MAX_OPERATIONS_BYTES)
    # A crash between these independent replacements leaves a stale index.
    # Readers compare the actual file identity and fall back to its valid body.
    _atomic_json(path.with_name('operations.index.json'), index, MAX_INDEX_BYTES)


def _signature(stat):
    return {'bytes': stat.st_size, 'mtime_ns': stat.st_mtime_ns, 'file_id': stat.st_ino}


def _atomic_json(path, source, limit):
    # Avoid repeating the target filename in deep Windows session directories.
    temporary = path.with_name(f'.{uuid.uuid4().hex}.pending')
    try:
        size = 0
        with temporary.open('xb') as file:
            for chunk in _json_records(source):
                # Do not create a second whole-document UTF-8 buffer.
                for start in range(0, len(chunk), 65536):
                    encoded = chunk[start:start+65536].encode('utf-8')
                    size += len(encoded)
                    if size > limit:
                        raise OperationsSizeLimitError('분석 기록의 허용 크기를 초과했습니다.')
                    file.write(encoded)
            file.flush()
            os.fsync(file.fileno())
        # Capture the file that was written, not a concurrent writer's result
        # after replacement. A late index can never describe that other body.
        signature = _signature(temporary.stat())
        temporary.replace(path)
        return signature
    except RecursionError as error:
        raise ValueError('분석 기록의 JSON 중첩 범위를 초과했습니다.') from error
    finally:
        temporary.unlink(missing_ok=True)


def _json_records(source):
    """Use the C encoder per record, without a whole daily-document buffer."""
    encoder=json.JSONEncoder(ensure_ascii=False,allow_nan=False)
    if not isinstance(source,dict):
        yield from encoder.iterencode(source)
        return
    yield '{'
    for index,(key,value) in enumerate(source.items()):
        if index:yield ', '
        yield encoder.encode(key);yield ': '
        if isinstance(value,list):
            yield '['
            for row,item in enumerate(value):
                if row:yield ', '
                yield encoder.encode(item)
            yield ']'
        else:yield encoder.encode(value)
    yield '}'


def _read(path, *, max_bytes=None):
    limit = MAX_BYTES if max_bytes is None else max_bytes
    with path.open('rb') as file:
        if os.fstat(file.fileno()).st_size > limit:
            raise ValueError('분석 기록이 없거나 허용 크기를 초과했습니다.')
        encoded = file.read(limit+1)
    if len(encoded) > limit:
        raise ValueError('분석 기록의 허용 크기를 초과했습니다.')
    text = encoded.decode('utf-8-sig')
    del encoded  # Release the byte buffer before materializing all JSON rows.
    try:
        data = json.loads(text)
    except RecursionError as error:
        raise ValueError('분석 기록의 JSON 중첩 범위를 초과했습니다.') from error
    if not isinstance(data, dict):
        raise ValueError('분석 기록은 JSON 객체여야 합니다.')
    return data


def _validate_source(source, identifier):
    if not isinstance(source, dict):
        raise ValueError('분석 기록은 JSON 객체여야 합니다.')
    meta = source.get('meta')
    if (not isinstance(meta, dict) or source.get('schema_version') != 1
            or meta.get('scenario_id') != identifier):
        raise ValueError('분석 기록의 버전 또는 ID가 일치하지 않습니다.')
    for key, limit in (('plans', MAX_PLANS), ('events', MAX_EVENTS)):
        rows = source.get(key)
        if not isinstance(rows, list) or len(rows) > limit or not all(isinstance(row, dict) for row in rows):
            raise ValueError('분석 기록의 행 형식 또는 허용 범위가 올바르지 않습니다.')
    if not isinstance(source.get('active', {}), dict):
        raise ValueError('분석 기록 범위가 올바르지 않습니다.')


def _metadata(directory, *, refresh=False):
    path = directory/'operations.json'
    signature = _signature(path.stat())
    if signature['bytes'] > MAX_OPERATIONS_BYTES:
        raise ValueError('분석 기록의 허용 크기를 초과했습니다.')
    try:
        index = _read(directory/'operations.index.json', max_bytes=MAX_INDEX_BYTES)
        meta = index.get('meta')
        if (index.get('schema_version') == 1 and index.get('kind') == 'operations_index'
                and signature['file_id'] and index.get('source') == signature
                and isinstance(meta, dict) and meta.get('scenario_id') == directory.name
                and type(index.get('flights')) is int and 0 <= index['flights'] <= MAX_PLANS
                and type(index.get('events')) is int and 0 <= index['events'] <= MAX_EVENTS):
            return meta, index['flights']
    except (OSError, ValueError, TypeError):
        pass
    source = _read(path, max_bytes=MAX_OPERATIONS_BYTES)
    _validate_source(source, directory.name)
    if refresh and _signature(path.stat()) == signature:
        # A restored body has a new file ID. Never bless old metadata based on
        # byte count or mtime alone. Only the offline desktop calls this branch.
        index = _summary_index(source)
        index['source'] = signature
        _atomic_json(directory/'operations.index.json', index, MAX_INDEX_BYTES)
    return source['meta'], len(source['plans'])


def _clock(text):
    try:
        h, m, s = str(text).strip().split(':')
        value = int(h)*3600 + int(m)*60 + float(s)
        return value if math.isfinite(value) and value >= 0 else None
    except (ValueError, TypeError):
        return None


class OperationsRecords:
    def __init__(self, directory):
        self.directory = Path(directory)

    def path(self, identifier):
        if not isinstance(identifier, str) or not re.fullmatch(r'[a-zA-Z0-9_-]{1,100}', identifier):
            raise ValueError('분석 기록 ID가 올바르지 않습니다.')
        path = (self.directory / identifier).resolve()
        if path.parent != self.directory.resolve():
            raise ValueError('분석 기록 범위가 올바르지 않습니다.')
        if path.is_dir():
            return path  # Existing flat archives stay readable.
        if self.directory.is_dir():
            for day in self.directory.iterdir():
                if not self._date_directory(day):
                    continue
                nested = (day / identifier).resolve()
                if nested.parent == day.resolve() and nested.is_dir():
                    return nested
        return path

    def _date_directory(self, path):
        if not re.fullmatch(r'\d{4}-\d{2}-\d{2}', path.name):
            return False
        try:
            date.fromisoformat(path.name)
            return path.is_dir() and path.resolve().parent == self.directory.resolve()
        except (OSError, ValueError):
            return False

    def _sources(self):
        if not self.directory.is_dir():
            return
        for candidate in self.directory.iterdir():
            try:
                if self._date_directory(candidate):
                    children = candidate.iterdir()
                else:
                    children = (candidate,)
                for child in children:
                    if (re.fullmatch(r'[a-zA-Z0-9_-]{1,100}', child.name)
                            and child.resolve().parent == child.parent.resolve()
                            and child.is_dir()):
                        body = child / 'operations.json'
                        if body.is_file() and not (child / 'analysis_error.json').is_file():
                            yield body
                        elif (child / 'flights.csv').is_file() and (child / 'summary.json').is_file():
                            yield child / 'summary.json'
            except (OSError, ValueError):
                continue

    def refresh_indexes(self):
        """Rebuild only derived indexes on a private copy before opening the server."""
        for body in self._sources():
            if body.name != 'operations.json':
                continue
            try:
                if body.resolve().parent == body.parent.resolve():
                    _metadata(body.parent, refresh=True)
            except (OSError, ValueError, KeyError, TypeError):
                # Indexing is optional. Preserve the bounded read fallback.
                continue

    def list(self):
        results = []
        paths = []
        for body in self._sources():
            try:
                # A copy or an index rebuild changes the directory date. The
                # original recording's timestamp survives both operations.
                paths.append((body.stat().st_mtime_ns, body))
            except OSError:
                continue
        for _, body in sorted(paths, key=lambda item: (item[0], item[1].parent.name), reverse=True):
            path = body.parent
            try:
                if body.name == 'operations.json':
                    meta, flights = _metadata(path)
                    results.append(dict(meta, id=path.name, recorded=True, flights=flights))
                else:
                    summary = _read(body)
                    schedule = summary.get('schedule', {})
                    results.append({'id': path.name, 'scenario_id': path.name,
                        'date': schedule.get('date') or (path.parent.name if path.parent != self.directory else ''),
                        'name': '이전 운항 기록', 'legacy': True, 'recorded': True,
                        'flights': schedule.get('flights'), 'observed_s': summary.get('result', {}).get('time_s')})
            except (OSError, ValueError, KeyError, TypeError):
                continue
            if len(results) >= 100:
                break
        return results

    def read(self, identifier):
        path = self.path(identifier)
        if (path / 'operations.json').is_file() and not (path / 'analysis_error.json').is_file():
            source = _read(path / 'operations.json', max_bytes=MAX_OPERATIONS_BYTES)
            _validate_source(source, identifier)
            source['meta']['recorded'] = True
            return source
        summary = _read(path / 'summary.json')
        csv_path = path / 'flights.csv'
        if not csv_path.is_file() or csv_path.stat().st_size > MAX_BYTES:
            raise ValueError('편별 운항 기록을 읽을 수 없습니다.')
        schedule, result = summary.get('schedule', {}), summary.get('result', {})
        if not isinstance(schedule, dict) or not isinstance(result, dict):
            raise ValueError('이전 운항 요약의 형식이 올바르지 않습니다.')
        plans, events = [], []
        with csv_path.open(encoding='utf-8-sig', newline='') as file:
            for row in csv.DictReader(file):
                if len(plans) >= MAX_PLANS:
                    raise ValueError('분석 가능한 최대 비행편 수를 초과했습니다.')
                flight = row['flight_plan_id']
                plans.append({'flight_id': flight, 'aircraft_id': row['aircraft_id'], 'seats': int(row['seats']),
                    'passengers': None, 'origin': row['origin'], 'destination': row['destination'],
                    'off_block_s': _clock(row.get('planned_off_block')), 'touchdown_s': _clock(row.get('planned_touchdown'))})
                for field, kind in [('actual_off_block', 'off_block'), ('actual_touchdown', 'touchdown')]:
                    at = _clock(row.get(field))
                    if at is not None:
                        event = {'flight_id': flight, 'kind': kind, 'time_s': at}
                        if kind == 'touchdown':
                            event['hold_s'] = float(row.get('hold_seconds') or 0)
                        events.append(event)
        # Original events retain cancellation/failure/hold-release facts absent
        # from the old flights.csv. Do not infer those facts from "not started".
        event_path = path / 'events.jsonl'
        if event_path.is_file() and event_path.stat().st_size <= MAX_BYTES:
            with event_path.open(encoding='utf-8-sig') as file:
                for line in file:
                    try:
                        event = json.loads(line)
                        if isinstance(event, dict):
                            events.append(event)
                    except ValueError:
                        continue  # A partially written final line is not an event.
        start = schedule.get('window', {}).get('start_s')
        observed = result.get('time_s')
        if observed is None:
            observed = max((e.get('time_s', 0) for e in events), default=start or 0)
        return {'schema_version': 1, 'meta': {'scenario_id': identifier, 'name': '이전 운항 기록',
            'date': schedule.get('date', ''), 'state': 'finished', 'observed_s': observed,
            'start_s': start, 'planned_end_s': schedule.get('window', {}).get('end_s'),
            'engine': 'legacy', 'legacy': True, 'recorded': True},
            'plans': plans, 'events': events, 'active': {}, 'facilities': {}}
