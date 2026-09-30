"""Simulation data storage: the flights that were run, and replaying them.

A run is what the simulation engine produced — the plan it flew and the state
of the vehicle at every tick — kept on disk so it outlives the page that asked
for it. This is the same shelf a live flight's states would land on; the only
difference is who put them there.

Each run is its own folder: a manifest that can be listed cheaply, and bounded
JSONL state parts beside it, so replaying reads files rather than re-running a
simulation. A long run never grows one unbounded state file and does not have
to be held in memory to be listed. Storage only: nothing here flies anything
or decides what a state means.
"""
import json
import os
import uuid
from datetime import datetime, timezone
from pathlib import Path

SCHEMA_VERSION = 1
MANIFEST = "manifest.json"
STATES = "states.jsonl"  # Legacy V1 run, read-only compatibility.
STATES_DIRECTORY = "states"
STATE_PART_STEM = "part-"
PLAN = "plan.json"
# Both persisted and downloaded state logs divide at this uncompressed
# boundary. ZIP compression happens in the delivery adapter afterwards.
STATE_EXPORT_CHUNK_BYTES = 8 * 1024 * 1024


def _now():
    return datetime.now(timezone.utc)


class FlightRuns:
    """The stored simulation runs under `directory`."""

    def __init__(self, directory, *, state_chunk_bytes=STATE_EXPORT_CHUNK_BYTES):
        self.directory = Path(directory)
        if not isinstance(state_chunk_bytes, int) or state_chunk_bytes <= 0:
            raise ValueError("state_chunk_bytes must be a positive integer")
        self.state_chunk_bytes = state_chunk_bytes

    # ---- writing ----------------------------------------------------------
    def create(self, plan, states, summary, *, label=None, clock=_now):
        """Keep one run and answer its manifest. The states are written first
        and the manifest last, so a run that is being listed is a run that is
        complete: a crash half way through leaves a folder without a manifest,
        which `list` skips rather than reporting as a short flight."""
        stamp = clock()
        run_id = f"{stamp:%Y%m%dT%H%M%SZ}-{uuid.uuid4().hex[:8]}"
        folder = self.directory / run_id
        folder.mkdir(parents=True, exist_ok=True)
        state_files, state_count = self._write_states(folder, states)
        (folder / PLAN).write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")
        departure, arrival = plan.get("departure") or {}, plan.get("arrival") or {}
        manifest = {
            "schema_version": SCHEMA_VERSION,
            "run_id": run_id,
            # To the microsecond: two runs asked for in the same second still
            # order, and `list` sorts by this rather than by the random suffix
            # the folder name ends with.
            "created_at": stamp.isoformat().replace("+00:00", "Z"),
            "label": label or f"{departure.get('name', '')} → {arrival.get('name', '')}".strip(" →"),
            "vehicle": plan.get("vehicle") or {},
            "departure": departure,
            "arrival": arrival,
            "totals": plan.get("totals") or {},
            "summary": dict(summary or {}),
            "state_storage": {
                "format": "jsonl",
                "directory": STATES_DIRECTORY,
                "files": state_files,
                "parts": len(state_files),
                "states": state_count,
                "chunk_max_bytes": self.state_chunk_bytes,
            },
        }
        (folder / MANIFEST).write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
        return manifest

    def _write_states(self, folder, states):
        """Persist bounded JSONL parts while consuming ``states`` once."""
        directory = folder / STATES_DIRECTORY
        directory.mkdir()
        names, count = [], 0
        output = None
        size = 0
        try:
            for state in states:
                row = (json.dumps(state, ensure_ascii=False) + "\n").encode("utf-8")
                if output is None or size and size + len(row) > self.state_chunk_bytes:
                    if output is not None:
                        output.close()
                    name = f"{STATE_PART_STEM}{len(names)+1:05d}.jsonl"
                    names.append(f"{STATES_DIRECTORY}/{name}")
                    output = open(directory / name, "wb")
                    size = 0
                output.write(row)
                size += len(row)
                count += 1
            if output is None:
                name = f"{STATE_PART_STEM}00001.jsonl"
                names.append(f"{STATES_DIRECTORY}/{name}")
                (directory / name).write_bytes(b"")
        finally:
            if output is not None:
                output.close()
        return names, count

    # ---- reading ----------------------------------------------------------
    def list(self):
        """Every complete run, newest first."""
        found = []
        try:
            entries = os.listdir(self.directory)
        except OSError:
            return []
        for name in entries:
            manifest = self._manifest(name)
            if manifest is not None:
                found.append(manifest)
        found.sort(key=lambda item: (str(item.get("created_at") or ""), str(item.get("run_id") or "")),
                   reverse=True)
        return found

    def _manifest(self, run_id):
        try:
            return json.loads((self.directory / run_id / MANIFEST).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None

    def get(self, run_id):
        """One run's manifest, or None."""
        return self._manifest(run_id) if self._safe(run_id) else None

    def plan(self, run_id):
        """The plan that was flown, or None."""
        if not self._safe(run_id):
            return None
        try:
            return json.loads((self.directory / run_id / PLAN).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None

    def states(self, run_id, *, since=None, until=None, limit=None):
        """The states of a run, optionally the window between two times. Read a
        line at a time, so asking for ten seconds of a long flight does not
        pull the whole thing into memory."""
        if not self._safe(run_id):
            return []
        found, finished = [], False
        try:
            for path in self._state_paths(run_id):
                with open(path, encoding="utf-8") as file:
                    for line in file:
                        line = line.strip()
                        if not line:
                            continue
                        try:
                            state = json.loads(line)
                        except ValueError:
                            continue
                        time = state.get("t")
                        if since is not None and time is not None and time < since:
                            continue
                        if until is not None and time is not None and time > until:
                            finished = True
                            break
                        found.append(state)
                        if limit is not None and len(found) >= limit:
                            finished = True
                            break
                if finished:
                    break
        except OSError:
            return []
        return found

    def _state_paths(self, run_id):
        """Ordered V2 parts, or the single legacy V1 file."""
        folder = self.directory / run_id
        directory = folder / STATES_DIRECTORY
        try:
            parts = sorted(path for path in directory.glob(f"{STATE_PART_STEM}*.jsonl")
                           if path.is_file())
        except OSError:
            parts = []
        if parts:
            return parts
        legacy = folder / STATES
        return [legacy] if legacy.is_file() else []

    def state_chunks(self, run_id, *, max_bytes=STATE_EXPORT_CHUNK_BYTES):
        """Yield the persisted JSONL log in bounded byte chunks.

        This is deliberately a storage-level operation: callers that archive
        a long sortie do not need to deserialize every StateSnapshot, nor do
        they need to hold the complete run in memory.  A JSONL row is never
        divided between chunks, so every yielded value is independently
        readable as JSON Lines.
        """
        if not self._safe(run_id):
            return
        if not isinstance(max_bytes, int) or max_bytes <= 0:
            raise ValueError("max_bytes must be a positive integer")
        pending = bytearray()
        try:
            for path in self._state_paths(run_id):
                with open(path, "rb") as file:
                    for line in file:
                        if pending and len(pending) + len(line) > max_bytes:
                            yield bytes(pending)
                            pending.clear()
                        pending.extend(line)
        except OSError:
            return
        if pending:
            yield bytes(pending)

    def delete(self, run_id):
        """Remove one run; True when there was one."""
        if not self._safe(run_id):
            return False
        folder = self.directory / run_id
        if not folder.is_dir():
            return False
        for name in (MANIFEST, STATES, PLAN):
            try:
                (folder / name).unlink()
            except OSError:
                pass
        state_directory = folder / STATES_DIRECTORY
        try:
            for path in state_directory.glob(f"{STATE_PART_STEM}*.jsonl"):
                path.unlink()
            state_directory.rmdir()
        except OSError:
            pass
        try:
            folder.rmdir()
        except OSError:
            return False
        return True

    # A run id names a folder, so it may not reach outside the shelf.
    @staticmethod
    def _safe(run_id):
        text = str(run_id or "")
        return bool(text) and "/" not in text and "\\" not in text and not text.startswith(".")
