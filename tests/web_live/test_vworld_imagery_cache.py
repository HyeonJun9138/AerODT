"""Imagery reuse must save provider calls without creating a request/memory backlog."""
import asyncio
import math
from io import BytesIO

import httpx
import pytest
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
from PIL import Image

from communication.external import vworld
from communication.external.vworld import VWorldClient
from communication.web.response_compression import TileAwareGZipMiddleware
from communication.web.vworld_routes import create_vworld_router


def jpeg_tile():
    data = BytesIO()
    Image.frombytes("RGB", (64, 64), bytes(range(256)) * 48).save(data, "JPEG")
    return data.getvalue()


PHOTO = jpeg_tile()


def image(content=PHOTO):
    return httpx.Response(200, content=content, headers={"content-type": "image/jpeg;charset=UTF-8"})


def test_deployment_entry_limit_can_grow_but_still_evicts_by_bytes():
    client = VWorldClient('key', 'domain', imagery_cache_bytes=4, imagery_cache_entries=3000)
    for key in range(2100):
        client._remember_imagery(key, None)
    assert len(client._imagery) == 2100, 'large hosts are no longer capped at 2048 empty/small entries'
    for key in range(2100, 2103):
        client._remember_imagery(key, (b'xx', 'image/png'))
    assert client.imagery_cache_bytes == 4 and len(client._imagery) == 2


def test_imagery_requests_share_fetch_and_revisit_cached_original_bytes():
    calls = []

    async def handle(request):
        calls.append(request.url.path)
        await asyncio.sleep(0)
        return image()

    async def run():
        client = VWorldClient("key", "domain", transport=httpx.MockTransport(handle))
        results = await asyncio.gather(*(client.tile("Satellite", 13, 3172, 6985) for _ in range(12)))
        assert len(calls) == 1
        assert all(result == (PHOTO, "image/jpeg") for result in results)
        assert await client.tile("Satellite", 13, 3172, 6985) == results[0]
        assert len(calls) == 1
        await client.tile("Hybrid", 13, 3172, 6985)
        assert len(calls) == 2, "layer variants do not collide"
        assert client.imagery_cache_bytes == 2 * len(PHOTO)
        await client.aclose()
        assert not client._imagery and client.imagery_cache_bytes == 0

    asyncio.run(run())


def test_imagery_lru_and_expiry_keep_a_real_byte_budget():
    calls, now = [], [100]

    def handle(request):
        calls.append(request.url.path)
        return image()

    async def run():
        client = VWorldClient("key", "domain", transport=httpx.MockTransport(handle),
                              clock=lambda: now[0], imagery_cache_bytes=2 * len(PHOTO))
        for column in (6985, 6986, 6985, 6987):
            await client.tile("Satellite", 13, 3172, column)
        assert len(calls) == 3 and client.imagery_cache_bytes == 2 * len(PHOTO)
        await client.tile("Satellite", 13, 3172, 6985)
        assert len(calls) == 3, "a hit moves the original tile to the MRU end"
        await client.tile("Satellite", 13, 3172, 6986)
        assert len(calls) == 4 and client.imagery_cache_bytes == 2 * len(PHOTO)
        now[0] += vworld.IMAGERY_CACHE_SECONDS
        await client.tile("Satellite", 13, 3172, 6986)
        assert len(calls) == 5 and client.imagery_cache_bytes == 2 * len(PHOTO)
        await client.aclose()

    asyncio.run(run())


def test_one_large_valid_image_is_served_without_retaining_it():
    calls = []

    def handle(request):
        calls.append(request.url.path)
        return image()

    async def run():
        client = VWorldClient("key", "domain", transport=httpx.MockTransport(handle), imagery_cache_bytes=4)
        for _ in range(2):
            assert await client.tile("Satellite", 13, 3172, 6985) == (PHOTO, "image/jpeg")
        assert len(calls) == 2 and not client._imagery and client.imagery_cache_bytes == 0
        await client.aclose()

    asyncio.run(run())


