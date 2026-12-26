"""How the event loop hears that a day that flies itself has made a heartbeat."""
import asyncio
import socket


class DayBell:
    """A pair of connected sockets: the thread of the day sends a byte into one, the event loop reads the other.

    A socket, because the clock of the loop moves in steps of 15.6 ms on Windows, and `call_soon_threadsafe` would make the
    thread wait for the Python lock.
    """

    def __init__(self, session):
        self.session = session
        self.ear, self.hammer = socket.socketpair()
        self.ear.setblocking(False)
        self.hammer.setblocking(False)
        self.waiting = None
        session.set_bell(self.hammer.fileno())

    async def heard(self, timeout):
        """Returns when it has rung since the last call, or after `timeout` seconds."""
        if self.waiting is None:
            # Kept from call to call: a read that is given up may have taken the byte with it.
            self.waiting = asyncio.ensure_future(asyncio.get_running_loop().sock_recv(self.ear, 4096))
        done, _ = await asyncio.wait({self.waiting}, timeout=timeout)
        if done:
            finished, self.waiting = self.waiting, None
            if finished.cancelled() or finished.exception() is not None:
                await asyncio.sleep(min(timeout, .1))  # it cannot ring any more

    async def close(self):
        # In this order. Windows gives the number of a closed socket to the next connection, which must not get the byte.
        self.session.set_bell(None)
        if self.waiting is not None:
            self.waiting.cancel()
            await asyncio.gather(self.waiting, return_exceptions=True)
        self.ear.close()
        self.hammer.close()
