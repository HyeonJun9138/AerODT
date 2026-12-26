"""Run configuration of the SDC twin: the scenario, the constellation, which model fills
each seat and which satellites are run by something outside this process.

A configuration is a plain mapping so that it can be saved, sent and shown as it is. This
file holds the default one and the check every configuration goes through before a run is
built from it.
"""
import copy
import ipaddress
from datetime import datetime, timezone

MODEL_SEATS = ('satellite', 'communication', 'mission_execution', 'resource', 'observation')
BINDING_KINDS = ('em', 'sw')
# Targets are engineering models and verification PCs on the laboratory network.
TARGET_NETWORKS = tuple(ipaddress.ip_network(block) for block in
                        ('127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10'))
MAX_SATELLITES = 120
# 'walker' lays the satellites out from the shell's figures; 'orbits' places each one as
# listed, which is how a close cluster is given (two satellites a plane in a Walker pattern
# sit on opposite sides of the Earth).
LAYOUTS = ('walker', 'orbits')
ORBIT_KEYS = ('id', 'name', 'plane', 'altitude_km', 'inclination_deg', 'raan_deg', 'phase_deg')
# The ISDC close cluster, the same four as the 운용 시나리오 viewer (odt_scenario_data.js ORBITS,
# angles at its PASS epoch 2027-04-05T02:00:00Z): A and B in one plane, C and D in the next.
ISDC_CLUSTER = (
    {'id': 'SAT-A', 'name': '위성 A', 'plane': 1, 'altitude_km': 500, 'inclination_deg': 97.401808, 'raan_deg': 354.591579, 'phase_deg': 33.677558},
    {'id': 'SAT-B', 'name': '위성 B', 'plane': 1, 'altitude_km': 500, 'inclination_deg': 97.401808, 'raan_deg': 354.591579, 'phase_deg': 38.077558},
    {'id': 'SAT-C', 'name': '위성 C', 'plane': 2, 'altitude_km': 500, 'inclination_deg': 97.401808, 'raan_deg': 357.091579, 'phase_deg': 35.277558},
    {'id': 'SAT-D', 'name': '위성 D', 'plane': 2, 'altitude_km': 500, 'inclination_deg': 97.401808, 'raan_deg': 357.091579, 'phase_deg': 39.677558},
)

DEFAULT = {
    'schema_version': 1,
    'scenario': {'id': 'SDC-BASELINE', 'name': '기준 시나리오', 'epoch_utc': '2026-11-20T00:00:00Z',
                 'duration_s': 21600, 'step_s': 5, 'seed': 20261119},
    'constellation': {'altitude_km': 550, 'inclination_deg': 53, 'planes': 3, 'per_plane': 10,
                      'phasing': 1, 'raan_spread_deg': 360, 'raan_offset_deg': 160,
                      'layout': 'walker', 'orbits': []},
    'stations': [
        {'id': 'GS-DAEJEON', 'name': '대전', 'latitude_deg': 36.37, 'longitude_deg': 127.36, 'min_elevation_deg': 10},
        {'id': 'GS-JEJU', 'name': '제주', 'latitude_deg': 33.39, 'longitude_deg': 126.50, 'min_elevation_deg': 10},
        {'id': 'GS-SVALBARD', 'name': '스발바르', 'latitude_deg': 78.23, 'longitude_deg': 15.39, 'min_elevation_deg': 10},
    ],
    'targets': [
        {'id': 'TG-KOREA', 'name': '한반도', 'latitude_deg': 36.5, 'longitude_deg': 127.8, 'radius_km': 450},
        {'id': 'TG-PACIFIC', 'name': '서태평양', 'latitude_deg': 20.0, 'longitude_deg': 140.0, 'radius_km': 600},
    ],
    # Which model fills each seat. Only the stand-ins exist until the other teams' models arrive.
    'models': {seat: 'standin' for seat in MODEL_SEATS},
    'parameters': {
        'power': {'panel_w': 120.0, 'base_load_w': 35.0, 'compute_load_w': 45.0, 'transmit_load_w': 25.0,
                  'battery_wh': 160.0, 'initial_soc': 0.8},
        'communication': {'isl_max_range_km': 5500.0, 'isl_capacity_mbps': 200.0, 'ground_capacity_mbps': 120.0,
                          'isl_loss': 0.002, 'ground_loss_at_mask': 0.12},
        'resource': {'storage_mb': 4000.0},
        'mission': {'analysis_s_per_mb': 0.25, 'transfer_timeout_s': 60.0},
        'observation': {'capture_interval_s': 20.0, 'scene_mb': 150.0, 'min_sun_elevation_deg': 5.0},
    },
    # Satellites whose operating functions run on an engineering model or a verification PC.
    'bindings': {},
    # Example thresholds; the programme's own requirements replace them.
    'requirements': [
        {'id': 'REQ-01', 'name': '선별 데이터 지상 전달률', 'kpi': 'delivery_ratio', 'compare': '>=', 'threshold': 90.0, 'unit': '%'},
        {'id': 'REQ-02', 'name': '전달 지연 중앙값', 'kpi': 'delivery_latency_median_min', 'compare': '<=', 'threshold': 30.0, 'unit': 'min'},
        {'id': 'REQ-03', 'name': '분석 대기 중앙값', 'kpi': 'analysis_latency_median_min', 'compare': '<=', 'threshold': 10.0, 'unit': 'min'},
        {'id': 'REQ-04', 'name': '저장 초과', 'kpi': 'storage_overflows', 'compare': '<=', 'threshold': 0.0, 'unit': '건'},
        {'id': 'REQ-05', 'name': '배터리 최저 잔량', 'kpi': 'battery_min_pct', 'compare': '>=', 'threshold': 20.0, 'unit': '%'},
        {'id': 'REQ-06', 'name': '실행 대상 응답 지연 p95', 'kpi': 'target_latency_p95_ms', 'compare': '<=', 'threshold': 2000.0, 'unit': 'ms'},
        {'id': 'REQ-07', 'name': '실행 대상 응답 누락', 'kpi': 'target_missing_pct', 'compare': '<=', 'threshold': 5.0, 'unit': '%'},
    ],
}