def test_empty_imagery_is_reused_with_bounded_entries_and_shorter_expiry(monkeypatch):
    monkeypatch.setattr(vworld, "IMAGERY_CACHE_ENTRIES", 3)
    calls, now = [], [100]

    def handle(request):
        calls.append(request.url.path)
        return httpx.Response(200, content=b'<ows:Exception xmlns:ows="urn:ows" exceptionCode="TileOutOfRange"/>',
                              headers={"content-type": "application/xml"})

    async def run():
        client = VWorldClient("key", "domain", transport=httpx.MockTransport(handle), clock=lambda: now[0])
        for column in (6985, 6985, 6986, 6987, 6988):
            assert await client.tile("Satellite", 13, 3172, column) is None
        assert len(calls) == 4 and len(client._imagery) == 3 and client.imagery_cache_bytes == 0
        now[0] += vworld.IMAGERY_EMPTY_SECONDS
        assert await client.tile("Satellite", 13, 3172, 6988) is None
        assert len(calls) == 5
        await client.aclose()

    asyncio.run(run())


def test_failed_or_oversized_imagery_is_not_cached_and_retry_cools_down(monkeypatch):
    """A place that failed rests, and is never asked in between."""
    monkeypatch.setattr(vworld, "MAX_IMAGERY_BYTES", len(PHOTO))
    monkeypatch.setattr(vworld, "SECOND_TRY_SECONDS", 0)
    calls, now = [], [100]

    def handle(request):
        calls.append(request.url.path)
        if len(calls) <= 2:
            return httpx.Response(503, text="key must stay private")
        return image(PHOTO * 2 if len(calls) <= 5 else PHOTO)

    async def run():
        client = VWorldClient("key", "domain", transport=httpx.MockTransport(handle), clock=lambda: now[0])
        # The first refusal is asked about twice; a picture too large to take is no accident of the line.
        for expected_calls, pause in ((2, 1), (3, 10), (4, 10), (5, 10)):
            for _ in range(3):
                with pytest.raises(vworld.ImageryUnavailable, match="^tile provider unavailable$") as failure:
                    await client.tile("Satellite", 13, 3172, 6985)
                assert failure.value.retry_after == pause
            assert len(calls) == expected_calls and client.imagery_cache_bytes == 0
            now[0] += pause
        assert await client.tile("Satellite", 13, 3172, 6985) == (PHOTO, "image/jpeg")
        assert len(calls) == 6 and not client._imagery_retry
        await client.aclose()

    asyncio.run(run())


def broken_line():
    raise httpx.ReadError("connection interrupted")


@pytest.mark.parametrize(("answer", "pauses"), [
    (lambda: httpx.Response(403), (10, 10, 10)), (lambda: httpx.Response(404), (10, 10, 10)),
    (lambda: httpx.Response(200, content=b"<html>blocked</html>", headers={"content-type": "text/html"}), (10, 10, 10)),
    (lambda: httpx.Response(200, content=b'<r><Exception exceptionCode="Refused"/></r>', headers={"content-type": "text/xml"}), (10, 10, 10)),
    (broken_line, (1, 3, 10)), (lambda: httpx.Response(503), (1, 3, 10)), (lambda: image(PHOTO[:-2]), (1, 3, 10)),
])
def test_a_refusal_rests_the_whole_pause_and_only_a_lost_photo_is_asked_for_sooner(monkeypatch, answer, pauses):
    """A key or an address the provider has turned away is not asked about more often than it always was."""
    monkeypatch.setattr(vworld, "SECOND_TRY_SECONDS", 0)
    now = [100]

    async def run():
        client = VWorldClient("key", "domain", transport=httpx.MockTransport(lambda request: answer()), clock=lambda: now[0])
        for pause in pauses:
            with pytest.raises(vworld.ImageryUnavailable) as failure:
                await client.tile("Satellite", 13, 3172, 6985)
            assert failure.value.retry_after == pause
            now[0] += pause
        await client.aclose()

    asyncio.run(run())


