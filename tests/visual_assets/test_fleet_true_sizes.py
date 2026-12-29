"""The AirTaxi, Joby S4 and AMVLab drawn at their true size with full-size people in every seat (refit_uam_cabins.py,
2026-12-14: "전체적으로 좀 맞춰주고, 인승도 너가 보고 적절히 최적화해주고").

The Joby is 13.9 m across with its rotors (a 10.7 m wing, a 6.4 m fuselage) and seats its published pilot and four;
the AirTaxi is drawn at the size it always was (10.86 m: its record said 12) and seats a pilot and two; the AMVLab
keeps its 15.8 m and seats a pilot and six. Nobody is drawn smaller to fit a cabin.
"""
from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools/visual_assets'))
import refit_uam_cabins as tool  # noqa: E402
from glb_scene import read_glb, triangles  # noqa: E402

AIRCRAFT = list(tool.PLANS)
SEATED = {'projectairsim_airtaxi': 2, 'joby_s4': 4, 'amvlab_evtol': 6}


def meta(asset_id):
    return json.loads((tool.LIB / asset_id / 'asset.json').read_bytes())


def model(asset_id, which='flown'):
    record = meta(asset_id)
    flight = record['flight_visual']
    name = flight['path'] if which == 'flown' else tool.target_of(asset_id, record).name
    return record, read_glb(tool.LIB / asset_id / name)


def extent(doc, blob, keep=lambda node, material: True):
    points = triangles(doc, blob, keep).reshape(-1, 3)
    return points.max(axis=0) - points.min(axis=0)


def person(doc, blob, name):
    """The figure on an occupant node as the page shows it (full size), in the model's frame."""
    shown = tool.shown_matrices(doc)
    return tool.subtree_points(doc, blob, tool.index_of(doc)[name], shown)


@pytest.mark.parametrize('asset_id', AIRCRAFT)
def test_the_record_names_what_was_written_and_seats_as_many_as_the_plan(asset_id):
    record = meta(asset_id)
    flight, cockpit = record['flight_visual'], record['cockpit']
    refit = flight['cabin_refit']
    assert refit['version'] == tool.VERSION and refit['passengers'] == SEATED[asset_id]
    written = tool.LIB / asset_id / refit['written']['path']
    assert hashlib.sha256(written.read_bytes()).hexdigest() == refit['written']['sha256']
    flown = tool.LIB / asset_id / flight['path']
    assert hashlib.sha256(flown.read_bytes()).hexdigest() == flight['sha256']
    n = SEATED[asset_id]
    assert flight['seats'] == cockpit['passenger_seats'] == n
    assert len(cockpit['seat_nodes']) == len(cockpit['occupant_nodes']) == len(cockpit['viewpoints']) == n
    assert [v['occupant_node'] for v in cockpit['viewpoints']] == cockpit['occupant_nodes']
    assert set(flight['cabin_people']['passengers']) == set(cockpit['occupant_nodes'])
    assert flight['cabin_people'].get('figure_scale', 1.0) == 1.0, 'nobody is drawn smaller to fit'
    assert f'승객 {n})' in flight['size_basis']
    _, (doc, _) = model(asset_id)
    roles = [node.get('extras', {}).get('cabin_role') for node in doc['nodes']]
    assert roles.count('pilot_seat') == 1 and roles.count('passenger_seat') == n


def test_the_joby_is_drawn_at_the_published_s4_size():
    record, (doc, blob) = model('joby_s4')
    flight = record['flight_visual']
    assert flight['display_extent_m'] == 13.9
    assert extent(doc, blob).max() == pytest.approx(flight['measured_extent_m'], abs=1e-3)
    scale = flight['display_extent_m'] / flight['measured_extent_m']
    body = extent(doc, blob, lambda node, material: node == 'AeroDTExport_joby_s4') * scale
    assert 6.2 < body[0] < 6.7, f'fuselage {body[0]:.2f} m (published 6.4 to 7.3)'
    assert 10.4 < body[2] < 11.0, f'wing {body[2]:.2f} m (published 10.7)'
    import joby_airframe_geometry as G
    assert G.M == pytest.approx(flight['measured_extent_m'] / flight['display_extent_m'], rel=1e-6), 'metric UVs at the drawn size'


def test_the_airtaxi_is_drawn_at_the_size_it_always_was_and_says_so():
    record, (doc, blob) = model('projectairsim_airtaxi')
    flight = record['flight_visual']
    assert extent(doc, blob).max() == pytest.approx(flight['measured_extent_m'], abs=1e-5)
    assert flight['display_extent_m'] / flight['measured_extent_m'] == pytest.approx(12 / 8.123138783, rel=1e-6)
    assert flight['display_extent_m'] == pytest.approx(10.86, abs=0.01)


