"""Aircraft that report from outside: a sender of attitudes on a socket, and the fleet server of the second computer beside the map."""
import asyncio
import json

from given_physical import physical_app

WEIGHT = 5
LIMIT_S = 900
AT, TEST = '/api/live/uam', '/api/twinning-test'
SOURCE = 'http://127.0.0.1:18970'
SETTINGS = {'physical_uam_url': '', 'tick_seconds': .1}
OTHER = {}
PROGRAM = {'operations.local_rule_revision': ('any', 'the fingerprint of the files of the program itself')}
PEER = {word: ('port', 'the port of the sender is a free one of the computer') for word in ('peer', 'peers[*]', 'devices[*].peer', 'messages[*].peer', 'history[*].peer')}


def prepare(root, workspace):
    """Requests to the second computer go straight into its program: no socket, so the clock of the story holds for both."""
    import httpx
    real = httpx.AsyncClient
    OTHER['app'] = physical_app(workspace / 'physical', autostart=True)

    def client(*arguments, **named):
        named.pop('transport', None)
        named['mounts'] = {SOURCE: httpx.ASGITransport(app=OTHER['app'], client=('127.0.0.1', 50001))}
        return real(*arguments, **named)
    httpx.AsyncClient = client


def message(number, device='iphone_01', **changes):
    return json.dumps({'version': 1, 'device_id': device, 'seq': number, 'sent_at_unix_ms': 1000 + 50 * number,
                       'attitude': {'roll_deg': 20. - number, 'pitch_deg': 10. + number / 3, 'yaw_deg': 170. + number * 4 if number < 3 else -176.}, **changes}).encode() + b'\n'


async def story(s):
    # a sender of attitudes
    s.ports.add(18971)
    for address in ('', '/wire', '/history'):
        await s.get(f'{TEST}{address}', label='before')
    await s.get(f'{TEST}/wire', client='10.0.0.7', label='from another computer')
    asset = next(row['asset_id'] for row in (await s.get('/api/visual-assets')).json['assets'] if row['kind'] == 'aircraft')
    for body in ({'host': '127.0.0.1', 'port': 18971, 'asset_id': 'bad'}, {'host': '8.8.8.8', 'port': 18971, 'asset_id': asset}, {'host': '127.0.0.1', 'port': 'x', 'asset_id': asset}, []):
        await s.post(f'{TEST}/start', body)
    for action in ('calibrate', 'stop', 'dance'):
        await s.post(f'{TEST}/{action}', {})
    await s.post(f'{TEST}/stop', {}, headers={'origin': 'http://elsewhere'})
    begun = (await s.post(f'{TEST}/start', {'host': '127.0.0.1', 'port': 18971, 'asset_id': asset})).json
    if begun.get('enabled'):
        reader, writer = await asyncio.open_connection('127.0.0.1', 18971)
        for number in range(1, 7):
            writer.write(message(number))
            await writer.drain()
            count = number

            async def arrived():
                return (await s.get(TEST, keep=False)).json['count'] >= count
            await s.until(arrived, 20)
            await s.wait(.05)
        for address in ('', '/wire', '/history'):
            await s.get(f'{TEST}{address}', label='six came', loose=PEER)
        await s.post(f'{TEST}/calibrate', loose=PEER)
        await s.post(f'{TEST}/select', {'device_id': 'iphone_01'}, loose=PEER)
        await s.post(f'{TEST}/select', {'device_id': ''}, loose=PEER)
        writer.write(message(7))
        await writer.drain()
        await s.until(lambda: seven(s), 20)
        await s.get(TEST, label='after calibration', loose=PEER)
        writer.close()
        await s.wait(3)
        await s.get(TEST, label='silent', loose=PEER)
        await s.post(f'{TEST}/stop', {'operation_id': 'old'}, loose=PEER)
        await s.post(f'{TEST}/stop', {'operation_id': begun.get('operation_id')}, loose=PEER)
        await s.get(TEST, label='stopped', loose=PEER)
    # the fleet server
    inbox, outbox = asyncio.Queue(), asyncio.Queue()
    life = asyncio.create_task(OTHER['app']({'type': 'lifespan', 'asgi': {'version': '3.0'}, 'state': {}}, inbox.get, outbox.put))
    await inbox.put({'type': 'lifespan.startup'})
    s.note('the second program', (await outbox.get())['type'])
    for address in ('', '/alignment', '/calibration-example', '/physical:UAM1', '/none', '/none/track'):
        await s.get(f'{AT}{address}', label='without a source')
    for body in ({'source_url': 'http://8.8.8.8:8770'}, {'source_url': 'https://127.0.0.1:8770'}, {'source_url': 'http://127.0.0.1:80'}, {'source_url': 5}, []):
        await s.put(f'{AT}/source', body)
    await s.put(f'{AT}/source', {'source_url': SOURCE}, client='10.0.0.7', label='from another computer')
    await s.put(f'{AT}/source', {'source_url': SOURCE}, loose=PROGRAM)
    names = []
    for part in range(4):
        await s.wait(5)
        await s.get(AT, label=f'part {part}', loose=PROGRAM)
        world = (await s.get('/api/live/snapshot', label=f'part {part}')).json
        names = [row['entity_id'] for row in world['entities']] or names
        for name in names[:2]:
            for address in (f'{AT}/{name}', f'{AT}/{name}/track', f'/api/live/trajectory/{name}'):
                await s.get(address, label=f'part {part}')
        await s.get('/api/operations/context', label=f'part {part}')
    for body in ({'coast_seconds': 1.5, 'gate_sigma': 4, 'attitude_seconds': .2}, {'coast_seconds': 6}, {'enabled': 1}, {'nothing': 1}, [], {'enabled': False}, {}):
        await s.put(f'{AT}/alignment', body)
    await s.put(f'{AT}/alignment', {}, headers={'origin': 'http://elsewhere'})
    await s.get(f'{AT}/alignment', label='changed')
    await s.wait(5)
    for name in names[:1]:
        await s.get(f'{AT}/{name}', label='with new offsets')
    await s.delete(f'{AT}/source', client='10.0.0.7', label='from another computer')
    await s.delete(f'{AT}/source')
    await s.wait(3)
    await s.get(AT, label='no source again', loose=PROGRAM)
    await inbox.put({'type': 'lifespan.shutdown'})
    await asyncio.wait((life,), timeout=60)


async def seven(s):
    return (await s.get(TEST, keep=False)).json['count'] >= 7
