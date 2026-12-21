"""Studies made in the OpsSim studios, kept one file a studio.

A study is whatever a studio saves as one piece of work (a drawing with its
settings). The Data layer owns the file and the numbering; the model library
validates what goes in and everything else is derived on read.
"""
import json
import threading
from datetime import datetime, timezone
from pathlib import Path

from .identifiers import highest, number_of, numbered


class StudyRecords:
    """`prefix` numbers the studies (VD001, RD001, ...); a deleted number is never handed out again."""

    def __init__(self, path, prefix):
        self._path = Path(path)
        self._prefix = prefix
        self._lock = threading.Lock()
        self._records, self._issued = self._load()

    def _load(self):
        if not self._path.is_file():
            return [], 0
        try:
            document = json.loads(self._path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return [], 0
        items = document.get("studies") if isinstance(document, dict) else None
        records = [dict(item) for item in items if isinstance(item, dict) and item.get("id")] if items else []
        issued = document.get("id_sequence") if isinstance(document, dict) else None
        return records, max(issued if isinstance(issued, int) else 0,
                            highest(self._prefix, (item["id"] for item in records)))

    def _save(self):
        self._path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self._path.with_suffix(".tmp")
        temporary.write_text(json.dumps({"schema_version": 1, "id_sequence": self._issued, "studies": self._records},
                                        ensure_ascii=False, indent=2), encoding="utf-8")
        temporary.replace(self._path)

    @staticmethod
    def _now():
        return datetime.now(timezone.utc).isoformat(timespec="seconds")

    def list(self):
        with self._lock:
            return [dict(item) for item in self._records]

    def get(self, identifier):
        with self._lock:
            return next((dict(item) for item in self._records if item["id"] == identifier), None)

    def create(self, study):
        with self._lock:
            record = dict(study)
            record["id"] = numbered(self._prefix, (item["id"] for item in self._records), issued=self._issued)
            self._issued = number_of(self._prefix, record["id"])
            record["created_at"] = record["updated_at"] = self._now()
            self._records.append(record)
            self._save()
            return dict(record)

    def update(self, identifier, study):
        with self._lock:
            for index, item in enumerate(self._records):
                if item["id"] == identifier:
                    record = dict(study, id=identifier, created_at=item.get("created_at", self._now()),
                                  updated_at=self._now())
                    self._records[index] = record
                    self._save()
                    return dict(record)
            return None

    def delete(self, identifier):
        with self._lock:
            before = len(self._records)
            self._records = [item for item in self._records if item["id"] != identifier]
            if len(self._records) == before:
                return False
            self._save()
            return True