def test_the_amvlab_keeps_its_size():
    flight = meta('amvlab_evtol')['flight_visual']
    assert flight['display_extent_m'] == 15.8 and flight['measured_extent_m'] == pytest.approx(7.351877724)


@pytest.mark.parametrize('asset_id', AIRCRAFT)
def test_every_person_aboard_is_full_size_and_seated_on_the_floor(asset_id):
    record, (doc, blob) = model(asset_id, 'written')
    flight, cockpit = record['flight_visual'], record['cockpit']
    scale = flight['display_extent_m'] / flight['measured_extent_m']
    at = tool.index_of(doc)
    for name in [*cockpit['occupant_nodes'], cockpit['pilot_node']]:
        body = person(doc, blob, name)
        floor = doc['nodes'][at[name]]['translation'][1]
        head = (body[:, 1].max() - floor) * scale
        feet = (body[:, 1].min() - floor) * scale
        across = np.ptp(body[:, 2]) * scale
        assert 1.10 < head < 1.45, f'{name}: a seated head is {head:.2f} m over the floor'
        assert -0.03 < feet < 0.06, f'{name}: feet on the floor ({feet:.3f} m)'
        if name == cockpit['pilot_node']:                       # arms out on the side-stick and the thrust lever: the next test
            shoulders = body[(body[:, 1] > body[:, 1].max() - 0.47 / scale) & (body[:, 1] < body[:, 1].max() - 0.37 / scale)]
            across = np.ptp(shoulders[:, 2]) * scale
            assert 0.40 < across < 0.60, f'{name}: {across:.2f} m across the shoulders'
        else:
            assert 0.40 < across < 0.75, f'{name}: {across:.2f} m across'


@pytest.mark.parametrize('asset_id', AIRCRAFT)
def test_the_pilot_s_hands_are_on_the_grips_and_the_elbows_inside_the_hands(asset_id):
    """The two grips stand 0.83 m apart at the armrest ends (cockpit_layout.py), so a pilot is as wide as the hands on
    them. Nothing else of the arms may stand out: the widest point on either side is the hand, at its grip."""
    import fit_cockpit_module as fit
    record, (doc, blob) = model(asset_id, 'written')
    cockpit = record['cockpit']
    scale = record['flight_visual']['display_extent_m'] / record['flight_visual']['measured_extent_m']
    body = person(doc, blob, cockpit['pilot_node'])
    grips = {name: np.array(cockpit['controls'][name]['anchor']) + np.array(at) / scale for name, at in fit.GRIP.items()}
    assert (grips['stick'] - grips['throttle'])[2] * scale == pytest.approx(0.83, abs=0.005)
    for name, side in (('stick', 1), ('throttle', -1)):
        reach = np.linalg.norm(body - grips[name], axis=1) * scale
        assert reach.min() < 0.035 and (reach < 0.075).sum() > 200, f'{name}: the hand is {reach.min():.3f} m from the grip'
        outer = body[np.argmax(side * body[:, 2])]
        assert np.linalg.norm(outer - grips[name]) * scale < 0.14, f'{name}: the widest point is not the hand'
        assert side * (outer - grips[name])[2] * scale < 0.055, f'{name}: the hand stands out past its grip'
        behind = body[body[:, 0] < grips[name][0] - 0.13 / scale]                                # forearm, elbow, upper arm
        assert (side * (behind - grips[name])[:, 2]).max() * scale < 0.015, f'{name}: the elbow is out past the grip'


@pytest.mark.parametrize('asset_id', AIRCRAFT)
def test_no_two_people_and_no_person_and_another_seat_meet(asset_id):
    record, (doc, blob) = model(asset_id, 'written')
    cockpit = record['cockpit']
    scale = record['flight_visual']['display_extent_m'] / record['flight_visual']['measured_extent_m']
    shown = tool.shown_matrices(doc)
    at = tool.index_of(doc)
    people = {name: person(doc, blob, name)[::7] for name in [*cockpit['occupant_nodes'], cockpit['pilot_node']]}
    seats = dict(zip(['Cabin_pilot', *cockpit['seat_nodes']], [cockpit['pilot_node'], *cockpit['occupant_nodes']]))
    chairs = {seat: tool.subtree_points(doc, blob, at[seat], shown)[::5] for seat in seats}

    def gap(a, b):
        lo, hi = np.maximum(a.min(0), b.min(0)), np.minimum(a.max(0), b.max(0))
        if (lo > hi).any():
            return np.inf
        return float(np.sqrt(((a[:, None, :] - b[None, :, :]) ** 2).sum(-1)).min())
    names = list(people)
    for i, a in enumerate(names):
        for b in names[i + 1:]:
            assert gap(people[a], people[b]) * scale > 0.01, (a, b)
        for seat, occupant in seats.items():
            if occupant != a:
                assert gap(people[a], chairs[seat]) * scale > 0.002, (a, seat)     # a toe by the rail of the seat ahead


