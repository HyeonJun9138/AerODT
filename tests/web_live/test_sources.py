import asyncio
import httpx
import pytest
from communication.external.satellite.celestrak_source import CelesTrakSource, NotModified
from communication.external.aircraft.opensky_source import OpenSkySource


def client_factory(monkeypatch, handler):
    original = httpx.AsyncClient
    monkeypatch.setattr(httpx, 'AsyncClient', lambda **kwargs: original(**kwargs, transport=httpx.MockTransport(handler)))


GP_CSV = ('OBJECT_NAME,OBJECT_ID,EPOCH,MEAN_MOTION,ECCENTRICITY,INCLINATION,RA_OF_ASC_NODE,ARG_OF_PERICENTER,'
          'MEAN_ANOMALY,EPHEMERIS_TYPE,CLASSIFICATION_TYPE,NORAD_CAT_ID,ELEMENT_SET_NO,REV_AT_EPOCH,BSTAR,'
          'MEAN_MOTION_DOT,MEAN_MOTION_DDOT\r\n'
          'VANGUARD 1,1958-002B,2026-12-19T07:48:49.064544,10.84869164,.18454500,34.2443,225.5254,162.2516,'
          '205.2356,0,U,5,999,218977,-1.0736E-5,-2.3E-7,0\r\n'
          '"STARLINK-1008, TEST",2019-074B,2026-12-19T04:58:08.685408,15.06391223,.00015120,53.0554,76.0831,95.014,'
          '296.9154,0,U,44714,999,39034,.00035561154,3.6E-6,0\r\n')
GP_JSON = [
    {'OBJECT_NAME': 'VANGUARD 1', 'OBJECT_ID': '1958-002B', 'EPOCH': '2026-12-19T07:48:49.064544',
     'MEAN_MOTION': 10.84869164, 'ECCENTRICITY': .184545, 'INCLINATION': 34.2443, 'RA_OF_ASC_NODE': 225.5254,
     'ARG_OF_PERICENTER': 162.2516, 'MEAN_ANOMALY': 205.2356, 'EPHEMERIS_TYPE': 0, 'CLASSIFICATION_TYPE': 'U',
     'NORAD_CAT_ID': 5, 'ELEMENT_SET_NO': 999, 'REV_AT_EPOCH': 218977, 'BSTAR': -1.0736e-05,
     'MEAN_MOTION_DOT': -2.3e-07, 'MEAN_MOTION_DDOT': 0},
    {'OBJECT_NAME': 'STARLINK-1008, TEST', 'OBJECT_ID': '2019-074B', 'EPOCH': '2026-12-19T04:58:08.685408',
     'MEAN_MOTION': 15.06391223, 'ECCENTRICITY': .0001512, 'INCLINATION': 53.0554, 'RA_OF_ASC_NODE': 76.0831,
     'ARG_OF_PERICENTER': 95.014, 'MEAN_ANOMALY': 296.9154, 'EPHEMERIS_TYPE': 0, 'CLASSIFICATION_TYPE': 'U',
     'NORAD_CAT_ID': 44714, 'ELEMENT_SET_NO': 999, 'REV_AT_EPOCH': 39034, 'BSTAR': .00035561154,
     'MEAN_MOTION_DOT': 3.6e-06, 'MEAN_MOTION_DDOT': 0}]


def test_gp_is_asked_for_as_csv_and_read_into_the_records_the_json_reply_carries(monkeypatch):
    """A third of the size for the same fields. The twin, the saved copy and the
    archive go on reading what they always read: one record per object, numbers as numbers."""
    def respond(request):
        assert request.url.params['FORMAT'] == 'CSV'
        assert request.url.params['GROUP'] == 'active'
        assert 'gzip' in request.headers['accept-encoding']
        return httpx.Response(200, text=GP_CSV, headers={'Content-Type': 'text/csv'})
    client_factory(monkeypatch, respond)
    source = CelesTrakSource()
    payload = asyncio.run(source.fetch())
    assert payload == GP_JSON
    assert [type(payload[0][key]) for key in ('NORAD_CAT_ID', 'REV_AT_EPOCH', 'MEAN_MOTION', 'OBJECT_NAME')] == [int, int, float, str]
    assert source.last_transfer['format'] == 'CSV' and source.last_transfer['records'] == 2
    assert source.last_transfer['bytes'] == len(GP_CSV.encode()), 'what the download weighed, for the daily allowance'

    from sgp4 import omm
    from sgp4.api import Satrec
    sat = Satrec()
    omm.initialize(sat, dict(CENTER_NAME='EARTH', REF_FRAME='TEME', TIME_SYSTEM='UTC', MEAN_ELEMENT_THEORY='SGP4', **payload[0]))
    assert sat.satnum == 5 and abs(sat.ecco - .184545) < 1e-12


