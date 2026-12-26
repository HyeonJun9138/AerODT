"""The door, the passengers, the charger and the pilot on the deck, round an aircraft on its stand. In C++: src/manual_ground.cpp."""
from pathlib import Path

from foundation.native import load

_native = load('manual_ground')
STRAY_METRES, NOTICE_SECONDS = _native.STRAY_METRES, _native.NOTICE_SECONDS
distance, offset = _native.distance, _native.offset


def _asset_record(plan, workspace):
    """What is known of the aircraft model, as text; empty for one that has no model here."""
    asset = plan.get('aircraft', {}).get('asset_id', '')
    if workspace and asset and all(c.isalnum() or c == '_' for c in asset):
        path = Path(workspace)/'models/visual_assets/aircraft/civilian'/asset/'asset.json'
        if path.is_file():
            return path.read_text(encoding='utf-8')
    return ''


class ManualGround(_native.ManualGround):
    def __init__(self, plan, records=(), decks=(), origin=None, workspace=None):
        self.records = {r['id']: r for r in records if isinstance(r, dict) and 'id' in r}
        self.decks, self.origin = decks, origin
        super().__init__(plan, self.records, decks, origin, _asset_record(plan, workspace))
