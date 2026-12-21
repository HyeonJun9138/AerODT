"""Read-only UAM design snapshots, report selection, and artifact assembly."""
import base64
import copy
import csv
import hashlib
import io
import json
import math
import threading
import zipfile
from datetime import datetime, timezone

from digital_twin.model_library.route_network import network

MAX_PORTS = 64
MAX_NODES = 10000
MAX_LINKS = 20000
KINDS = {'combined': '운용 환경 설계 보고서', 'vertiports': '버티포트 설계 보고서', 'routes': '항로 설계 보고서'}
BUILD_LOCK = threading.Lock()  # matplotlib has process-global font/renderer state.


class ReportConflict(ValueError):
    status_code = 409


class ReportBusy(ValueError):
    status_code = 503


def encoded(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False).encode('utf-8')


def digest(value):
    return hashlib.sha256(encoded(value)).hexdigest()


def csv_bytes(rows, columns):
    output = io.StringIO(newline='')
    writer = csv.DictWriter(output, columns, extrasaction='ignore')
    writer.writeheader()
    for row in rows:
        # Names are user-authored; spreadsheets must not interpret them as formulas.
        writer.writerow({key: ("'" + value if isinstance(value, str) and value.lstrip().startswith(('=', '+', '-', '@')) else value)
                         for key, value in row.items()})
    return output.getvalue().encode('utf-8-sig')


def distance(a, b):
    lat1, lat2 = math.radians(a['latitude']), math.radians(b['latitude'])
    dy = lat2 - lat1
    dx = math.radians(b['longitude'] - a['longitude'])
    h = math.sin(dy / 2)**2 + math.cos(lat1) * math.cos(lat2) * math.sin(dx / 2)**2
    return 6371008.8 * 2 * math.asin(min(1, math.sqrt(max(0, h))))


def select_network(ports, original, all_selected):
    """Whole waypoint components reached from selected decks; other FATOs excluded.

    With all decks selected, isolated/unattached saved waypoints are retained too.
    Components provide map pages without a geographic latitude cutoff.
    """
    chosen = {p['id'] for p in ports}
    fatos = [f for f in original['fatos'] if f['vertiport'] in chosen]
    byid = {n['id']: n for n in original['nodes'] + fatos}
    edges = [l for l in original['links'] if l['from'] in byid and l['to'] in byid]
    adjacency = {key: set() for key in byid}
    for link in edges:
        adjacency[link['from']].add(link['to'])
        adjacency[link['to']].add(link['from'])
    for p in ports:
        key = ('port', p['id'])
        adjacency[key] = set()
    for f in fatos:
        key = ('port', f['vertiport'])
        adjacency[key].add(f['id'])
        adjacency[f['id']].add(key)
    sections, seen = [], set()
    for start in adjacency:
        if start in seen:
            continue
        pending, component = [start], set()
        while pending:
            key = pending.pop()
            if key in component:
                continue
            component.add(key)
            pending.extend(adjacency[key] - component)
        seen.update(component)
        section_ports = [p for p in ports if ('port', p['id']) in component]
        if not section_ports and not all_selected:
            continue
        section_nodes = [n for n in original['nodes'] if n['id'] in component]
        section_fatos = [f for f in fatos if f['id'] in component]
        section_links = [l for l in edges if l['from'] in component]
        groups = sorted({p.get('group') or '미분류' for p in section_ports})
        sections.append({'label': ', '.join(groups) or '시설에 연결되지 않은 항로',
                         'ports': section_ports, 'nodes': section_nodes, 'fatos': section_fatos, 'links': section_links})
    # Disconnected single points need no separate map per point. Keep all coordinates.
    isolated = [s for s in sections if not s['ports'] and not s['links']]
    sections = [s for s in sections if s['ports'] or s['links']]
    if isolated:
        sections.append({'label': '연결되지 않은 항로 지점', 'ports': [], 'fatos': [], 'links': [],
                         'nodes': [n for s in isolated for n in s['nodes']]})
    sections.sort(key=lambda s: (not bool(s['ports']), s['label']))
    return sections


