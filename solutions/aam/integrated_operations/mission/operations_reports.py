"""Application queries: one evaluated copy, shared by summary and drill-down."""
import csv
import io
import threading
import time

from solutions.aam.integrated_operations.mission.operations_analysis import build_report, select_sorties
from solutions.aam.integrated_operations.mission.operations_diagnostics import (
    build_diagnostics, select_diagnostics, diagnostic_sortie, diagnostic_export, SnapshotExpired)


class OperationsReports:
    def __init__(self, session, records, clock=time.monotonic, *, source_kind='simulation'):
        self.session, self.records, self.clock = session, records, clock
        self._lock = threading.Lock()
        self._cached = None
        self._key = None
        self._at = 0
        self.source_kind = source_kind
        self._source = self._diagnostic = self._diagnostic_report = self._identity = None

    def records_list(self):
        return {'schema_version': 1, 'records': self.records.list()}

    def report(self, recording='current'):
        with self._lock:
            return self._report_locked(recording)

    def _report_locked(self, recording):
        running = recording == 'current'
        stamp = (getattr(self.session, 'analysis_cache_key', self.session.analysis_stamp)()
                 if running else self.records.stamp(recording))
        key = (recording, stamp)
        if self._cached is not None:
            recent = self.clock()-self._at < 5
            # The running day moves on without a new stamp. A recording is the same until its files change, and those of
            # a day that is still written change all the time: it is not read more often than every five seconds either.
            if (key == self._key and recent) if running else (key == self._key or recent and recording == self._key[0]):
                return self._cached
        source = self.session.analysis_input() if running else self.records.read(recording)
        if source:
            # analysis_input/read return an owned immutable capture, not runtime state.
            source = {**source, 'meta':{**source['meta'], 'source_kind':self.source_kind}}
        report = build_report(source) if source else None
        meta = source['meta'] if source else {}
        identity = (recording, self.source_kind, *(meta.get(k) for k in ('scenario_id','run_id','schedule_id','engine')))
        if identity != self._identity or source is None:
            self._diagnostic = self._diagnostic_report = None
        self._identity, self._source = identity, source
        self._key, self._at, self._cached = key, self.clock(), report
        return report

    def _diagnostics_locked(self, recording, requested='', *, publish=False):
        report = self._report_locked(recording)
        if requested:
            if self._diagnostic is None or requested != self._diagnostic['meta']['snapshot_id']:
                raise SnapshotExpired('snapshot_expired')
            return self._diagnostic
        if report is None:
            return None
        if self._diagnostic is None or (publish and self._diagnostic_report is not report):
            # Session capture lock has already been released. Only the analysis lock is held.
            result = build_diagnostics(self._source, report)
            self._diagnostic, self._diagnostic_report = result, report
        return self._diagnostic

    def diagnostics(self, recording='current', **filters):
        with self._lock:
            result = self._diagnostics_locked(recording, publish=True)
        return {'schema_version':1, 'available':False} if result is None else select_diagnostics(result, **filters)

    def diagnostics_sortie(self, flight_id, recording='current', snapshot_id=''):
        with self._lock:
            result = self._diagnostics_locked(recording, snapshot_id)
        return diagnostic_sortie(result, flight_id) if result else None

    def diagnostics_export(self, recording='current', snapshot_id='', **filters):
        with self._lock:
            result = self._diagnostics_locked(recording, snapshot_id)
        return diagnostic_export(result, **filters) if result else None

    def summary(self, recording='current'):
        report = self.report(recording)
        return {'schema_version': 1, 'available': False} if report is None else {
            **{k: v for k, v in report.items() if k != 'sorties'}, 'available': True}

    def sorties(self, recording='current', **filters):
        report = self.report(recording)
        return None if report is None else select_sorties(report, **filters)

    def sortie(self, flight_id, recording='current'):
        report = self.report(recording)
        if report is None:
            return None
        row = report['sorties'].find(flight_id)
        return {'schema_version': 1, 'meta': report['meta'], 'row': row} if row else None

    def export(self, recording='current'):
        report = self.report(recording)
        if report is None:
            return None
        stream = io.StringIO(newline='')
        fields = ('flight_id', 'aircraft_id', 'origin', 'destination', 'status', 'passengers',
                  'planned_departure_s', 'actual_departure_s', 'departure_delta_s',
                  'planned_arrival_s', 'actual_arrival_s', 'arrival_delta_s', 'hold_s',
                  'planned_departure_fato', 'departure_fato', 'planned_arrival_fato', 'arrival_fato',
                  'energy_used_kwh', 'energy_deficit_kwh', 'charge_grid_kwh', 'battery_min_pct')
        writer = csv.writer(stream)
        writer.writerow(fields)
        for values in report['sorties'].table(fields):
            writer.writerow([("'"+value if isinstance(value, str) and value.lstrip().startswith(('=', '+', '-', '@')) else value)
                             for value in values])
        return '\ufeff' + stream.getvalue()
