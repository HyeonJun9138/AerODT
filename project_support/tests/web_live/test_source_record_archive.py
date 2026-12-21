"""Saved provider copies outlast a lost or damaged newest copy.

When the provider refuses or cannot be reached, the satellites are drawn from
what was last received. That copy must not hang on a single file: a cleanup or
a crash mid-write used to leave nothing to draw from (2026-11-20).
"""
import gzip
import json
from datetime import datetime, timezone

from data.ingestion.saved_gp import load_saved_gp
from data.ingestion.source_records import SourceRecords

DAY = 86400.0
FIRST = datetime(2026, 11, 17, 3, 0, tzinfo=timezone.utc).timestamp()
ELEMENTS = [{"OBJECT_NAME": "PROBE", "NORAD_CAT_ID": 900001, "EPOCH": "2026-11-17T00:00:00"}]


def test_each_received_copy_is_also_kept_as_that_days_archive(tmp_path):
    SourceRecords(tmp_path).register("celestrak", ELEMENTS, FIRST, format="celestrak_gp", persist=True)
    assert (tmp_path / "celestrak.json").exists()
    archive = tmp_path / "archive/celestrak-20261117.json.gz"
    with gzip.open(archive, "rt", encoding="utf-8") as stream:
        document = json.load(stream)
    assert document["items"] == ELEMENTS and document["received_time"] == FIRST
    saved = load_saved_gp(archive)
    assert saved.received_time == FIRST and list(saved.payload)[0]["NORAD_CAT_ID"] == 900001, \
        "an archive opens as a saved GP catalogue"


def test_only_the_last_few_days_are_kept_and_a_day_keeps_its_newest_copy(tmp_path):
    records = SourceRecords(tmp_path, archive_days=3)
    for day in range(5):
        records.register("celestrak", ELEMENTS, FIRST + day * DAY, format="celestrak_gp", persist=True)
        records.register("celestrak", ELEMENTS + [{"NORAD_CAT_ID": day}], FIRST + day * DAY + 7200,
                         format="celestrak_gp", persist=True)
    names = [path.name for path in records.archives("celestrak")]
    assert names == ["celestrak-20261121.json.gz", "celestrak-20261120.json.gz", "celestrak-20261119.json.gz"]
    with gzip.open(records.archives("celestrak")[0], "rt", encoding="utf-8") as stream:
        assert json.load(stream)["received_time"] == FIRST + 4 * DAY + 7200


def test_a_missing_newest_copy_falls_back_to_the_newest_archive(tmp_path):
    SourceRecords(tmp_path).register("celestrak", ELEMENTS, FIRST, format="celestrak_gp", persist=True)
    (tmp_path / "celestrak.json").unlink()
    restored = SourceRecords(tmp_path).restore("celestrak")
    assert restored is not None and restored.received_time == FIRST
    assert restored.format == "celestrak_gp" and list(restored.payload)[0]["OBJECT_NAME"] == "PROBE"


def test_a_damaged_newest_copy_falls_back_too(tmp_path):
    records = SourceRecords(tmp_path)
    records.register("celestrak", ELEMENTS, FIRST, format="celestrak_gp", persist=True)
    (tmp_path / "celestrak.json").write_text("{ cut off mid-wri", encoding="utf-8")
    restored = SourceRecords(tmp_path).restore("celestrak")
    assert restored is not None and restored.received_time == FIRST


def test_a_damaged_archive_is_skipped_for_an_older_whole_one(tmp_path):
    records = SourceRecords(tmp_path)
    records.register("celestrak", ELEMENTS, FIRST, format="celestrak_gp", persist=True)
    records.register("celestrak", ELEMENTS, FIRST + DAY, format="celestrak_gp", persist=True)
    (tmp_path / "celestrak.json").unlink()
    (tmp_path / "archive/celestrak-20261118.json.gz").write_bytes(b"not gzip")
    restored = SourceRecords(tmp_path).restore("celestrak")
    assert restored is not None and restored.received_time == FIRST


def test_nothing_saved_is_still_nothing(tmp_path):
    assert SourceRecords(tmp_path).restore("celestrak") is None


def test_a_source_whose_name_extends_another_keeps_its_own_archives(tmp_path):
    records = SourceRecords(tmp_path, archive_days=1)
    records.register("celestrak-extra", ELEMENTS, FIRST, format="celestrak_gp", persist=True)
    records.register("celestrak", ELEMENTS, FIRST, format="celestrak_gp", persist=True)
    records.register("celestrak", ELEMENTS, FIRST + DAY, format="celestrak_gp", persist=True)
    assert [path.name for path in records.archives("celestrak-extra")] == ["celestrak-extra-20261117.json.gz"]
    assert [path.name for path in records.archives("celestrak")] == ["celestrak-20261118.json.gz"]