@pytest.mark.parametrize("interruption", ["read", "connect", 502, 503, 504])
def test_a_photo_survives_one_interruption_for_all_waiting_viewers(interruption):
    calls = []

    def handle(request):
        calls.append(request.url.path)
        if len(calls) == 1:
            if interruption == "read":
                raise httpx.ReadError("connection interrupted")
            if interruption == "connect":
                raise httpx.ConnectError("connection interrupted")
            return httpx.Response(interruption)
        return image()

    async def run():
        client = VWorldClient("key", "domain", transport=httpx.MockTransport(handle))
        started = asyncio.get_running_loop().time()
        photos = await asyncio.gather(*(client.tile("Satellite", 13, 3172, 6985) for _ in range(6)))
        assert photos == [(PHOTO, "image/jpeg")] * 6 and len(calls) == 2
        assert asyncio.get_running_loop().time() - started < 1 and not client._imagery_retry
        await client.aclose()

    asyncio.run(run())


@pytest.mark.parametrize("silent", [httpx.ReadTimeout, httpx.ConnectTimeout, httpx.PoolTimeout])
def test_a_photo_that_used_up_its_whole_time_gives_its_lane_back(silent):
    calls = []

    def handle(request):
        calls.append(request.url.path)
        raise silent("nothing came")

    async def run():
        client = VWorldClient("private-key", "domain", transport=httpx.MockTransport(handle))
        with pytest.raises(vworld.ImageryUnavailable) as failure:
            await client.tile("Satellite", 13, 3172, 6985)
        assert len(calls) == 1 and failure.value.retry_after == vworld.IMAGERY_PAUSES[0]
        assert "private-key" not in repr(failure.value) and failure.value.__cause__ is None
        await client.aclose()

    asyncio.run(run())


def test_a_photo_the_provider_is_silent_about_is_asked_for_once_more_beside_it(monkeypatch):
    """One request in some hundreds is never answered; its twin comes in a tenth of a second."""
    monkeypatch.setattr(vworld, "SILENT_PHOTO_SECONDS", .02)
    calls, open_requests = [], [0]

    async def handle(request):
        calls.append(request.url.path)
        open_requests[0] += 1
        try:
            if len(calls) == 1:
                await asyncio.sleep(3600)
            return image()
        finally:
            open_requests[0] -= 1

    async def run():
        client = VWorldClient("key", "domain", transport=httpx.MockTransport(handle))
        photos = await asyncio.wait_for(asyncio.gather(*(client.tile("Satellite", 10, 396, 875) for _ in range(4))), 2)
        assert photos == [(PHOTO, "image/jpeg")] * 4 and len(calls) == 2 and calls[0] == calls[1]
        assert open_requests == [0], "the silent request is given up, not left open"
        assert not client._imagery_retry and client._photos_asked_again == 0
        await client.aclose()

    asyncio.run(run())


def test_a_late_photo_is_still_taken_and_a_slow_provider_is_not_asked_for_twice_as_much(monkeypatch):
    monkeypatch.setattr(vworld, "SILENT_PHOTO_SECONDS", .02)
    calls = []

    async def handle(request):
        calls.append(request.url.path)
        await asyncio.sleep(.15 if calls.count(request.url.path) == 1 else 3600)
        return image()

    async def run():
        client = VWorldClient("key", "domain", transport=httpx.MockTransport(handle))
        photos = await asyncio.wait_for(asyncio.gather(*(client.tile("Satellite", 13, 3172, 6985 + k) for k in range(8))), 2)
        assert photos == [(PHOTO, "image/jpeg")] * 8
        assert len(calls) == 8 + vworld.SILENT_PHOTOS_AT_ONCE, "two second requests for eight late photos"
        assert client._photos_asked_again == 0
        await client.aclose()

    asyncio.run(run())