def in_ring(x, y, ring):
    inside = False
    for (ax, ay), (bx, by) in zip(ring, ring[1:] + ring[:1]):
        if (ay > y) != (by > y) and x < (bx - ax) * (y - ay) / (by - ay) + ax:
            inside = not inside
    return inside


def city_name(port, boundaries):
    x, y = port['longitude'], port['latitude']
    for feature in boundaries.get('features', []):
        geometry = feature['geometry']
        polygons = [geometry['coordinates']] if geometry['type'] == 'Polygon' else geometry['coordinates']
        for rings in polygons:
            if in_ring(x, y, rings[0]) and not any(in_ring(x, y, ring) for ring in rings[1:]):
                props = feature['properties']
                return ' '.join(dict.fromkeys(filter(None, [props.get('province'), props.get('name')])))
    return '저장된 시군 경계 밖'


def decode_images(images, ports, kind):
    from PIL import Image
    required = {p['id'] for p in ports} if kind != 'routes' else set()
    if set(images) != required:
        raise ValueError('선택한 모든 버티포트의 3D 그림이 필요합니다. 다시 생성해 주세요.')
    result = {}
    for identifier, text in images.items():
        try:
            if len(text) > 4_000_000:
                raise ValueError('image size')
            raw = base64.b64decode(text, validate=True)
            with Image.open(io.BytesIO(raw)) as image:
                if image.format != 'PNG' or not (600 <= image.width <= 2000 and 400 <= image.height <= 1500):
                    raise ValueError('image dimensions')
                image.load()
                output = io.BytesIO()
                image.convert('RGB').save(output, format='PNG')
                result[identifier] = output.getvalue()
        except (ValueError, OSError) as error:
            raise ValueError(f'{identifier}: 3D 그림 형식 또는 크기가 올바르지 않습니다.') from error
    return result


