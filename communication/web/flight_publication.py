"""Own each fixed-step flight on one worker while the main loop handles WebSockets."""

import asyncio
from concurrent.futures import ThreadPoolExecutor
from contextvars import copy_context
from contextlib import suppress
from threading import Lock


# The calibrated receiver retains at most 520 samples across exposures.
_MAX_IMU = 520


class FlightPublication:
    def __init__(self, socket, *, coalesce=True):
        self.socket = socket
        self.coalesce = coalesce
        self.network = asyncio.get_running_loop()
        self.available = asyncio.Event()
        self.sending = asyncio.Lock()
        self.lock = Lock()
        self.latest = None
        self.physics = self.driving = None
        self.stopped = False

    async def receive_json(self):
        read = asyncio.run_coroutine_threadsafe(self.socket.receive_json(), self.network)
        return await asyncio.wrap_future(read)

    async def _send(self, packet):
        async with self.sending:
            await self.socket.send_json(packet)

    async def send_json(self, packet):
        if not self.coalesce or packet['type'] != 'state':
            write = asyncio.run_coroutine_threadsafe(self._send(packet), self.network)
            return await asyncio.wrap_future(write)
        with self.lock:
            previous = self.latest
            if previous and previous['state'].get('camera_imu'):
                # Only an unsent pose can be superseded. Carry its inertial
                # samples forward, without changing the photo history's state.
                state = packet['state']
                samples = [*previous['state']['camera_imu'], *state.get('camera_imu', ())]
                packet = {**packet, 'state': {**state, 'camera_imu': samples[-_MAX_IMU:]}}
            self.latest = packet
        if previous is None:
            self.network.call_soon_threadsafe(self.available.set)

    async def write_states(self):
        while True:
            await self.available.wait()
            self.available.clear()
            with self.lock:
                packet, self.latest = self.latest, None
            if packet:
                await self._send(packet)

    async def run_physics(self, drive, open_flight, start):
        with self.lock:
            if self.stopped:
                return
            self.physics = asyncio.get_running_loop()
            self.driving = asyncio.current_task()
        try:
            await drive(self, open_flight, start)
        except asyncio.CancelledError:
            pass
        finally:
            with self.lock:
                self.physics = self.driving = None

    def stop(self):
        with self.lock:
            self.stopped = True
            if self.physics:
                self.physics.call_soon_threadsafe(self.driving.cancel)


async def publish_independently(socket, drive, open_flight, start, *, coalesce=True):
    link = FlightPublication(socket, coalesce=coalesce)
    owner = ThreadPoolExecutor(max_workers=1, thread_name_prefix='civil-flight')
    # The native runtime is created, stepped and closed on this one thread.
    def fly():
        asyncio.run(link.run_physics(drive, open_flight, start))

    # run_in_executor does not propagate the authenticated request context. Snapshot
    # it separately for each socket so the flight sees only the pilot's own catalogue.
    physics = link.network.run_in_executor(owner, copy_context().run, fly)
    # Only the camera stream may supersede a queued frame. Else the worker
    # awaits publication so that phase changes and requested rates arrive in order.
    writers = [asyncio.create_task(link.write_states())] if coalesce else []
    try:
        done, _ = await asyncio.wait((physics, *writers), return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            task.result()
    finally:
        link.stop()
        for writer in writers:
            writer.cancel()
        try:
            await asyncio.gather(*writers, return_exceptions=True)
            with suppress(asyncio.CancelledError):
                await asyncio.shield(physics)
        finally:
            owner.shutdown(wait=False)
