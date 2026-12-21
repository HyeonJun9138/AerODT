"""Stopping the test receiver while a sender is still connected.

The operator's stop has to take effect even when the sending device keeps its
socket open: that is the ordinary case, a phone that goes on streaming."""
import asyncio
import json

from communication.twinning_tcp import TcpAttitudeReceiver


def message(seq=1):
    return json.dumps(dict(version=1, device_id='iphone_01', seq=seq, sent_at_unix_ms=1000,
                           attitude=dict(roll_deg=1., pitch_deg=2., yaw_deg=3.))).encode() + b'\n'


def test_stop_does_not_wait_for_a_connected_sender_to_leave():
    async def run():
        received = []
        receiver = TcpAttitudeReceiver(received.append)
        await receiver.start('127.0.0.1', 0)
        port = receiver.port
        reader, writer = await asyncio.open_connection('127.0.0.1', port)
        writer.write(message()); await writer.drain()
        for _ in range(100):
            if received:
                break
            await asyncio.sleep(.01)
        assert received, 'the sender was being received'
        # The sender does not close. Stop must still finish, and soon.
        await asyncio.wait_for(receiver.stop(), 2)
        assert receiver.server is None and not receiver.links
        assert await asyncio.wait_for(reader.read(), 2) == b'', 'the sender is told by the socket closing'
        writer.close()
        # The port is free again at once: the next start can use it.
        await receiver.start('127.0.0.1', port)
        await asyncio.wait_for(receiver.stop(), 2)
    asyncio.run(run())
