"""Run the six-lens optical model outside the flight and HTTP process."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, closing, contextmanager
import importlib
import logging
import multiprocessing
from multiprocessing.connection import wait
from multiprocessing.shared_memory import SharedMemory
from pathlib import Path
import sys
import sysconfig
import threading


def _load_optical_runtime():
    # A Windows installation can keep DirectML alongside the dashboard's CPU
    # runtime. Only the model process loads it, and only for its own Python ABI.
    if sys.platform != "win32" or "onnxruntime" in sys.modules:
        return
    package = Path(__file__).resolve().parents[4] / "project_support/environment/drone_optical_dml"
    abi = f"cp{sys.version_info.major}{sys.version_info.minor}"
    platform = sysconfig.get_platform().replace("-", "_").lower()
    tag = f"Tag: {abi}-{abi}-{platform}"
    if not any(tag in wheel.read_text(encoding="utf8").splitlines()
               for wheel in package.glob("onnxruntime_directml-*.dist-info/WHEEL")):
        return
    sys.path.insert(0, str(package))
    try:
        importlib.import_module("onnxruntime")
    except (ImportError, OSError):
        sys.path.remove(str(package))
        for name in tuple(sys.modules):
            if name == "onnxruntime" or name.startswith("onnxruntime."):
                del sys.modules[name]


def _serve(messages, model, parking):
    from .camera_instances import WideTrafficDetector

    _load_optical_runtime()
    detectors = {}
    prepare = threading.Lock()

    def detector_for(high_vehicles):
        if high_vehicles not in detectors:
            try:
                detectors[high_vehicles] = WideTrafficDetector(model, parking_observer_path=parking,
                                                              high_vehicles=high_vehicles)
            except Exception as error:
                if not high_vehicles:
                    raise
                logging.getLogger(__name__).warning("High-altitude vehicle checkpoint unavailable: %s", error)
                detectors[True] = detector_for(False)
        return detectors[high_vehicles]

    def infer(reply, name, length, rgba, rgb_tiles, high_vehicles=False):
        with reply:
            try:
                with prepare:
                    detector = detector_for(high_vehicles)
                # A reused inference request can retain its NumPy input after
                # returning. Give it immutable pixels independent of the IPC slot.
                with closing(SharedMemory(name=name)) as block, block.buf[:length] as source:
                    pixels = source.tobytes()
                result = detector.detect(pixels, rgba=rgba, rgb_tiles=rgb_tiles)
                answer = ("ok", result)
            except FileNotFoundError as error:
                answer = ("missing", str(error))
            except (ValueError, OSError) as error:
                answer = ("invalid", str(error))
            except Exception as error:
                answer = ("error", str(error))
            try:
                reply.send(answer)
            except (EOFError, OSError):
                pass  # The requesting dashboard has already disconnected.

    with messages, ThreadPoolExecutor(max_workers=4, thread_name_prefix="wide-rgb") as pool:
        while True:
            try:
                request = messages.recv()
            except (EOFError, OSError):
                return
            if request is None:
                return
            pool.submit(infer, *request)


class WideCameraProcess:
    def __init__(self, model, parking):
        self.model = model
        self.parking = parking
        self.context = multiprocessing.get_context("spawn")
        self.lock = threading.Lock()
        self.slots = threading.BoundedSemaphore(4)
        self.buffers = []
        self.buffer_epoch = 0
        self.process = self.sender = None

    @contextmanager
    def _input(self, data):
        # A sustained RGB stream reuses the same few OS mappings. An upload
        # owns its mapping until its particular model request returns.
        with self.slots:
            with self.lock:
                epoch = self.buffer_epoch
                pixels = self.buffers.pop() if self.buffers else None
            if pixels is not None and pixels.size < len(data):
                pixels.close()
                pixels.unlink()
                pixels = None
            if pixels is None:
                pixels = SharedMemory(create=True, size=len(data))
            try:
                pixels.buf[:len(data)] = data
                yield pixels
            finally:
                with self.lock:
                    if epoch == self.buffer_epoch:
                        self.buffers.append(pixels)
                        pixels = None
                if pixels is not None:
                    pixels.close()
                    pixels.unlink()

    def _dispatch(self, request):
        with self.lock:
            if self.process is None or not self.process.is_alive():
                if self.sender is not None:
                    self.sender.close()
                    self.process.join()
                receiver, self.sender = self.context.Pipe(duplex=False)
                self.process = self.context.Process(target=_serve, args=(receiver, self.model, self.parking),
                                                    name="AeroDT wide camera inference", daemon=True)
                try:
                    self.process.start()
                except Exception:
                    self.sender.close()
                    self.sender = self.process = None
                    raise
                finally:
                    receiver.close()
            self.sender.send(request)
            return self.process

    def detect(self, data, *, rgba=False, rgb_tiles=False, high_vehicles=False):
        if not data:
            raise ValueError("Empty wide camera exposure")
        with self._input(data) as pixels, ExitStack() as stack:
            result, reply = self.context.Pipe(duplex=False)
            stack.enter_context(result)
            with reply:
                process = self._dispatch((reply, pixels.name, len(data), rgba, rgb_tiles, high_vehicles))
            # Each request has its own reply pipe. Finishing a newer exposure
            # first cannot substitute its detections for the older exposure.
            ready = wait((result, process.sentinel), timeout=30)
            if result not in ready:
                self._stop(process)
                raise RuntimeError("Wide camera inference did not respond")
            try:
                state, content = result.recv()
            except (OSError, EOFError) as error:
                self._stop(process)
                raise RuntimeError("Wide camera inference stopped") from error
            if state == "missing":
                raise FileNotFoundError(content)
            if state == "invalid":
                raise ValueError(content)
            if state != "ok":
                raise RuntimeError(content)
            return content

    def _stop(self, process):
        with self.lock:
            if process is None or process is not self.process:
                return
            self.sender.close()
            if process.is_alive():
                process.join(1)
            if process.is_alive():
                process.terminate()
            process.join()
            self.sender = self.process = None

    def close(self):
        self._stop(self.process)
        with self.lock:
            self.buffer_epoch += 1
            idle, self.buffers = self.buffers, []
        for pixels in idle:
            pixels.close()
            pixels.unlink()
