"""Design snapshots remain coherent, complete, and independent of operation state."""
import base64
import copy
import csv
import io
import json
import zipfile
from pathlib import Path

import pytest
from PIL import Image, ImageDraw
from docx import Document
from fastapi import FastAPI
from fastapi.testclient import TestClient

from communication.web.domains.uam.design_report_routes import create_design_report_router
from data.reports.design_report_files import DesignReportFiles
from digital_twin.model_library.vertiport_layout import validate_definition, generate_layout
from user_application.apps.web_dashboard.domains.uam.design_reports import (
    BUILD_LOCK, DesignReports, ReportBusy, ReportConflict, data_files, decode_images)

ROOT = Path(__file__).resolve().parents[3]


def port(identifier, latitude, group, name=None):
    p = validate_definition({'id': identifier, 'name': name or identifier, 'latitude': latitude, 'longitude': 129.1 if latitude < 36 else 127.0,
                             'gates': 4, 'fatos': [{'role': 'both'}], 'group': group})
    return dict(p, layout=generate_layout(p))


@pytest.fixture
def setup(tmp_path):
    ports = [port('VP001', 35.6, '울산'), port('VP002', 37.5, '수도권'), port('VP003', 35.61, '울산 실증')]
    nodes = [{'id': 'WP1', 'name': '=1+1', 'latitude': 35.605, 'longitude': 129.1, 'altitude_m': 304.8, 'altitude_reference': 'agl'},
             {'id': 'WP2', 'name': '서울', 'latitude': 37.51, 'longitude': 127.0, 'altitude_m': 350.52, 'altitude_reference': 'msl'},
             {'id': 'WP3', 'name': '독립', 'latitude': 33.4, 'longitude': 126.5, 'altitude_m': 304.8, 'altitude_reference': 'agl'}]
    links = [{'id': 'L1', 'from': 'fato:VP001:F1', 'to': 'WP1', 'segment': 'C', 'width_m': None},
             {'id': 'L2', 'from': 'WP1', 'to': 'fato:VP003:F1', 'segment': 'G', 'width_m': None},
             {'id': 'L3', 'from': 'fato:VP002:F1', 'to': 'WP2', 'segment': 'C', 'width_m': None}]
    versions = [0, 0]
    reports = DesignReports(vertiports=lambda: ports, nodes=lambda: nodes, links=lambda: links, version=lambda: tuple(versions),
                            files=DesignReportFiles(tmp_path / 'reports'),
                            boundaries_path=ROOT / 'user_application/web/domains/uam/planning/geography/korea_cities_20260701.json')
    app = FastAPI()
    app.include_router(create_design_report_router(reports))
    return reports, TestClient(app), ports, nodes, links, versions


def image():
    output = io.BytesIO()
    im = Image.new('RGB', (800, 600), 'white')
    ImageDraw.Draw(im).rectangle((100, 100, 700, 500), fill='#687987')
    im.save(output, 'PNG')
    return base64.b64encode(output.getvalue()).decode()


def test_whole_network_keeps_isolated_points_and_separates_components(setup):
    reports, _, ports, nodes, links, _ = setup
    original = copy.deepcopy([ports, nodes, links])
    snap = reports.snapshot({})
    assert len(snap['sections']) == 3
    assert sorted(n['id'] for s in snap['sections'] for n in s['nodes']) == ['WP1', 'WP2', 'WP3']
    assert [ports, nodes, links] == original
    snap['ports'][0]['layout']['fatos'].clear()
    assert ports[0]['layout']['fatos']


def test_selection_keeps_reachable_waypoints_but_not_other_decks(setup):
    snap = setup[0].snapshot({'port_ids': ['VP001']})
    assert [p['id'] for p in snap['ports']] == ['VP001']
    assert [n['id'] for n in snap['sections'][0]['nodes']] == ['WP1']
    assert [l['id'] for l in snap['sections'][0]['links']] == ['L1']
    assert snap['sections'][0]['fatos'][0]['vertiport'] == 'VP001'


@pytest.mark.parametrize('selection', [{'port_ids': []}, {'port_ids': ['VP001', 'VP001']}, {'port_ids': ['missing']},
                                      {'kind': 'unknown'}, {'title': 'bad\x00title'}])
def test_invalid_or_stale_selections_are_not_silently_replaced(setup, selection):
    with pytest.raises(ValueError):
        setup[0].snapshot(selection)


def test_revision_tracks_source_change_and_rejects_mixed_images(setup):
    reports, _, ports, _, _, versions = setup
    snap = reports.snapshot({})
    assert reports.snapshot({})['revision'] == snap['revision']
    ports[0]['name'] = 'changed'
    versions[0] += 1
    with pytest.raises(ReportConflict):
        reports.build({}, snap['revision'], {})