def test_several_silent_photos_come_one_after_the_other_while_the_provider_answers_new_requests(monkeypatch):
    """A short break of the line swallows everything under way: more photos are silent than may be asked for at once."""
    monkeypatch.setattr(vworld, "SILENT_PHOTO_SECONDS", .02)
    calls, seconds, most = [], [0], [0]

    async def handle(request):
        calls.append(request.url.path)
        if calls.count(request.url.path) == 1:
            await asyncio.sleep(3600)
        seconds[0] += 1
        most[0] = max(most[0], seconds[0])
        await asyncio.sleep(.01)
        seconds[0] -= 1
        return image()

    async def run():
        client = VWorldClient("key", "domain", transport=httpx.MockTransport(handle))
        photos = await asyncio.wait_for(asyncio.gather(*(client.tile("Satellite", 13, 3172, 6985 + k) for k in range(7))), 2)
        assert photos == [(PHOTO, "image/jpeg")] * 7 and len(calls) == 14
        assert most[0] <= vworld.SILENT_PHOTOS_AT_ONCE and client._photos_asked_again == 0
        await client.aclose()

    asyncio.run(run())


def test_a_photo_on_its_way_is_waited_for_when_the_provider_asks_for_a_pause_meanwhile(monkeypatch):
    """A second request would not be sent now; its refusal must not end the first."""
    monkeypatch.setattr(vworld, "SILENT_PHOTO_SECONDS", .05)
    calls = []

    async def handle(request):
        calls.append(request.url.path)
        if request.url.path.endswith("6986.jpeg"):
            return httpx.Response(429, headers={"Retry-After": "45"})
        await asyncio.sleep(.15)
        return image()

    async def run():
        client = VWorldClient("key", "domain", clock=lambda: 100, transport=httpx.MockTransport(handle))
        slow, refused = await asyncio.wait_for(asyncio.gather(client.tile("Satellite", 13, 3172, 6985),
            client.tile("Satellite", 13, 3172, 6986), return_exceptions=True), 2)
        assert slow == (PHOTO, "image/jpeg") and isinstance(refused, vworld.ImageryUnavailable) and len(calls) == 2
        await client.aclose()

    asyncio.run(run())


@pytest.mark.parametrize(("second", "pause"), [
    (lambda: httpx.Response(429, headers={"Retry-After": "45"}), 45), (lambda: httpx.Response(403), 10)])
def test_the_answer_to_the_second_request_counts_when_the_first_brings_nothing(monkeypatch, second, pause):
    """A quota ends both at once; a refusal is believed only when the first has not brought the photo either."""
    monkeypatch.setattr(vworld, "SILENT_PHOTO_SECONDS", .02)
    calls = []

    async def handle(request):
        calls.append(request.url.path)
        if len(calls) == 1:
            await asyncio.sleep(3600 if pause == 45 else .1)
            return httpx.Response(403)
        return second()

    async def run():
        client = VWorldClient("key", "domain", clock=lambda: 100, transport=httpx.MockTransport(handle))
        with pytest.raises(vworld.ImageryUnavailable) as failure:
            await asyncio.wait_for(client.tile("Satellite", 13, 3172, 6985), 2)
        assert failure.value.retry_after == pause and len(calls) == 2 and client._photos_asked_again == 0
        await client.aclose()

    asyncio.run(run())


def test_a_quota_met_by_a_neighbour_stops_the_second_try(monkeypatch):
    """When the provider asks everybody to wait, nobody's second try goes out meanwhile."""
    calls = []

    def handle(request):
        calls.append(request.url.path)
        return httpx.Response(429, headers={"Retry-After": "45"}) if len(calls) == 2 else httpx.Response(503)

    async def run():
        client = VWorldClient("key", "domain", clock=lambda: 100, transport=httpx.MockTransport(handle))
        answers = await asyncio.gather(client.tile("Satellite", 13, 3172, 6985), client.tile("Satellite", 13, 3172, 6986),
                                       return_exceptions=True)
        assert [answer.retry_after for answer in answers] == [45, 45] and len(calls) == 2
        assert not client._imagery_retry, "a quota is not held against the place"
        await client.aclose()

    asyncio.run(run())