class DesignReports:
    def __init__(self, *, vertiports, nodes, links, version, files, boundaries_path, audit=lambda *a, **k: None):
        self.vertiports, self.nodes, self.links, self.version = vertiports, nodes, links, version
        self.files, self.boundaries_path, self.audit = files, boundaries_path, audit

    def capture(self):
        for _ in range(3):
            before = self.version()
            ports, nodes, links = copy.deepcopy(self.vertiports()), copy.deepcopy(self.nodes()), copy.deepcopy(self.links())
            if self.version() == before:
                return ports, network(nodes, links, ports)
        raise ReportConflict('설정이 변경되고 있습니다. 저장을 마친 뒤 다시 생성해 주세요.')

    def catalog(self):
        ports, routes = self.capture()
        return {'schema_version': 1, 'max_ports': MAX_PORTS,
                'ports': [{key: p.get(key) for key in ['id', 'name', 'group', 'latitude', 'longitude']} for p in ports],
                'counts': {'ports': len(ports), 'nodes': len(routes['nodes']), 'links': len(routes['links'])}}

    def snapshot(self, selection):
        kind = selection.get('kind', 'combined')
        if kind not in KINDS:
            raise ValueError('보고서 종류를 확인해 주세요.')
        ports, original = self.capture()
        identifiers = selection.get('port_ids')
        if identifiers is not None:
            if not identifiers or len(set(identifiers)) != len(identifiers):
                raise ValueError('중복 없이 버티포트를 한 곳 이상 선택해 주세요.')
            if set(identifiers) - {p['id'] for p in ports}:
                raise ReportConflict('선택한 시설이 삭제되거나 변경되었습니다. 목록을 새로 불러와 주세요.')
        chosen = [p for p in ports if identifiers is None or p['id'] in identifiers]
        if not chosen and kind != 'routes':
            raise ValueError('보고서에 포함할 저장된 버티포트가 없습니다.')
        if len(chosen) > MAX_PORTS or len(original['nodes']) > MAX_NODES or len(original['links']) > MAX_LINKS:
            raise ValueError(f'한 번에 버티포트 {MAX_PORTS}곳, 항로 지점 {MAX_NODES}개, 연결 {MAX_LINKS}개까지 생성할 수 있습니다.')
        boundaries = json.loads(self.boundaries_path.read_text(encoding='utf-8'))
        for p in chosen:
            p['location_reference'] = city_name(p, boundaries)
        sections = select_network(chosen, original, len(chosen) == len(ports))
        if kind == 'routes' and not any(s['nodes'] or s['links'] for s in sections):
            raise ValueError('선택 범위에 저장된 항로가 없습니다.')
        title = str(selection.get('title') or KINDS[kind]).strip()
        if not title or len(title) > 100 or any(ord(c) < 32 for c in title):
            raise ValueError('보고서 제목은 줄바꿈 없이 1~100자로 입력해 주세요.')
        result = {'schema_version': 1, 'kind': kind, 'title': title, 'ports': chosen,
                  'sections': sections, 'source_counts': {'dropped_links': original['dropped_links'], 'problem_links': original['problem_links']},
                  'boundary_source': boundaries.get('source', {}), 'boundary_sha256': digest(boundaries)}
        result['revision'] = digest(result)
        result['created_at'] = datetime.now(timezone.utc).isoformat(timespec='seconds')
        return result

    def build(self, selection, revision, images):
        if not BUILD_LOCK.acquire(blocking=False):
            raise ReportBusy('다른 보고서를 생성 중입니다. 잠시 후 다시 시도해 주세요.')
        try:
            snapshot = self.snapshot(selection)
            if snapshot['revision'] != revision:
                raise ReportConflict('그림을 만드는 동안 설계가 변경되었습니다. 최신 설정으로 다시 생성해 주세요.')
            decoded = decode_images(images, snapshot['ports'], snapshot['kind'])
            from .design_report_figures import figures
            from .design_report_document import document_bytes
            boundaries = json.loads(self.boundaries_path.read_text(encoding='utf-8'))
            if digest(boundaries) != snapshot['boundary_sha256']:
                raise ReportConflict('지도 자료가 변경되었습니다. 다시 생성해 주세요.')
            assets = data_files(snapshot)
            assets.update(figures(snapshot, decoded, boundaries))
            document = document_bytes(snapshot, assets)
            assets['report.docx'] = document
            assets['manifest.json'] = encoded({name: {'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()} for name, data in assets.items()})
            stream = io.BytesIO()
            with zipfile.ZipFile(stream, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as z:
                for name, data in assets.items():
                    z.writestr(name, data)
            identifier = self.files.save(document, stream.getvalue(), {'schema_version': 1, 'revision': revision,
                                         'created_at': snapshot['created_at'], 'title': snapshot['title']})
            self.audit('design_report_created', report_id=identifier, report_kind=snapshot['kind'],
                       ports=len(snapshot['ports']), revision=revision)
            return {'schema_version': 1, 'report_id': identifier, 'revision': revision,
                    'word_url': f'/api/simulation/design-reports/{identifier}/word',
                    'assets_url': f'/api/simulation/design-reports/{identifier}/assets'}
        finally:
            BUILD_LOCK.release()


def data_files(snapshot):
    ports = snapshot['ports']
    nodes = [n for s in snapshot['sections'] for n in s['nodes']]
    fatos = [f for s in snapshot['sections'] for f in s['fatos']]
    byid = {n['id']: n for n in nodes + fatos}
    links = [dict(l, horizontal_length_m=distance(byid[l['from']], byid[l['to']])) for s in snapshot['sections'] for l in s['links']]
    port_rows = [dict(p, fato_count=len(p['fatos'])) for p in ports]
    facilities = []
    for p in ports:
        for kind in ['fatos', 'gates', 'chargers']:
            for f in p['layout'].get(kind, []):
                east, north = f['center_m']
                facilities.append({'vertiport_id': p['id'], 'kind': kind, 'id': f['id'], 'east_m': east, 'north_m': north,
                                   'latitude': p['latitude'] + north / 111320,
                                   'longitude': p['longitude'] + east / (111320 * max(.01, math.cos(math.radians(p['latitude']))))})
    features = [{'type': 'Feature', 'geometry': {'type': 'Point', 'coordinates': [n['longitude'], n['latitude']]}, 'properties': n} for n in ports + nodes + fatos]
    for l in links:
        features.append({'type': 'Feature', 'geometry': {'type': 'LineString', 'coordinates': [[byid[k]['longitude'], byid[k]['latitude']] for k in [l['from'], l['to']]]}, 'properties': l})
    return {
        'data/snapshot.json': encoded(snapshot),
        'data/vertiports.csv': csv_bytes(port_rows, ['id', 'name', 'group', 'latitude', 'longitude', 'location_reference', 'pattern', 'vehicle_d_m', 'platform_height_m', 'heading_deg', 'ground_reference', 'takeoff_height_m', 'landing_height_m', 'gates', 'fato_count']),
        'data/waypoints.csv': csv_bytes(nodes, ['id', 'name', 'latitude', 'longitude', 'altitude_m', 'altitude_reference']),
        'data/fato_endpoints.csv': csv_bytes(fatos, ['id', 'vertiport', 'fato', 'name', 'role', 'latitude', 'longitude', 'platform_height_m', 'takeoff_height_m', 'landing_height_m']),
        'data/links.csv': csv_bytes(links, ['id', 'name', 'from', 'to', 'segment', 'width_m', 'horizontal_length_m', 'problem']),
        'data/facility_coordinates.csv': csv_bytes(facilities, ['vertiport_id', 'kind', 'id', 'east_m', 'north_m', 'latitude', 'longitude']),
        'data/network.geojson': encoded({'type': 'FeatureCollection', 'features': features}),
        'readme.txt': ('AeroDT 설계 보고서\nUTF-8 BOM CSV / WGS84 위도와 경도. 저장된 계획망이며 실비행 궤적이 아닙니다.\n'
                       '그룹/시설 선택 시 선택한 FATO와 연결된 전체 항로 지점 구성요소를 포함하고, 미선택 시설의 FATO는 제외합니다.\n'
                       '전체 선택에는 연결되지 않은 항로 지점도 포함합니다. 지도는 연결망별로 분리합니다.\n'
                       '시군은 저장된 단순화 경계의 좌표 판정 결과이며 부지의 도로명/지번주소가 아닙니다.\n'
                       '시설 좌표는 모델의 111320 m/도 및 위도 코사인 근사식입니다. 정밀 재구성에는 snapshot.json의 로컬 좌표를 사용하세요.\n'
                       '거리: 구면 수평 연결 길이 R=6371008.8m. AGL과 MSL은 원본 속성에 따릅니다.\n'
                       '3D: 실제 AeroDT Cesium 모델, 흰 배경, 지면 0m. 배치도: FATO 이륙 청록/착륙 주황/겸용 보라, G 주기장, 황토 충전설비.\n'
                       'figure_NNN 파일은 snapshot.json ports 순서, network_NNN은 sections 순서입니다.\n'
                       '출처: AeroDT 저장 설정, 모델 라이브러리, CesiumJS; 행정경계 SGIS KOGL 1 / vuski CC BY 4.0 / AeroDT 시군 통합.\n'
                       'https://sgis.kostat.go.kr / https://github.com/vuski/admdongkor / https://creativecommons.org/licenses/by/4.0/\n'
                       'CSV 문자열의 수식 시작 문자는 작은따옴표로 이스케이프합니다. JSON에는 원본 문자를 보존합니다.\n').encode('utf-8-sig')}
