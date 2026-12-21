"""Optional WDDM counters for an isolated operations benchmark.

One independent reading for all adapters, two for the Edge instance under
test. Never subtract one from the other: a surface shared by two processes
may appear in both. Neither process identifiers nor names are recorded.
"""
import ctypes
import re
from contextlib import contextmanager
from ctypes import wintypes


def device_fields(ids, dedicated, shared, adapters):
    def memory(rows):
        total = 0
        for key, amount in rows:
            pid = re.match(r"pid_(\d+)_", key)
            if pid and int(pid.group(1)) in ids:
                total += amount
        return total

    device = sum(value for _, value in adapters)
    browser = memory(dedicated)
    if device <= 0 or browser <= 0:
        raise ValueError("Missing GPU counters for the active browser")
    return dict(adapter_dedicated_bytes=device, browser_dedicated_bytes=browser,
                browser_shared_bytes=memory(shared))


class _LargeValue(ctypes.Structure):
    _fields_ = [("status", wintypes.DWORD), ("value", ctypes.c_longlong)]


class _Item(ctypes.Structure):
    _fields_ = [("name", ctypes.c_wchar_p), ("counter", _LargeValue)]


@contextmanager
def gpu_samples(browser):
    """Yield a sampler tied to this benchmark browser only. Windows, PDH."""
    driver = ctypes.WinDLL("pdh")
    session = browser.new_browser_cdp_session()
    query = wintypes.HANDLE()

    def checked(code):
        if code:
            raise OSError(f"Windows GPU counter error {code & 0xffffffff:#x}")

    def bind(path):
        handle = wintypes.HANDLE()
        checked(driver.PdhAddEnglishCounterW(query, path, 0, ctypes.byref(handle)))
        return handle

    def values(handle):
        # PDH_FMT_LARGE returns byte counts without rounding to a float.
        size, count = wintypes.DWORD(), wintypes.DWORD()
        get = driver.PdhGetFormattedCounterArrayW
        args = (handle, 0x400, ctypes.byref(size), ctypes.byref(count))
        code = get(*args, None) & 0xffffffff
        if code != 0x800007d2:  # PDH_MORE_DATA
            checked(code)
            return
        buffer = ctypes.create_string_buffer(size.value)
        checked(get(*args, buffer))
        items = ctypes.cast(buffer, ctypes.POINTER(_Item))
        for i in range(count.value):
            item = items[i]
            if item.counter.status in (0, 1):
                yield item.name, item.counter.value

    try:
        checked(driver.PdhOpenQueryW(None, 0, ctypes.byref(query)))
        dedicated = bind(r"\GPU Process Memory(*)\Dedicated Usage")
        shared = bind(r"\GPU Process Memory(*)\Shared Usage")
        adapters = bind(r"\GPU Adapter Memory(*)\Dedicated Usage")

        def sample():
            # Re-read after a navigation or a GPU process replacement.
            processes = session.send("SystemInfo.getProcessInfo")["processInfo"]
            checked(driver.PdhCollectQueryData(query))
            return device_fields({proc["id"] for proc in processes},
                                 values(dedicated), values(shared), values(adapters))

        yield sample
    finally:
        if query.value:
            driver.PdhCloseQuery(query)
        session.detach()
