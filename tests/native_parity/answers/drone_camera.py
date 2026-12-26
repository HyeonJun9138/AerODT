"""The camera of the drone room: pictures from the flight to the screen, recorded, read back, their states, refusals."""
import struct

WEIGHT = 2
AT = '/api/v1/drone'
KEY_PICTURE = b'\0\0\0\1\x67a\0\0\1\x68b\0\0\1\x65c'


def jpeg(sequence, observation=b''):
    held = b'' if not observation else b'\xff\xef' + struct.pack('>H', len(observation) + 6) + b'ADTC' + observation
    return struct.pack('<4sId', b'DRV1', sequence, sequence / 25) + b'\xff\xd8' + held + b'test\xff\xd9'


def avc(sequence, picture=KEY_PICTURE):
    about = b'{"version":2,"sensors":{"imu":"sample"}}'
    return struct.pack('<4sIdI', b'DRV2', sequence, sequence / 25, len(about)) + about + picture


async def pair(s, key, query=''):
    source = await s.socket(f'{AT}/reality-view/{key}/publisher{query}', 'camera')
    screen = await s.socket(f'{AT}/reality-view/{key}/receiver{query}', 'screen')
    await screen.receive(2)
    return source, screen


async def story(s):
    await s.get(f'{AT}/camera-recordings', label='none yet')
    for address in ('short/publisher', f'{"a" * 32}/watcher', f'{"G" * 32}/receiver'):
        await (await s.socket(f'{AT}/reality-view/{address}', 'refused')).close()
    await (await s.socket(f'{AT}/reality-view/{"a" * 32}/receiver', 'elsewhere', origin='http://elsewhere')).close()
    source, screen = await pair(s, 'a' * 32)
    await (await s.socket(f'{AT}/reality-view/{"a" * 32}/receiver', 'a second screen')).receive(2)
    await screen.send('record')
    started = await screen.receive(3)
    for number in range(1, 9):
        await screen.send('next' if number % 3 else 'next2')
        await source.receive(2)
        await source.send(jpeg(number, b'{"frame":%d,"position":[1.5,2.25,%d]}' % (number, number * 3)))
        await screen.receive(2)
        await s.wait(.04)
    await screen.send('stop-recording')
    await screen.receive(3)
    await source.send(b'too short')
    await source.receive(2)
    await screen.receive(2)
    await screen.close()
    source, screen = await pair(s, 'b' * 32, '?intra=avc')
    await screen.send('record')
    second = await screen.receive(3)
    for number in range(1, 5):
        await screen.send('next')
        await source.receive(2)
        await source.send(avc(number))
        await screen.receive(2)
    await screen.send('jpeg')
    await screen.send('next')
    await source.receive(2)
    await source.send(jpeg(9))
    await screen.receive(2)
    await screen.send('dance')
    await screen.receive(2)
    await source.receive(2)
    await source.close()
    await s.wait(1)
    await s.get(f'{AT}/camera-recordings')
    for message in (started, second):
        name = str(message).partition(':')[2] or 'none'
        for address in ('', '/frames/0', '/frames/3', '/frames/99', '/frames/0/image', '/frames/99/image', '/navigation?start=0&count=8', '/navigation?start=2&count=1', '/navigation?start=0&count=900', '/navigation'):
            await s.get(f'{AT}/camera-recordings/{name}{address}')
    for address in ('none', 'none/frames/0', 'none/frames/0/image', 'none/navigation?start=0&count=1', 'none/frames/x'):
        await s.get(f'{AT}/camera-recordings/{address}')
