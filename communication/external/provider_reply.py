"""What a provider actually answered, in a line short enough for a log.

A failed request is reported by its exception type ("JSONDecodeError", "ReadTimeout"), which says
what went wrong on our side of the wire and nothing about what the provider said. A provider that
throttles or blocks an address often answers with a page instead of data, or with nothing at all,
and which of the two it was is the difference between "ask again later" and "ask a person". This
keeps the status, the kind of content, how much came, and the first words of it. It is read only
when a request has already failed, and it is for people: nothing parses it.
"""
import html
import re

LIMIT = 200
_SCRIPTS = re.compile(r"<(script|style)\b.*?</\1\s*>", re.IGNORECASE | re.DOTALL)
_TITLE = re.compile(r"<title[^>]*>(.*?)</title\s*>", re.IGNORECASE | re.DOTALL)
_TAGS = re.compile(r"<[^>]*>")
_SPACE = re.compile(r"\s+")


def _readable(text):
    """The words in a reply: a page's title if it has one, else its text without markup."""
    if "<" in text:
        title = _TITLE.search(text)
        text = title.group(1) if title and title.group(1).strip() else _TAGS.sub(" ", _SCRIPTS.sub(" ", text))
    return _SPACE.sub(" ", html.unescape(text)).strip()


def describe_reply(response, limit=LIMIT):
    """`HTTP 200 · text/html · 1234 bytes · <the first words>` for a response in hand."""
    content = response.content
    # Enough of the body to find a title, not the whole catalogue; control bytes become spaces.
    words = _readable(content[:limit * 20].decode("utf-8", "replace").translate({c: " " for c in range(32) if c not in (9, 10, 13)}))
    kind = response.headers.get("content-type", "").split(";")[0].strip() or "no content-type"
    line = f"HTTP {response.status_code} · {kind} · {len(content)} bytes"
    if not content:
        return line + " · empty body"
    if len(words) > limit:
        words = words[:limit].rstrip() + "…"
    return f"{line} · {words}" if words else line


def no_reply(seconds):
    """The line for a request that was answered by silence."""
    return f"no reply within {seconds:g} s"