def test_cancelled_viewer_does_not_abort_shared_imagery():
    async def run():
        entered, release = asyncio.Event(), asyncio.Event()
        calls = []

        async def handle(request):
            calls.append(request.url.path)
            entered.set()
            await release.wait()
            return image()

        client = VWorldClient("key", "domain", transport=httpx.MockTransport(handle))
        first = asyncio.create_task(client.tile("Satellite", 13, 3172, 6985))
        await entered.wait()
        other = asyncio.create_task(client.tile("Satellite", 13, 3172, 6985))
        await asyncio.sleep(0)
        first.cancel()
        with pytest.raises(asyncio.CancelledError):
            await first
        release.set()
        assert await other == (PHOTO, "image/jpeg")
        assert len(calls) == 1
        await client.aclose()

    asyncio.run(run())


def test_imagery_limits_active_and_queued_requests_and_close_cancels_both():
    async def run():
        release, slots_full = asyncio.Event(), asyncio.Event()
        active, peak = 0, 0

        async def handle(_):
            nonlocal active, peak
            active += 1
            peak = max(peak, active)
            if active == 8:
                slots_full.set()
            try:
                await release.wait()
                return image()
            finally:
                active -= 1

        client = VWorldClient("key", "domain", transport=httpx.MockTransport(handle))
        callers = [asyncio.create_task(client.tile("Satellite", 13, 3172, 6985 + index)) for index in range(64)]
        await slots_full.wait()
        assert len(client._imagery_pending) == 64 and peak == 8
        with pytest.raises(vworld.ImageryUnavailable, match="busy") as limit:
            await client.tile("Satellite", 13, 3172, 7050)
        assert limit.value.retry_after == 1
        await client.aclose()
        results = await asyncio.gather(*callers, return_exceptions=True)
        assert all(isinstance(result, asyncio.CancelledError) for result in results)
        assert not client._imagery_pending and not client._imagery_retry and active == 0

    asyncio.run(run())


def test_imagery_route_reuses_bytes_without_recompressing_but_json_still_compresses():
    calls = []
    photo = PHOTO

    def handle(request):
        calls.append(request.url.path)
        return image(photo)

    client = VWorldClient("private-key", "domain", transport=httpx.MockTransport(handle))
    app = FastAPI()
    app.include_router(create_vworld_router(client))
    app.add_middleware(TileAwareGZipMiddleware)

    @app.get("/ordinary-json")
    def ordinary():
        return JSONResponse({"value": "long-json" * 1000})

    with TestClient(app) as web:
        for _ in range(2):
            response = web.get("/api/visualization/vworld/tiles/Satellite/13/3172/6985.jpeg",
                               headers={"Accept-Encoding": "gzip"})
            assert response.content == photo
            assert response.headers["content-type"] == "image/jpeg"
            assert response.headers["cache-control"] == "public, max-age=86400"
            assert "content-encoding" not in response.headers
        assert len(calls) == 1
        assert web.get("/ordinary-json", headers={"Accept-Encoding": "gzip"}).headers["content-encoding"] == "gzip"
        rejected = web.get("/api/visualization/vworld/tiles/Satellite/13/3172/6985.jpeg",
                           headers={"Origin": "https://other.invalid"})
        assert rejected.status_code == 403 and len(calls) == 1, "origin check still precedes cache hit"
    asyncio.run(client.aclose())


