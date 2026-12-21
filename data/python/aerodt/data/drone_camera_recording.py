"""Indexed, append-only storage for the original four-lens camera packets and their observation headers."""
from contextlib import ExitStack
from hashlib import sha256
import json
from pathlib import Path
import re
from struct import Struct

from .run_logger import RunLogger


ENTRY = Struct("<IdQIQI32s")
APPLICATION = "drone_camera_recording"
INDEX = "camera_index.bin"
FRAMES = "camera_packets.bin"
OBSERVATIONS = "camera_observations.bin"


class CameraRecording:
    def __init__(self, workspace, session):
        self.log = RunLogger(workspace, APPLICATION, {"session": session, "format": 1})
        self.run_id = self.log.run_id
        self.files = ExitStack()
        self.count = 0
        self.last = None
        try:
            # Create the index last, after both streams are available to a reader.
            self.packets, self.observations, self.index = (
                self.files.enter_context((self.log.run_dir / name).open("xb", buffering=0))
                for name in (FRAMES, OBSERVATIONS, INDEX)
            )
        except OSError as error:
            self.files.close()
            self.log.finish("failed", str(error))
            raise

    def append(self, packet, sequence, time, observation):
        if self.last and (sequence <= self.last[0] or time < self.last[1]):
            raise ValueError("Camera frame order changed")
        entry = ENTRY.pack(sequence, time, self.packets.tell(), len(packet),
                           self.observations.tell(), len(observation), sha256(packet).digest())
        for stream, value in ((self.packets, packet), (self.observations, observation), (self.index, entry)):
            if stream.write(value) != len(value):
                raise OSError("Incomplete camera recording write")
        self.count += 1
        self.last = (sequence, time)

    def finish(self, status="completed", error=None):
        self.files.close()
        self.log.log("camera_capture", "Closed the camera packet index", data={"frames": self.count})
        self.log.finish(status, error)


class DroneCameraRecordings:
    def __init__(self, workspace):
        self.workspace = Path(workspace)
        self.runs = self.workspace / "logs/runs"

    def start(self, session):
        return CameraRecording(self.workspace, session)

    def _directory(self, run_id):
        if not re.fullmatch(r"[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}", run_id):
            raise FileNotFoundError("Unknown camera recording")
        directory = self.runs / run_id
        manifest = json.loads((directory / "manifest.json").read_bytes())
        if manifest.get("application") != APPLICATION or manifest.get("metadata", {}).get("format") != 1:
            raise FileNotFoundError("Unknown camera recording")
        return directory, manifest

    def _entries(self, directory):
        # An interrupted final packet or observation never becomes seekable until its index row is complete.
        raw = (directory / INDEX).read_bytes()
        packet_bytes = (directory / FRAMES).stat().st_size
        observation_bytes = (directory / OBSERVATIONS).stat().st_size
        entries = []
        next_packet = next_observation = 0
        for entry in ENTRY.iter_unpack(raw[:len(raw) // ENTRY.size * ENTRY.size]):
            seq, time, start, size, obs, obs_size, _ = entry
            if (start != next_packet or obs != next_observation or start+size > packet_bytes
                    or obs+obs_size > observation_bytes or
                    (entries and (seq <= entries[-1][0] or time < entries[-1][1]))):
                break
            entries.append(entry)
            next_packet, next_observation = start+size, obs+obs_size
        return entries

    def describe(self, run_id, with_frames=True):
        directory, manifest = self._directory(run_id)
        entries = self._entries(directory)
        result = dict(run_id=run_id, status=manifest["status"], started_at=manifest["started_at"], count=len(entries),
                      bytes=entries[-1][2]+entries[-1][3] if entries else 0,
                      first_s=entries[0][1] if entries else None, last_s=entries[-1][1] if entries else None)
        if with_frames:
            result["frames"] = [[row[0], row[1]] for row in entries]
        return result

    def recent(self):
        records = sorted(self.runs.glob("*/" + INDEX), reverse=True)
        result = []
        for index in records:
            try:
                result.append(self.describe(index.parent.name, with_frames=False))
            except FileNotFoundError:
                continue
            if len(result) == 50:
                break
        return result

    def frame(self, run_id, number):
        directory, _ = self._directory(run_id)
        if number < 0:
            raise IndexError
        with (directory / INDEX).open("rb") as index:
            index.seek(number * ENTRY.size)
            raw = index.read(ENTRY.size)
        if len(raw) != ENTRY.size:
            raise IndexError
        _, _, start, size, _, _, digest = ENTRY.unpack(raw)
        with (directory / FRAMES).open("rb") as packets:
            if start + size > packets.seek(0, 2):
                raise ValueError("Incomplete camera packet")
            packets.seek(start)
            packet = packets.read(size)
        if len(packet) != size or sha256(packet).digest() != digest:
            raise ValueError("Camera recording checksum mismatch")
        return packet, digest.hex()

    def navigation(self, run_id, start, count):
        directory, _ = self._directory(run_id)
        entries = self._entries(directory)[start:start+count]
        result = []
        with (directory / OBSERVATIONS).open("rb") as observations:
            for _, time, _, _, offset, size, _ in entries:
                observations.seek(offset)
                envelope = json.loads(observations.read(size)) if size else {}
                sensors = envelope.get("sensors") if envelope.get("version") == 2 else None
                result.append([time, sensors])
        return result
