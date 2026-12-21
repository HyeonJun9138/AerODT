"""MUMT mission planning in the dashboard: the saved plans, the ground under them, and the
documents a plan saves as. The rules are user_application/mumt_mission/mission_input.py and the
files data/simulation/mumt_mission_records.py; this only puts them together for the routes
(communication/web/domains/mumt/mission_routes.py).

The ground is the bare-earth package (FABDEM) read as height above sea level, where DSS_KU read
its SRTM rasters: the 0203 points stand the reference AGL above it.
"""
import math

from digital_twin.contracts.mumt import (
    AIRCRAFT, DEFAULT_VIEW, MISSION_REGIONS, MISSION_TYPES, PACKAGE_TYPES, REGION_TYPES, TARGET_TYPES,
)
from user_application.mumt_mission.mission_input import build_documents, plan_notes, state_from_documents

DOCUMENT_KINDS = ('0201', '0203', 'TargetInfo')


class MumtPlanning:
    def __init__(self, records, dem=None):
        self.records, self.dem = records, dem

    def ground(self, lat, lon):
        if self.dem is None:
            return None
        try:
            height = self.dem.sample_msl(float(lon), float(lat))
        except (TypeError, ValueError, OSError):
            return None
        return round(height, 1) if height is not None and math.isfinite(height) else None

    def _ground(self):
        return self.ground if self.dem is not None else None

    def geoid(self, lat, lon):
        """How far the ellipsoid the map draws on lies below sea level here (N, metres): heights
        above sea level are drawn this much higher. 0 without terrain."""
        if self.dem is None:
            return 0.0
        try:
            ellipsoid, weight = self.dem.sample(float(lon), float(lat))
            sea_level = self.dem.sample_msl(float(lon), float(lat))
        except (TypeError, ValueError, OSError):
            return 0.0
        if not weight or sea_level is None or not math.isfinite(ellipsoid) or not math.isfinite(sea_level):
            return 0.0
        return round(ellipsoid - sea_level, 2)

    def catalog(self):
        return {'schema_version': 1, 'packageTypes': PACKAGE_TYPES, 'regionTypes': REGION_TYPES, 'missionTypes': MISSION_TYPES,
                'targetTypes': TARGET_TYPES, 'aircraft': AIRCRAFT,
                'missionRegions': [{**region, 'bounds': list(region['bounds'])} for region in MISSION_REGIONS],
                'defaultView': DEFAULT_VIEW, 'demAvailable': self.dem is not None}

    def list(self):
        return self.records.list()

    def open(self, key):
        record = self.records.read(key)
        documents = record['documents']
        state = state_from_documents(documents['0201'], documents['0203'], documents.get('TargetInfo'), ground=self._ground())
        row = next((row for row in self.records.list() if row['key'] == key), {})
        return {'key': key, 'name': record['name'], 'writable': row.get('writable', False), 'state': state, 'notes': plan_notes(state)}

    def from_documents(self, documents):
        """The editing state of documents brought from elsewhere (DSS_KU files), not saved yet."""
        if not isinstance(documents, dict):
            raise ValueError('문서가 없습니다.')
        documents = {kind: documents.get(kind) for kind in DOCUMENT_KINDS if isinstance(documents.get(kind), dict)}
        if '0201' not in documents or '0203' not in documents:
            raise ValueError('0201과 0203 문서가 모두 필요합니다.')
        state = state_from_documents(documents['0201'], documents['0203'], documents.get('TargetInfo'), ground=self._ground())
        return {'state': state, 'notes': plan_notes(state)}

    def save(self, name, state):
        if not isinstance(state, dict):
            raise ValueError('저장할 임무 계획이 없습니다.')
        try:
            package_id = int(state.get('packageID') or 0) or self.records.next_package_id()
        except (TypeError, ValueError):
            package_id = self.records.next_package_id()
        documents = build_documents(state, package_id, ground=self._ground())
        row = self.records.save(name, documents)
        return {'row': row, 'state': {**state, 'packageID': package_id}, 'notes': plan_notes(state)}

    def delete(self, key):
        self.records.delete(key)
