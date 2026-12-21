"""What a provider answered is kept in the log when a request fails, so a block page can be told
from an outage (communication/external/provider_reply.py)."""
import asyncio
from pathlib import Path

import httpx
import pytest

from communication.external.provider_reply import describe_reply, no_reply
from communication.external.satellite.celestrak_source import CelesTrakSource


def client_factory(monkeypatch, handler):
    original = httpx.AsyncClient
    monkeypatch.setattr(httpx, 'AsyncClient', lambda **kwargs: original(**kwargs, transport=httpx.MockTransport(handler)))


def reply_of(response):
    return describe_reply(response)


def test_a_page_is_reported_by_its_title_and_a_text_by_its_first_words():
    page = httpx.Response(200, headers={'content-type': 'text/html; charset=utf-8'},
                          text='<!doctype html><html><head><title>Access   denied &amp; logged</title><style>x{}</style></head><body>go away</body></html>')
    assert reply_of(page) == f'HTTP 200 · text/html · {len(page.content)} bytes · Access denied & logged'
    text = httpx.Response(200, headers={'content-type': 'text/plain'}, text='Too many requests.\n\nTry again in two hours.')
    assert reply_of(text).endswith('Too many requests. Try again in two hours.')
    untitled = httpx.Response(502, headers={'content-type': 'text/html'}, text='<html><script>var a=1</script><body><h1>Bad gateway</h1></body></html>')
    assert reply_of(untitled).endswith('· Bad gateway') and 'var a' not in reply_of(untitled)


def test_the_line_is_short_clean_and_never_fails_on_odd_bytes():
    long = httpx.Response(200, headers={'content-type': 'text/plain'}, text='word ' * 500)
    line = reply_of(long)
    assert line.endswith('…') and len(line) < 330 and '\n' not in line
    binary = httpx.Response(200, headers={'content-type': 'application/octet-stream'}, content=bytes(range(256)) * 4)
    assert reply_of(binary).startswith('HTTP 200 · application/octet-stream · 1024 bytes')
    assert '\x00' not in reply_of(binary) and '\x1b' not in reply_of(binary)
    assert reply_of(httpx.Response(200)).endswith('empty body')
    assert reply_of(httpx.Response(503, content=b'x')).startswith('HTTP 503 · no content-type · 1 bytes')
    assert no_reply(30) == 'no reply within 30 s'


def test_a_reply_that_is_not_json_says_what_it_was(monkeypatch):
    # The first failure in the field was exactly this: an answer that is not data.
    client_factory(monkeypatch, lambda request: httpx.Response(
        200, headers={'content-type': 'text/html'}, text='<html><head><title>Rate limit exceeded</title></head></html>'))
    with pytest.raises(ValueError) as raised:
        asyncio.run(CelesTrakSource().fetch())
    # Asked for as CSV since 2026-12-19: a page is a reply with no objects in it, not a JSON error.
    assert str(raised.value) == 'Empty GP response'
    assert raised.value.reply.startswith('HTTP 200 · text/html')
    assert raised.value.reply.endswith('Rate limit exceeded')


def test_an_error_status_empty_data_and_a_redirect_each_carry_the_reply(monkeypatch):
    answers = iter([httpx.Response(503, text='Service temporarily unavailable'), httpx.Response(200, json=[]),
                    httpx.Response(301, headers={'location': 'https://elsewhere.test/'})])
    client_factory(monkeypatch, lambda request: next(answers))
    with pytest.raises(httpx.HTTPStatusError) as raised:
        asyncio.run(CelesTrakSource().fetch())
    assert raised.value.reply.startswith('HTTP 503') and raised.value.reply.endswith('Service temporarily unavailable')
    with pytest.raises(ValueError) as empty:
        asyncio.run(CelesTrakSource().fetch())
    assert 'Empty GP response' in str(empty.value) and empty.value.reply.startswith('HTTP 200')
    with pytest.raises(httpx.HTTPStatusError) as moved:
        asyncio.run(CelesTrakSource().fetch())
    assert moved.value.reply.startswith('HTTP 301')


def test_silence_is_reported_as_silence_and_the_error_type_stays(monkeypatch):
    def respond(request):
        raise httpx.ReadTimeout('timed out', request=request)
    client_factory(monkeypatch, respond)
    with pytest.raises(httpx.ReadTimeout) as raised:
        asyncio.run(CelesTrakSource().fetch())
    assert raised.value.reply == 'no reply within 30 s'


def test_the_collector_logs_the_reply_in_the_console_the_run_log_and_the_audit():
    source = Path('user_application/apps/web_dashboard/application.py').read_text(encoding='utf-8')
    assert "reply = getattr(error, 'reply', None)" in source
    assert "error_type=type(error).__name__, reply=reply" in source
    assert "data={'source': source.id, 'reply': reply}" in source
    assert '응답: {reply}' in source
