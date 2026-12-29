"""The terminal's modelled parts (blender/terminal_kit_parts.py, build_terminal_kit.py): the record names the files it
was made from, publishing again gives the same bytes, and the parts keep their budget."""
from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools/visual_assets'))
import build_terminal_kit as kit  # noqa: E402

RECORD = json.loads((kit.HOME / 'manifest.json').read_bytes())


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def test_the_record_names_the_very_files_it_was_made_from():
    assert RECORD['source']['sha256'] == digest(kit.HOME / 'source/parts.glb')
    assert (ROOT / RECORD['source']['model']).exists()
    for name, sha in RECORD['furniture'].items():
        assert digest(kit.FURNITURE / name) == sha, name
    assert (kit.HOME / 'README.md').exists()


def test_publishing_again_gives_the_same_bytes():
    for path, data in kit.publish().items():
        assert path.read_bytes() == data, path.name
    for part, path in (('rooms', kit.HOME / RECORD['rooms']['file']), ('outside', ROOT / RECORD['outside']['file'])):
        assert RECORD[part]['bytes'] == path.stat().st_size
        assert RECORD[part]['sha256'] == digest(path)


def test_the_parts_keep_their_budget():
    assert RECORD['rooms']['bytes'] < 2_300_000
    assert RECORD['outside']['bytes'] < 420_000
    inside, outside = RECORD['rooms']['triangles'], RECORD['outside']['triangles']
    for name, count in inside.items():
        if name.endswith('__far'):
            assert count < inside[name[:-5]], name
    # These stand in dozens round one deck.
    for name in ('mullion_out', 'sill_out', 'mast_foot', 'strut_head', 'strut_foot', 'floodlight'):
        assert outside[name] <= 260, (name, outside[name])


def test_the_script_text_is_plain_data_with_unix_line_ends():
    page = kit.SCRIPT.read_bytes()
    assert b'\r' not in page
    assert page.count(b'export const') == 2
