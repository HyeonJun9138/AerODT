"""Open the live drone reality view in a dedicated browser session."""

import ctypes
from ctypes import wintypes
import os
from pathlib import Path
import struct
import subprocess
import sys
import webbrowser

import psutil


VIEW = "?course=campus_lakeside&layout=service&traffic=crossing&level=low#/drone/ai_labs/reality_view"


def performance_processors():
    """Find the fastest CPU class available to this process on Windows."""
    if sys.platform != "win32":
        return []

    enumerate_sets = ctypes.WinDLL("kernel32", use_last_error=True).GetSystemCpuSetInformation
    enumerate_sets.argtypes = (
        ctypes.c_void_p, wintypes.ULONG, ctypes.POINTER(wintypes.ULONG),
        wintypes.HANDLE, wintypes.ULONG,
    )
    enumerate_sets.restype = wintypes.BOOL
    capacity = wintypes.ULONG()
    enumerate_sets(None, 0, ctypes.byref(capacity), None, 0)
    records = ctypes.create_string_buffer(capacity.value)
    if not enumerate_sets(records, capacity.value, ctypes.byref(capacity), None, 0):
        raise ctypes.WinError(ctypes.get_last_error())

    header = struct.Struct("<II")
    cpu_set = struct.Struct("<IH5B")
    processors = {}
    offset = 0
    # SYSTEM_CPU_SET_INFORMATION is variable-size. CpuSet starts after Size
    # and Type, and the logical processor index is relative to its group.
    while offset + header.size <= capacity.value:
        size, kind = header.unpack_from(records, offset)
        if size < header.size or offset + size > capacity.value:
            return []
        if kind == 0 and size >= header.size + cpu_set.size:
            _, group, index, _, _, _, efficiency = cpu_set.unpack_from(records, offset + header.size)
            if group != 0:
                return []
            processors[index] = efficiency
        offset += size

    allowed = set(psutil.Process().cpu_affinity()) & processors.keys()
    classes = {processors[index] for index in allowed}
    if len(classes) < 2:
        return []
    fastest = max(classes)
    return sorted(index for index in allowed if processors[index] == fastest)


def open_reality_browser(url, workspace):
    location = url + VIEW
    if sys.platform != "win32":
        webbrowser.open(location)
        return

    installations = (os.environ.get(name) for name in ("ProgramFiles(x86)", "ProgramFiles"))
    edge = next((path for root in installations if root
                 if (path := Path(root) / "Microsoft/Edge/Application/msedge.exe").is_file()), None)
    if edge is None:
        webbrowser.open(location)
        return

    profile = workspace / "browser_profiles" / "drone_reality_view"
    profile.mkdir(parents=True, exist_ok=True)
    cores = performance_processors()
    command = [str(edge), f"--user-data-dir={profile}", "--no-first-run", f"--app={location}"]
    if not cores:
        subprocess.Popen(command)
        return

    # Windows passes affinity to the new Edge process and its children.
    launcher = psutil.Process()
    previous = launcher.cpu_affinity()
    launcher.cpu_affinity(cores)
    try:
        subprocess.Popen(command)
    finally:
        launcher.cpu_affinity(previous)


if __name__ == "__main__":
    try:
        open_reality_browser(sys.argv[1], Path(sys.argv[2]))
    except (AttributeError, OSError, psutil.Error):
        webbrowser.open(sys.argv[1] + VIEW)
