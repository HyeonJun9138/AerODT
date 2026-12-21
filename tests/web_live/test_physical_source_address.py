"""Where the Twin may be told to read observations from, and who may say so."""
import asyncio

import httpx
import pytest
from fastapi import FastAPI

from communication.web.domains.uam.physical_uam_routes import create_physical_uam_router, source_address
from data.settings.physical_source import PhysicalSourceSettings
from user_application.apps.web_dashboard.domains.uam.input.physical_input import PhysicalInput


def test_an_address_on_this_pc_a_private_network_or_a_vpn_is_accepted():
    for url in ('http://127.0.0.1:18770', 'http://10.0.0.5:8770', 'http://172.16.4.9:8770', 'http://172.31.255.1:65535',
                'http://192.168.0.12:8770', 'http://100.64.3.2:1024'):
        assert source_address(url) == url
    assert source_address('http://192.168.0.12:08770') == 'http://192.168.0.12:8770', 'one spelling is kept'


def test_names_public_hosts_metadata_addresses_and_anything_but_plain_http_are_refused():
    for url in ('http://remote.example:8770', 'http://8.8.8.8:8770', 'http://169.254.169.254:8770', 'http://172.32.0.1:8770',
                'http://0.0.0.0:8770', 'http://224.0.0.1:8770', 'http://192.168.0.300:8770', 'http://192.168.000.012:8770', 'https://192.168.0.12:8770',
                'http://192.168.0.12:80', 'http://192.168.0.12:70000', 'http://192.168.0.12:8770/path', 'http://192.168.0.12',
                'http://[::1]:8770', 'file:///etc/hosts', '', None, 5):
        with pytest.raises(ValueError):
            source_address(url)


def test_the_source_is_set_and_taken_away_only_from_this_pc(tmp_path):
    async def run():
        path = tmp_path / 'source.json'
        feed = PhysicalInput('', lambda: True, lambda: False, {}, PhysicalSourceSettings(path))
        app = FastAPI(); app.include_router(create_physical_uam_router(feed))
        def client(address):
            return httpx.AsyncClient(transport=httpx.ASGITransport(app=app, client=(address, 1234)), base_url='http://test')
        async with client('192.168.0.50') as remote:
            assert (await remote.put('/api/live/uam/source', json={'source_url': 'http://192.168.0.12:8770'})).status_code == 403
            assert (await remote.delete('/api/live/uam/source')).status_code == 403
        async with client('127.0.0.1') as local:
            answer = await local.put('/api/live/uam/source', json={'source_url': 'http://192.168.0.12:8770'})
            assert answer.status_code == 200 and answer.json()['source_url'] == 'http://192.168.0.12:8770'
            assert PhysicalSourceSettings(path).read() == 'http://192.168.0.12:8770'
            refused = await local.put('/api/live/uam/source', json={'source_url': 'http://8.8.8.8:8770'})
            assert refused.status_code == 422 and '내부망' in refused.json()['message']
            assert feed.url == 'http://192.168.0.12:8770', 'a refused address changes nothing'
            foreign = await local.delete('/api/live/uam/source', headers={'Origin': 'https://foreign.example'})
            assert foreign.status_code == 403 and feed.url
            gone = await local.delete('/api/live/uam/source')
            assert gone.status_code == 200 and gone.json()['source_url'] == ''
            assert PhysicalSourceSettings(path).read('http://127.0.0.1:1') == '', 'and stays away after a restart'
    asyncio.run(run())
