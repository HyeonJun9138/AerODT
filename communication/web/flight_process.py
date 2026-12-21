"""One live flight per Python interpreter for CPU-bound KP-2 simulators.

Only the owning web thread touches the parent end of this private pipe. The
child opens and closes the native plant, controller and log. Neither native
handles nor socket objects cross the process boundary.
"""

import asyncio
from contextlib import suppress
from multiprocessing import get_context
from types import SimpleNamespace


def _serve(pipe, factory, args, kwargs):
    from communication.web.flight_session import _advance_steps

    flight = None
    failure = None
    loop = asyncio.new_event_loop()

    def step_batch(last_time, boundary, speed, budget_s):
        return loop.run_until_complete(_advance_steps(flight, last_time, boundary, speed, budget_s))

    try:
        try:
            flight = factory(*args, **kwargs)
        except (TypeError, ValueError) as error:
            pipe.send(("invalid", str(error), 1))
            return
        pipe.send(("ok", (flight.logger.run_id if flight.logger else None,
                          flight.profile.get("mass_kg")), flight.playback_speed))
        commands = {
            "snapshot": flight.snapshot, "instruments": flight.instruments, "step": flight.step,
            "step_batch": step_batch,
            "set_input": flight.set_input, "clear_input": flight.clear_input,
            "capture": flight.capture, "action": flight.action,
        }
        while True:
            operation, params = pipe.recv()
            if operation == "close":
                failure, = params
                break
            try:
                result = commands[operation](*params)
            except (TypeError, ValueError) as error:
                if operation not in ("set_input", "capture", "action"):
                    raise
                pipe.send(("invalid", str(error), flight.playback_speed))
            else:
                pipe.send(("ok", result, flight.playback_speed))
    except (EOFError, OSError):
        failure = "Flight connection closed"
    except Exception as error:
        failure = str(error)
        with suppress(OSError):
            pipe.send(("failed", None, 1))
        raise
    finally:
        try:
            if flight is not None:
                flight.close(failure)
        finally:
            pipe.close()
            loop.close()


def open_flight_process(factory, *args, **kwargs):
    # Spawn even on POSIX. Forking a running dashboard would inherit live
    # connections, library locks and the mutable state of unrelated flights.
    context = get_context("spawn")
    reader, child = context.Pipe()
    process = context.Process(target=_serve, args=(child, factory, args, kwargs),
                              name="civil-vdt", daemon=True)
    try:
        process.start()
    except BaseException:
        reader.close()
        raise
    finally:
        child.close()
    flight = _FlightProcess(process, reader)
    try:
        run_id, mass = flight.receive(timeout=60.)
        flight.logger = SimpleNamespace(run_id=run_id) if run_id else None
        flight.profile = {"mass_kg": mass}
        return flight
    except BaseException:
        flight.close("Flight initialization failed")
        raise


class _FlightProcess:
    def __init__(self, process, pipe):
        self.process, self.pipe = process, pipe
        self.playback_speed = 1

    def receive(self, timeout=10.):
        try:
            if not self.pipe.poll(timeout):
                raise RuntimeError("Flight process timed out")
            status, result, self.playback_speed = self.pipe.recv()
        except (EOFError, OSError) as error:
            raise RuntimeError("Flight process disconnected") from error
        if status == "invalid":
            raise ValueError(result)
        if status != "ok":
            raise RuntimeError("Flight process failed")
        return result

    def _call(self, operation, *params):
        if self.pipe.closed:
            raise RuntimeError("Flight is closed")
        try:
            self.pipe.send((operation, params))
        except OSError as error:
            raise RuntimeError("Flight process disconnected") from error
        return self.receive()

    def instruments(self):
        return self._call("instruments")

    def snapshot(self):
        return self._call("snapshot")

    def action(self, name, value=None):
        self._call("action", name, value)

    def set_input(self, axes):
        self._call("set_input", axes)

    def clear_input(self):
        self._call("clear_input")

    def capture(self, frame):
        self._call("capture", frame)

    def step(self, elapsed_s):
        return self._call("step", elapsed_s)

    def step_batch(self, last_time, boundary, speed, budget_s):
        # Keep intermediate telemetry in the child. Only the previous time
        # and phase markers are needed to preserve takeoff, landing and holds.
        return self._call("step_batch", last_time, boundary, speed, budget_s)

    def close(self, error=None):
        if self.pipe.closed:
            return
        with suppress(OSError):
            self.pipe.send(("close", (error,)))
        self.pipe.close()
        # Let the owner flush its record even if the browser left mid-flight.
        self.process.join(5.)
        if self.process.is_alive():
            self.process.terminate()
            self.process.join(2.)
        if self.process.is_alive():
            self.process.kill()
            self.process.join()
        self.process.close()
