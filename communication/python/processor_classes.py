"""Which logical processors are fast and which are efficient, and pinning a thread to them.

Windows reports an efficiency class for every CPU set; on a hybrid CPU the
performance cores carry the higher class. A caller that wants a busy thread on
a performance core reads the sets here and pins its own thread to them.
Nothing here raises. On another OS, on a CPU with a single class, or when
Windows refuses, the answer is None or False and the thread stays wherever the
scheduler puts it.
"""
import ctypes as C
import os

_CPU_SET_INFORMATION = 0      # CPU_SET_INFORMATION_TYPE.CpuSetInformation
_PROCESS_POWER_THROTTLING = 4  # PROCESS_INFORMATION_CLASS.ProcessPowerThrottling
_EXECUTION_SPEED = 0x1         # PROCESS_POWER_THROTTLING_EXECUTION_SPEED
_kernel32 = None


def _kernel():
    global _kernel32
    if os.name != 'nt':
        return None
    if _kernel32 is None:
        try:
            kernel = C.WinDLL('kernel32', use_last_error=True)
            kernel.GetSystemCpuSetInformation.argtypes = [C.c_void_p, C.c_ulong, C.POINTER(C.c_ulong),
                                                          C.c_void_p, C.c_ulong]
            kernel.GetSystemCpuSetInformation.restype = C.c_int
            kernel.SetThreadSelectedCpuSets.argtypes = [C.c_void_p, C.POINTER(C.c_ulong), C.c_ulong]
            kernel.SetThreadSelectedCpuSets.restype = C.c_int
            kernel.GetCurrentThread.restype = C.c_void_p
            kernel.GetCurrentProcess.restype = C.c_void_p
            kernel.SetProcessInformation.argtypes = [C.c_void_p, C.c_int, C.c_void_p, C.c_ulong]
            kernel.SetProcessInformation.restype = C.c_int
        except (OSError, AttributeError):
            return None
        _kernel32 = kernel
    return _kernel32


def _cpu_sets():
    """(id, group, logical index, physical index, efficiency class) of every CPU set, or None."""
    kernel = _kernel()
    if kernel is None:
        return None
    try:
        need = C.c_ulong(0)
        kernel.GetSystemCpuSetInformation(None, 0, C.byref(need), None, 0)
        if not need.value:
            return None
        buffer = (C.c_ubyte * need.value)()
        if not kernel.GetSystemCpuSetInformation(buffer, need, C.byref(need), None, 0):
            return None
        data, rows, offset = bytes(buffer)[:need.value], [], 0
        # SYSTEM_CPU_SET_INFORMATION: Size, Type, then Id (4), Group (2),
        # LogicalProcessorIndex, CoreIndex, LastLevelCacheIndex, NumaNodeIndex,
        # EfficiencyClass (1 byte each).
        while offset + 8 <= len(data):
            size = int.from_bytes(data[offset:offset + 4], 'little')
            if size < 19 or offset + size > len(data):
                return None
            if int.from_bytes(data[offset + 4:offset + 8], 'little') == _CPU_SET_INFORMATION:
                rows.append((int.from_bytes(data[offset + 8:offset + 12], 'little'),
                             int.from_bytes(data[offset + 12:offset + 14], 'little'),
                             data[offset + 14], data[offset + 15], data[offset + 18]))
            offset += size
        return tuple(rows) or None
    except Exception:  # noqa: BLE001 - an OS query that fails leaves every thread unpinned
        return None


def _classes():
    """{efficiency class: one tuple of CPU set ids per physical processor}, or None unless hybrid."""
    rows = _cpu_sets()
    if not rows:
        return None
    classes = {}
    for ident, group, _logical, physical, efficiency in sorted(rows, key=lambda row: (row[1], row[3], row[2])):
        classes.setdefault(efficiency, {}).setdefault((group, physical), []).append(ident)
    if len(classes) < 2:
        return None
    return {efficiency: tuple(tuple(ids) for ids in units.values()) for efficiency, units in classes.items()}


def performance_sets():
    """CPU set ids of the most performant class, one tuple per physical processor; None unless hybrid."""
    classes = _classes()
    return classes[max(classes)] if classes else None


def efficiency_sets():
    """CPU set ids of every less performant class, one tuple per physical processor; None unless hybrid."""
    classes = _classes()
    if not classes:
        return None
    top = max(classes)
    return tuple(ids for efficiency in sorted(classes) if efficiency != top for ids in classes[efficiency])


def scenario_worker_counts(logical, requested_workers, performance_units):
    """Return the shared native pool size and the subset for heavy aircraft."""
    logical = max(1, int(logical))
    automatic_workers = min(24, max(1, logical - max(2, logical // 4)))
    workers = min(logical, requested_workers or automatic_workers)
    # Leave one performance core for the dispatch thread and at least
    # two thirds of the pool for the other aircraft.
    fast_workers = max(0, min(workers // 3, int(performance_units) - 1))
    return workers, fast_workers


def pin_current_thread(ids):
    """Limit the calling thread to these CPU sets. False when that is not possible."""
    kernel = _kernel()
    if kernel is None:
        return False
    try:
        ids = [int(ident) for ident in ids or ()]
        if not ids:
            return False
        selected = (C.c_ulong * len(ids))(*ids)
        return bool(kernel.SetThreadSelectedCpuSets(kernel.GetCurrentThread(), selected, len(ids)))
    except Exception:  # noqa: BLE001 - an unpinned thread is the fallback, not an error
        return False


class _PowerThrottlingState(C.Structure):
    _fields_ = [('Version', C.c_ulong), ('ControlMask', C.c_ulong), ('StateMask', C.c_ulong)]


def opt_out_power_throttling():
    """Ask Windows not to run this process at efficiency (EcoQoS) speed. False when refused."""
    kernel = _kernel()
    if kernel is None:
        return False
    try:
        state = _PowerThrottlingState(1, _EXECUTION_SPEED, 0)
        return bool(kernel.SetProcessInformation(kernel.GetCurrentProcess(), _PROCESS_POWER_THROTTLING,
                                                 C.byref(state), C.sizeof(state)))
    except Exception:  # noqa: BLE001 - the default scheduling stays in force
        return False