def default_configuration():
    return copy.deepcopy(DEFAULT)


def _number(value, low, high, what):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not low <= value <= high:
        raise ValueError(f'{what}: {low}~{high} 사이의 수여야 합니다.')
    return value


def _identifier(value, what):
    if not isinstance(value, str) or not 1 <= len(value) <= 40 or not all(c.isalnum() or c in '-_' for c in value):
        raise ValueError(f'{what}: 영문, 숫자, -, _ 40자 이내여야 합니다.')
    return value


def target_address(host, port):
    """A target the twin may open a connection to: this PC, the laboratory network or a VPN."""
    try:
        address = ipaddress.IPv4Address(host)
    except (ipaddress.AddressValueError, TypeError):
        raise ValueError('실행 대상 주소: IPv4 주소여야 합니다.') from None
    if not any(address in block for block in TARGET_NETWORKS):
        raise ValueError('실행 대상 주소: 이 PC이거나 내부망과 VPN 주소여야 합니다.')
    if isinstance(port, bool) or not isinstance(port, int) or not 1024 <= port <= 65535:
        raise ValueError('실행 대상 포트: 1024~65535 사이여야 합니다.')
    return str(address), port


def epoch_unix_s(config):
    text = config['scenario']['epoch_utc']
    moment = datetime.fromisoformat(text.replace('Z', '+00:00'))
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment.timestamp()


def _orbits(shell):
    """The orbits listed one by one, checked; angles are where each satellite is at the scenario's start."""
    if shell['layout'] not in LAYOUTS:
        raise ValueError('배치 방식: walker 또는 orbits여야 합니다.')
    orbits = shell['orbits']
    if not isinstance(orbits, list) or len(orbits) > MAX_SATELLITES:
        raise ValueError(f'궤도 목록: {MAX_SATELLITES}개 이하의 목록이어야 합니다.')
    if shell['layout'] == 'orbits' and not orbits:
        raise ValueError('궤도 목록: 위성이 한 기 이상이어야 합니다.')
    checked, seen = [], set()
    for item in orbits:
        if not isinstance(item, dict):
            raise ValueError('궤도 목록: 항목이 객체가 아닙니다.')
        unknown = set(item) - set(ORBIT_KEYS)
        if unknown:
            raise ValueError(f'모르는 항목: constellation.orbits.{sorted(unknown)[0]}')
        _identifier(item.get('id'), '위성 id')
        if item['id'] in seen:
            raise ValueError(f'위성 id가 겹칩니다: {item["id"]}')
        seen.add(item['id'])
        name = item.get('name', item['id'])
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 40:
            raise ValueError(f'위성 이름: {item["id"]}, 40자 이내여야 합니다.')
        name = name.strip()
        plane = item.get('plane')
        if isinstance(plane, bool) or not isinstance(plane, int) or not 1 <= plane <= 60:
            raise ValueError(f'{name} 궤도면: 1~60 사이의 정수여야 합니다.')
        values = {key: _number(item.get(key), low, high, f'{name} {what}') for key, low, high, what in (
            ('altitude_km', 300, 2000, '고도(km)'), ('inclination_deg', 0, 180, '경사각(도)'),
            ('raan_deg', 0, 360, '승교점 적경(도)'), ('phase_deg', 0, 360, '위상(도)'))}
        checked.append({'id': item['id'], 'name': name, 'plane': plane, **values})
    return checked