def test_capture_retries_a_concurrent_edit(setup):
    reports, _, _, _, _, versions = setup
    original = reports.nodes
    calls = []
    def editing():
        calls.append(1)
        if len(calls) == 1:
            versions[1] += 1
        return original()
    reports.nodes = editing
    assert reports.snapshot({})['ports']
    assert len(calls) == 2


def test_unstable_store_never_publishes_a_snapshot(setup):
    reports = setup[0]
    values = iter(range(20))
    reports.version = lambda: next(values)
    with pytest.raises(ReportConflict):
        reports.snapshot({})


def test_csv_precision_formula_escaping_and_geojson_from_same_snapshot(setup):
    snap = setup[0].snapshot({})
    files = data_files(snap)
    rows = list(csv.DictReader(io.StringIO(files['data/waypoints.csv'].decode('utf-8-sig'))))
    wp = next(r for r in rows if r['id'] == 'WP1')
    assert wp['name'] == "'=1+1"
    assert float(wp['latitude']) == 35.605
    assert next(r for r in rows if r['id'] == 'WP2')['altitude_reference'] == 'msl'
    assert '=1+1' in files['data/snapshot.json'].decode()
    features = json.loads(files['data/network.geojson'])['features']
    assert sum(f['geometry']['type'] == 'LineString' for f in features) == 3
    assert len(list(csv.DictReader(io.StringIO(files['data/fato_endpoints.csv'].decode('utf-8-sig'))))) == 3


@pytest.mark.parametrize('images', [{}, {'VP001': 'not-png'}, {'VP001': image(), 'extra': image()}])
def test_images_must_exactly_match_selected_facilities(setup, images):
    with pytest.raises(ValueError):
        decode_images(images, setup[2][:1], 'vertiports')


def test_routes_do_not_require_webgl_images(setup):
    assert decode_images({}, setup[2], 'routes') == {}
    with pytest.raises(ValueError):
        decode_images({'VP001': image()}, setup[2], 'routes')


def test_concurrent_build_is_bounded(setup):
    BUILD_LOCK.acquire()
    try:
        with pytest.raises(ReportBusy):
            setup[0].build({}, 'x' * 64, {})
    finally:
        BUILD_LOCK.release()


def test_actual_word_and_zip_download_round_trip(setup):
    reports, client, ports, nodes, links, _ = setup
    audit_events = []
    # Match the composition root callback signature, including its positional kind.
    def audit(kind, **detail):
        audit_events.append((kind, detail))
    reports.audit = audit
    original = copy.deepcopy([ports, nodes, links])
    selection = {'kind': 'combined', 'port_ids': ['VP001'], 'title': '울산 설계 보고서'}
    response = client.post('/api/simulation/design-reports/snapshot', json=selection)
    assert response.status_code == 200
    snap = response.json()
    response = client.post('/api/simulation/design-reports/build', json={**selection, 'revision': snap['revision'], 'images': {'VP001': image()}})
    assert response.status_code == 200, response.text
    result = response.json()
    assert audit_events == [('design_report_created', {
        'report_id': result['report_id'], 'report_kind': 'combined',
        'ports': 1, 'revision': snap['revision']})]
    word = client.get(result['word_url'])
    archive = client.get(result['assets_url'])
    assert word.status_code == archive.status_code == 200
    assert 'attachment' in word.headers['Content-Disposition']
    assert word.headers['Cache-Control'] == 'no-store'
    doc = Document(io.BytesIO(word.content))
    assert doc.core_properties.title == '울산 설계 보고서'
    assert len(doc.inline_shapes) == 2
    assert all(shape.height <= 6.11 * 914400 for shape in doc.inline_shapes)
    for paragraph in doc.paragraphs:
        if paragraph._p.xpath('.//wp:inline'):
            assert paragraph.paragraph_format.line_spacing == 1.0, 'Exact text line height clips inline figures in Word'
    with zipfile.ZipFile(io.BytesIO(archive.content)) as z:
        assert z.testzip() is None
        assert z.read('report.docx') == word.content
        assert 'figures/figure_001_layout.svg' in z.namelist()
        assert json.loads(z.read('data/snapshot.json'))['revision'] == snap['revision']
    assert [ports, nodes, links] == original


def test_wire_validation_and_download_path_boundaries(setup):
    _, client, *_ = setup
    assert client.get('/api/simulation/design-reports/catalog').json()['counts']['ports'] == 3
    assert client.post('/api/simulation/design-reports/snapshot', json={'kind': 'invalid'}).status_code == 422
    assert client.post('/api/simulation/design-reports/build', content=b'not-json').status_code == 422
    assert client.get('/api/simulation/design-reports/' + '0' * 32 + '/word').status_code == 404
    assert setup[0].files.download('../outside', 'word') is None
    assert setup[0].files.download('0' * 32, '../manifest.json') is None
