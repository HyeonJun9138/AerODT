#!/usr/bin/env python3
"""Reference execution target for the SDC operations link (wire version 1).

Run this on an engineering model or a verification PC and name its address in the twin.
It only computes: for every view of the satellite's situation the twin sends, it answers
with the commands the operating functions want carried out. The functions are the stand-in
rules in sdc_operating_functions.py, kept next to this file; replace `decide` with the real
operating software and the rest stays as it is. Standard library only.

    python reference_operations_sw.py --port 47001 --name EM-1

One twin connection at a time is served per accept; several twins may connect. There is no
authentication and no encryption: laboratory networks only.
"""
import argparse
import asyncio
import json
import os
import time

try:
    import sdc_operating_functions as functions
except ImportError:  # inside the AeroDT repository the rules live with the twin
    from solutions.satellite.mission_simulation import standin_functions as functions

PROTOCOL, VERSION = 'sdc-ops-link', 1
MAX_LINE_BYTES = 262144
FUNCTIONS = ['mission_composition', 'observation_analysis', 'storage_placement', 'transmission_control']


def status(load):
    return {'cpu_load': round(load, 3), 'memory_mb': 0, 'temperature_c': 0.0, 'clock_unix_ms': int(time.time() * 1000)}


async def serve(reader, writer, name, think_s, quiet):
    peer = writer.get_extra_info('peername')
    busy = 0.0

    def send(message):
        writer.write(json.dumps(message, ensure_ascii=False, separators=(',', ':')).encode() + b'\n')

    try:
        send({'type': 'hello', 'name': name, 'software': 'reference_operations_sw/1', 'functions': FUNCTIONS})
        while True:
            line = await reader.readline()
            if not line:
                break
            message = json.loads(line)
            kind = message.get('type')
            if kind == 'hello':
                if message.get('protocol') != PROTOCOL or message.get('version') != VERSION:
                    raise ValueError('unsupported protocol')
                if not quiet:
                    print(f'{name}: twin {peer} for {message.get("satellite_id")}', flush=True)
                send({'type': 'status', **status(busy)})
            elif kind == 'input':
                started = time.perf_counter()
                commands = functions.decide(message)
                if think_s:
                    await asyncio.sleep(think_s)   # stands in for the time real computing takes
                busy += 0.3 * (min(1.0, (time.perf_counter() - started) / 1.0) - busy)
                send({'type': 'result', 'seq': message['seq'], 'commands': commands, 'status': status(busy)})
            elif kind == 'ack' and not quiet and message.get('rejected'):
                print(f'{name}: refused {message["rejected"]}', flush=True)
            await writer.drain()
    except (ConnectionError, ValueError, KeyError, json.JSONDecodeError) as error:
        if not quiet:
            print(f'{name}: connection ended ({type(error).__name__}: {error})', flush=True)
    finally:
        writer.close()


async def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('--host', default='127.0.0.1', help='address to listen on (0.0.0.0 for every interface)')
    parser.add_argument('--port', type=int, default=47001)
    parser.add_argument('--name', default=os.environ.get('SDC_TARGET_NAME', 'REF-1'))
    parser.add_argument('--think', type=float, default=0.0, help='seconds each answer is held, as computing time')
    parser.add_argument('--quiet', action='store_true')
    arguments = parser.parse_args()
    server = await asyncio.start_server(
        lambda reader, writer: serve(reader, writer, arguments.name, arguments.think, arguments.quiet),
        arguments.host, arguments.port, limit=MAX_LINE_BYTES)
    if not arguments.quiet:
        print(f'{arguments.name}: listening on {arguments.host}:{arguments.port}', flush=True)
    async with server:
        await server.serve_forever()


if __name__ == '__main__':
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