@pytest.mark.parametrize('asset_id', AIRCRAFT)
def test_each_eye_is_in_the_head_it_looks_from(asset_id):
    record, (doc, blob) = model(asset_id, 'written')
    cockpit = record['cockpit']
    eyes = {view['occupant_node']: view['eye'] for view in cockpit['viewpoints']}
    if record['flight_visual']['cabin_refit'].get('rows'):
        eyes[cockpit['pilot_node']] = cockpit['eye']
    for name, eye in eyes.items():
        head = person(doc, blob, name)
        head = head[head[:, 1] > head[:, 1].max() - 0.3 * (head[:, 1].max() - head[:, 1].min())]
        assert (np.asarray(eye) > head.min(0) - 0.02).all() and (np.asarray(eye) < head.max(0) + 0.02).all(), name
    for screen in cockpit['screens']:
        assert screen['center'][0] > cockpit['eye'][0], 'the displays are ahead of the pilot'


def test_nothing_aboard_the_joby_reaches_the_skin_drawn_round_it():
    """The cabin rig carries the acquired exterior; publish_joby_airframe.py draws the lofted one round it and draws
    any interior vertex that reaches it back inside. No seat or person is one of them."""
    record, (doc, blob) = model('joby_s4', 'written')
    flight, cockpit = record['flight_visual'], record['cockpit']
    assert not [name for name in flight['airframe']['interior_vertices_drawn_inside_the_skin'] if name.startswith('Cabin_') and not name.startswith('Cabin_liner_')], 'the lining may follow the skin, nobody may'
    skin = tool.JobySkin()
    for name in ['Cabin_pilot', *cockpit['seat_nodes'], *cockpit['occupant_nodes'], cockpit['pilot_node']]:
        points = tool.subtree_points(doc, blob, tool.index_of(doc)[name], tool.shown_matrices(doc))
        assert skin.clearance(points).min() > 0, name


def test_nothing_aboard_the_amvlab_stands_out_of_the_skin_drawn_round_it():
    """As the Joby: judged by the lofted fuselage publish_amvlab_airframe.py draws, not the acquired one still in the rig.
    (The AirTaxi's seats did not move; its hatch panels are cabin parts by name, so a ray cast from its cabin leaves
    through the hatch openings and no such test can judge it.)"""
    import amvlab_airframe_geometry as G
    record, (doc, blob) = model('amvlab_evtol', 'written')
    cockpit = record['cockpit']
    scale = record['flight_visual']['display_extent_m'] / record['flight_visual']['measured_extent_m']
    for name in ['Cabin_pilot', *cockpit['seat_nodes'], *cockpit['occupant_nodes'], cockpit['pilot_node']]:
        points = tool.subtree_points(doc, blob, tool.index_of(doc)[name], tool.shown_matrices(doc))
        assert G.fuselage_inside(points).min() * scale > 0.05, name


def test_the_tool_does_not_refit_a_refitted_cabin():
    for asset_id in AIRCRAFT:
        with pytest.raises(SystemExit, match='already refitted'):
            tool.source_of(asset_id, meta(asset_id), rebuild=False)


@pytest.mark.parametrize('asset_id', AIRCRAFT)
def test_the_tool_writes_the_library_s_file_byte_for_byte(asset_id, tmp_path):
    """From the model and record it pinned (refit_uam_cabins.PINNED), the tool writes what the library holds."""
    pytest.importorskip('open3d')
    refit = meta(asset_id)['flight_visual']['cabin_refit']
    pinned = tool.PINNED / asset_id / f"{refit['source_sha256'][:16]}_{refit['source']}"
    if not pinned.exists():
        pytest.skip('the pinned source is not in this checkout')
    from split_rotor_nodes import write_glb
    doc, blob, *_ = tool.build(asset_id, rebuild=True)
    write_glb(tmp_path / 'out.glb', doc, blob)
    assert hashlib.sha256((tmp_path / 'out.glb').read_bytes()).hexdigest() == refit['written']['sha256']