def validate(config):
    """The configuration with defaults filled in, or ValueError saying what is wrong."""
    if not isinstance(config, dict):
        raise ValueError('실행 구성이 객체가 아닙니다.')
    merged = default_configuration()
    for key, value in config.items():
        if key not in merged:
            raise ValueError(f'모르는 항목: {key}')
        if isinstance(merged[key], dict) and key != 'bindings':
            if not isinstance(value, dict):
                raise ValueError(f'{key}: 객체여야 합니다.')
            for inner, given in value.items():
                if inner not in merged[key]:
                    raise ValueError(f'모르는 항목: {key}.{inner}')
                if isinstance(merged[key][inner], dict) and isinstance(given, dict):
                    unknown = set(given) - set(merged[key][inner])
                    if unknown:
                        raise ValueError(f'모르는 항목: {key}.{inner}.{sorted(unknown)[0]}')
                    merged[key][inner].update(given)
                else:
                    merged[key][inner] = given
        else:
            merged[key] = copy.deepcopy(value)
    if merged['schema_version'] != 1:
        raise ValueError('schema_version은 1이어야 합니다.')
    scenario, shell = merged['scenario'], merged['constellation']
    _identifier(scenario['id'], '시나리오 id')
    _number(scenario['duration_s'], 60, 7 * 86400, '시나리오 길이(초)')
    _number(scenario['step_s'], 1, 60, '시간 간격(초)')
    try:
        epoch_unix_s(merged)
    except (ValueError, AttributeError, TypeError):
        raise ValueError('시작 시각: ISO 8601 UTC 형식이어야 합니다.') from None
    _number(shell['altitude_km'], 300, 2000, '고도(km)')
    _number(shell['inclination_deg'], 0, 180, '경사각(도)')
    for key, what in (('planes', '궤도면 수'), ('per_plane', '면당 위성 수')):
        if isinstance(shell[key], bool) or not isinstance(shell[key], int) or not 1 <= shell[key] <= 60:
            raise ValueError(f'{what}: 1~60 사이의 정수여야 합니다.')
    if shell['planes'] * shell['per_plane'] > MAX_SATELLITES:
        raise ValueError(f'위성 수는 {MAX_SATELLITES}기 이하여야 합니다.')
    _number(shell['phasing'], 0, 60, '위상 계수 F')
    _number(shell['raan_spread_deg'], 1, 360, '승교점 분포(도)')
    _number(shell['raan_offset_deg'], 0, 360, '첫 궤도면 승교점 적경(도)')
    shell['orbits'] = _orbits(shell)
    for group, what, extra in (('stations', '지상국', 'min_elevation_deg'), ('targets', '관측 대상', 'radius_km')):
        if not isinstance(merged[group], list) or len(merged[group]) > 24:
            raise ValueError(f'{what}: 24개 이하의 목록이어야 합니다.')
        seen = set()
        for item in merged[group]:
            if not isinstance(item, dict):
                raise ValueError(f'{what}: 항목이 객체가 아닙니다.')
            _identifier(item.get('id'), f'{what} id')
            if item['id'] in seen:
                raise ValueError(f'{what} id가 겹칩니다: {item["id"]}')
            seen.add(item['id'])
            _number(item.get('latitude_deg'), -90, 90, f'{what} 위도')
            _number(item.get('longitude_deg'), -180, 180, f'{what} 경도')
            _number(item.get(extra), 0, 90 if group == 'stations' else 3000, f'{what} {extra}')
    for seat in MODEL_SEATS:
        if merged['models'].get(seat) != 'standin':
            raise ValueError(f'모델 {seat}: 지금은 기준 모사(standin)만 있습니다.')
    for name, block in merged['parameters'].items():
        for key, value in block.items():
            _number(value, 0, 1e7, f'{name}.{key}')
    total = shell['planes'] * shell['per_plane']
    known = {item['id'] for item in shell['orbits']} if shell['layout'] == 'orbits' \
        else {f'SAT-{index + 1:02d}' for index in range(total)}
    if not isinstance(merged['bindings'], dict):
        raise ValueError('실행 대상 연결: 객체여야 합니다.')
    bindings = {}
    for satellite, target in merged['bindings'].items():
        if satellite not in known:
            raise ValueError(f'실행 대상 연결: 없는 위성 {satellite}')
        if not isinstance(target, dict) or target.get('kind') not in BINDING_KINDS:
            raise ValueError('실행 대상 종류: em 또는 sw여야 합니다.')
        host, port = target_address(target.get('host'), target.get('port'))
        bindings[satellite] = {'kind': target['kind'], 'host': host, 'port': port}
    merged['bindings'] = bindings
    if not isinstance(merged['requirements'], list):
        raise ValueError('요구사항: 목록이어야 합니다.')
    for requirement in merged['requirements']:
        if not isinstance(requirement, dict) or requirement.get('compare') not in ('>=', '<='):
            raise ValueError('요구사항: compare는 >= 또는 <=여야 합니다.')
        _identifier(requirement.get('id'), '요구사항 id')
        if isinstance(requirement.get('kpi'), (dict, list)):
            raise ValueError('요구사항: kpi는 지표 이름이어야 합니다.')
        _number(requirement.get('threshold'), -1e9, 1e9, '요구사항 기준값')
    return merged
