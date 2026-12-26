"""Records and lists of C++ as plain data of Python, for files, digests, JSON and answers that are read later.

A record of the day engine (`foundation.native.RecordView`) behaves like a dict and a list of it like a list, but
`isinstance(value, dict)` and a deep copy that has to stand still ask for the real thing. Whoever hands a part of a running day
on (the recorder, a checkpoint, a page that is encoded after the session's lock) hands `plain(part)` on.
"""
from collections.abc import Mapping, Sequence
import json


def plain(value):
    """`value` with dicts and lists of its own all the way down. Also the `default` of `json.dumps`."""
    if isinstance(value, Mapping):
        return {key: plain(inner) for key, inner in value.items()}
    if isinstance(value, Sequence) and not isinstance(value, (str, bytes, bytearray)):
        return [plain(inner) for inner in value]
    return value


def let_json_write_records(library):
    """`json.dumps` writes a record of `library` down as the dict or the list it behaves like. Scripts written for the Python
    engine hand its rules and forecasts to json as they are."""
    earlier = json.JSONEncoder.default

    def default(self, value):
        if type(value).__module__.partition('.')[0] == library and isinstance(value, (Mapping, Sequence)):
            return plain(value)
        return earlier(self, value)

    json.JSONEncoder.default = default