def test_a_json_reply_to_the_csv_request_is_still_read_without_asking_again(monkeypatch):
    calls = []
    def respond(request):
        calls.append(1)
        return httpx.Response(200, json=GP_JSON)
    client_factory(monkeypatch, respond)
    source = CelesTrakSource()
    assert asyncio.run(source.fetch()) == GP_JSON
    assert calls == [1] and source.last_transfer['format'] == 'JSON'


def test_a_cell_that_is_not_a_number_costs_that_object_not_the_catalogue(monkeypatch):
    broken = GP_CSV.replace('10.84869164', 'n/a').replace('5,999,218977', ',999,218977', 1)
    client_factory(monkeypatch, lambda request: httpx.Response(200, text=broken))
    payload = asyncio.run(CelesTrakSource().fetch())
    assert [record['NORAD_CAT_ID'] for record in payload] == [44714], 'a row with no catalogue number is not an object'


def test_a_page_instead_of_data_is_a_failure_that_says_what_came(monkeypatch):
    client_factory(monkeypatch, lambda request: httpx.Response(200, text='<html><body>Access denied</body></html>'))
    with pytest.raises(ValueError) as raised:
        asyncio.run(CelesTrakSource().fetch())
    assert 'Access denied' in str(getattr(raised.value, 'reply', ''))


def test_gp_asks_conditionally_once_a_copy_is_held(monkeypatch):
    """The provider asks to be asked this way, and it is the difference between
    downloading a 1.3 MB catalogue every two hours and downloading it when it
    has actually changed."""
    seen = []
    def respond(request):
        seen.append(request.headers.get('if-modified-since'))
        return httpx.Response(200, json=[{'NORAD_CAT_ID': 100001}],
                              headers={'Last-Modified': 'Mon, 08 Sep 2026 10:00:00 GMT'})
    client_factory(monkeypatch, respond)
    source = CelesTrakSource()
    assert asyncio.run(source.fetch()) == [{'NORAD_CAT_ID': 100001}]
    assert seen == [None], 'nothing to validate on the first request'
    assert source.last_modified == 'Mon, 08 Sep 2026 10:00:00 GMT'

    held = CelesTrakSource(validator=lambda: 'Mon, 08 Sep 2026 10:00:00 GMT')
    asyncio.run(held.fetch())
    assert seen[-1] == 'Mon, 08 Sep 2026 10:00:00 GMT'


def test_an_unchanged_catalogue_is_reported_as_such_not_as_a_failure(monkeypatch):
    client_factory(monkeypatch, lambda request: httpx.Response(304))
    with pytest.raises(NotModified):
        asyncio.run(CelesTrakSource(validator=lambda: 'Mon, 08 Sep 2026 10:00:00 GMT').fetch())


def test_a_redirect_is_reported_instead_of_being_followed(monkeypatch):
    """Following one would turn a request into two and read as success. A moved
    address, or a challenge page, is something a person should see."""
    calls = []
    def respond(request):
        calls.append(request.url.host)
        return httpx.Response(301, headers={'location': 'https://elsewhere.test/gp.php'})
    client_factory(monkeypatch, respond)
    with pytest.raises(httpx.HTTPStatusError) as raised:
        asyncio.run(CelesTrakSource().fetch())
    assert raised.value.response.status_code == 301
    assert calls == ['celestrak.org'], 'the redirect target was never requested'


def test_opensky_oauth_token_is_reused_without_exposure(monkeypatch):
    tokens = []
    def respond(request):
        if request.method == 'POST':
            tokens.append(1)
            return httpx.Response(200, json={'access_token':'test-private-token','expires_in':300})
        assert request.headers['authorization'] == 'Bearer test-private-token'
        return httpx.Response(200, json={'states':[]})
    client_factory(monkeypatch, respond)
    source = OpenSkySource('test-id','test-secret')
    for _ in range(2):
        assert asyncio.run(source.fetch()) == {'states':[]}
    assert len(tokens) == 1


def test_a_second_download_inside_one_update_is_not_modified_not_a_stop(monkeypatch):
    """CelesTrak answers a group asked for again before it changed with a 403 that
    says so. That is the provider telling us our copy is current, not a refusal:
    the schedule waits a whole interval as after any success instead of stopping."""
    text = 'GP data has not updated since your last successful download of GROUP=active at 2026-11-20 01:07:05 UTC'
    client_factory(monkeypatch, lambda request: httpx.Response(403, text=text))
    with pytest.raises(NotModified):
        asyncio.run(CelesTrakSource(validator=lambda: '').fetch())


def test_any_other_refusal_still_stops(monkeypatch):
    client_factory(monkeypatch, lambda request: httpx.Response(403, text='Forbidden: excessive downloads'))
    with pytest.raises(httpx.HTTPStatusError) as raised:
        asyncio.run(CelesTrakSource().fetch())
    assert raised.value.response.status_code == 403