def test_a_browser_keeps_a_photo_for_its_day_and_no_longer():
    client = VWorldClient("private-key", "domain", transport=httpx.MockTransport(lambda request: image(PHOTO)))
    app = FastAPI()
    app.include_router(create_vworld_router(client))
    app.add_middleware(TileAwareGZipMiddleware)
    url = "/api/visualization/vworld/tiles/Satellite/13/3172/6985.jpeg"
    with TestClient(app) as web:
        first = web.get(url)
        assert first.content == PHOTO and first.headers["cache-control"] == "public, max-age=86400"
        assert "etag" not in first.headers and "last-modified" not in first.headers, "nothing a copy could be renewed by"
        again = web.get(url, headers={"If-None-Match": "*"})
        assert again.status_code == 200 and again.content == PHOTO
    asyncio.run(client.aclose())


@pytest.mark.parametrize(("kind", "body"), [
    ("application/xml", b'<ExceptionReport><Exception exceptionCode="NoApplicableCode"/></ExceptionReport>'),
    ("application/xml", b'<report><Exception exceptionCode="FileNotFound"/><Exception exceptionCode="Busy"/></report>'),
    ("application/xml", b'<ExceptionReport/>'), ("application/xml", b'<broken'),
    ("image/jpeg", b""), ("image/jpeg", PHOTO[:-2]), ("image/png", vworld.TRANSPARENT_PNG[:-4]),
])
def test_invalid_tiles_remain_retryable_through_the_http_cache(kind, body):
    # A notice instead of a photo is a refusal, a photo without its end was lost on the way.
    pause = vworld.IMAGERY_RETRY_SECONDS if "xml" in kind else vworld.IMAGERY_PAUSES[0]
    now, calls = [0], []

    def handle(request):
        calls.append(request.url.path)
        return httpx.Response(200, content=body, headers={"content-type": kind}) if len(calls) == 1 else image()

    client = VWorldClient("private-key", "domain", clock=lambda: now[0], transport=httpx.MockTransport(handle))
    app = FastAPI()
    app.include_router(create_vworld_router(client))
    url = "/api/visualization/vworld/tiles/Satellite/13/3172/6985.jpeg?v=2"
    with TestClient(app) as web:
        for elapsed in (0, .5):
            now[0] = elapsed
            failure = web.get(url)
            assert failure.status_code == 503 and failure.headers["cache-control"] == "no-store"
            assert int(failure.headers["retry-after"]) == math.ceil(pause - elapsed)
        assert len(calls) == 1 and not client._imagery
        now[0] = pause
        recovered = web.get(url)
        assert recovered.content == PHOTO and recovered.headers["cache-control"] == "public, max-age=86400"
        assert len(calls) == 2
    asyncio.run(client.aclose())


@pytest.mark.parametrize(("status", "retry_header", "delay"), [
    (429, "45", 45), (503, "Thu, 01 Jan 1970 00:17:25 GMT", 45), (429, "invalid", 10),
])
def test_upstream_quota_pauses_new_tiles_but_resident_photos_still_draw(monkeypatch, status, retry_header, delay):
    now, calls = [100], []
    monkeypatch.setattr(vworld.time, "time", lambda: 1000)

    def handle(request):
        calls.append(request.url.path)
        if len(calls) == 2:
            return httpx.Response(status, headers={"Retry-After": retry_header})
        return image()

    async def run():
        client = VWorldClient("key", "domain", clock=lambda: now[0], transport=httpx.MockTransport(handle))
        await client.tile("Satellite", 13, 3172, 6985)
        with pytest.raises(vworld.ImageryUnavailable) as limit:
            await client.tile("Satellite", 13, 3172, 6986)
        assert limit.value.retry_after == delay
        now[0] += 3
        assert await client.tile("Satellite", 13, 3172, 6985) == (PHOTO, "image/jpeg")
        with pytest.raises(vworld.ImageryUnavailable) as next_tile:
            await client.tile("Satellite", 13, 3172, 6987)
        assert next_tile.value.retry_after == delay - 3 and len(calls) == 2
        now[0] += delay - 3
        assert await client.tile("Satellite", 13, 3172, 6987) == (PHOTO, "image/jpeg")
        assert len(calls) == 3
        await client.aclose()
    asyncio.run(run())
