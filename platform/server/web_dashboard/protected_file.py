"""Per-user protection shared by dashboard and desktop provider settings."""
import ctypes
import os
from pathlib import Path
import tempfile


def protect(payload, *, decrypt=False):
    # Current-user DPAPI only. No machine-wide flag, shell or plaintext file.
    if os.name != "nt":
        raise OSError("Windows account protection unavailable")
    from ctypes import wintypes

    class Blob(ctypes.Structure):
        _fields_ = [("length", wintypes.DWORD), ("data", ctypes.c_void_p)]

    api = ctypes.WinDLL("crypt32", use_last_error=True)
    convert = api.CryptUnprotectData if decrypt else api.CryptProtectData
    pointer = ctypes.POINTER(Blob)
    convert.argtypes = [pointer, ctypes.c_void_p, pointer, ctypes.c_void_p, ctypes.c_void_p,
                        wintypes.DWORD, pointer]
    convert.restype = wintypes.BOOL
    free = ctypes.WinDLL("kernel32").LocalFree
    free.argtypes = [ctypes.c_void_p]
    free.restype = ctypes.c_void_p
    buffer = ctypes.create_string_buffer(payload)
    source = Blob(len(payload), ctypes.addressof(buffer))
    result = Blob()
    try:
        # CRYPTPROTECT_UI_FORBIDDEN makes failure safe for a background portal.
        if not convert(ctypes.byref(source), None, None, None, None, 1, ctypes.byref(result)):
            raise ctypes.WinError(ctypes.get_last_error())
        return ctypes.string_at(result.data, result.length)
    finally:
        ctypes.memset(source.data, 0, source.length)
        if result.data:
            ctypes.memset(result.data, 0, result.length)
            free(result.data)


def save_protected(path, payload):
    """Write only ciphertext to disk on Windows. POSIX mkstemp uses owner-only access."""
    path = Path(path)
    if os.name == "nt":
        sealed = protect(payload)
        if protect(sealed, decrypt=True) != payload:
            raise OSError("Could not verify Windows account protection")
    else:
        sealed = payload
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=path.parent) as folder:
        with tempfile.NamedTemporaryFile(dir=folder, delete=False) as stream:
            stream.write(sealed)
            stream.flush()
            os.fsync(stream.fileno())
        Path(stream.name).replace(path)


def read_protected(path):
    data = path.read_bytes()
    return protect(data, decrypt=True) if os.name == "nt" else data
