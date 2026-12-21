"""CelesTrak GP HTTP adapter; no twin state or interpretation."""

import csv
import io
import json
import math

import httpx

from communication.external.provider_reply import describe_reply, no_reply


TIMEOUT_SECONDS = 30
# Asked for as CSV: the same OMM fields as the JSON reply at about a third of
# its size (2.4 MB against 7.2 MB for `active`, December 2026). CelesTrak
# blocks an address that downloads too much in a day as well as one that asks
# too often, and gp.php sends no Last-Modified, so every poll is a whole
# catalogue: the size of one is what there is to save.
REPLY_FORMAT = "CSV"
_INTEGERS = frozenset({"EPHEMERIS_TYPE", "NORAD_CAT_ID", "ELEMENT_SET_NO", "REV_AT_EPOCH"})
_NUMBERS = frozenset({"MEAN_MOTION", "ECCENTRICITY", "INCLINATION", "RA_OF_ASC_NODE", "ARG_OF_PERICENTER",
                      "MEAN_ANOMALY", "BSTAR", "MEAN_MOTION_DOT", "MEAN_MOTION_DDOT"})
# A byte order mark and blank space before the first character of a reply.
_LEADING = chr(0xFEFF) + " \t\r\n"


class NotModified(Exception):
    """The provider says what we hold is still current. Not a failure."""


# The wording of CelesTrak's 403 for a group asked for again before it changed.
NOT_UPDATED_TEXT = "has not updated since your last successful download"


def _not_updated_yet(response):
    try:
        return NOT_UPDATED_TEXT in response.text[:4000].lower()
    except (UnicodeDecodeError, ValueError):
        return False


def _cell(name, text):
    """A CSV cell as the JSON reply would carry it. A cell that is not the number
    its column promises is left as it came, for the twin to refuse that one
    object rather than for the whole catalogue to be lost here."""
    try:
        if name in _INTEGERS:
            return int(text)
        if name in _NUMBERS:
            value = float(text)
            return value if math.isfinite(value) else text
    except ValueError:
        pass
    return text


def _record(row):
    record = {}
    for name, text in row.items():
        if name is None or text is None:
            return None  # more or fewer cells than the header names
        name = name.strip()
        record[name] = _cell(name, text.strip())
    return record if isinstance(record.get("NORAD_CAT_ID"), int) and "MEAN_MOTION" in record else None


def read_gp(text):
    """A GP reply as the list of OMM records the twin reads, from either format.

    The format is told from the reply, not from what was asked for: a provider
    that answers JSON to a CSV request is still read, with no second request."""
    text = text.lstrip(_LEADING)
    if text[:1] in ("[", "{"):
        payload = json.loads(text)
    else:
        payload = [record for record in map(_record, csv.DictReader(io.StringIO(text))) if record]
    if not isinstance(payload, list) or not payload:
        raise ValueError("Empty GP response")
    return payload


class CelesTrakSource:
    """GP elements, asked for the way the provider asks to be asked.

    Three things here are about not being blocked rather than about data. The
    reply is asked for in the provider's smallest format (REPLY_FORMAT). The
    request carries If-Modified-Since when we already hold a copy, which the
    usage policy asks for and which turns a two-hourly poll into a few hundred
    bytes when nothing has changed. And redirects are not followed: a provider
    that has moved, or that answers a challenge page, would otherwise turn one
    request into two and look like success. A person should see that instead.
    """

    def __init__(self, group="active", validator=lambda: ""):
        self.group = group
        # Read per request, so a fresh Last-Modified is used without a restart.
        self.validator = validator
        # What the provider said about the copy just handed over, for the caller
        # to keep and send back next time.
        self.last_modified = ""
        # What the last download cost, for the schedule's daily allowance and
        # the log: bytes as the provider's files are (what it counts at most),
        # bytes on the wire, and how the reply was packed.
        self.last_transfer = {}

    async def fetch(self):
        headers = {"User-Agent": "AeroDT-WebLiveTwin/1.0"}
        known = self.validator() if callable(self.validator) else self.validator
        if known:
            headers["If-Modified-Since"] = known
        async with httpx.AsyncClient(timeout=TIMEOUT_SECONDS, follow_redirects=False) as client:
            try:
                response = await client.get("https://celestrak.org/NORAD/elements/gp.php",
                    params={"GROUP": self.group, "FORMAT": REPLY_FORMAT}, headers=headers)
            except httpx.TimeoutException as error:
                # What the provider said, for the operator: here, nothing.
                error.reply = no_reply(TIMEOUT_SECONDS)
                raise
            if response.status_code == 304:
                raise NotModified(response.headers.get("Last-Modified", known))
            if response.status_code == 403 and _not_updated_yet(response):
                # CelesTrak's own answer to a second download inside one update:
                # the copy we hold is current. It is "not modified", and the
                # schedule then waits a whole interval as after any success. Any
                # other 403 is a refusal and stops collection (collection_guard).
                raise NotModified(known)
            if response.is_redirect:
                # Reported as an HTTP status so the collector treats it the way
                # it treats any answer that will not come good by asking again.
                error = httpx.HTTPStatusError(
                    f"CelesTrak redirected to {response.headers.get('location', '')}",
                    request=response.request, response=response)
                error.reply = describe_reply(response)
                raise error
            try:
                response.raise_for_status()
                payload = read_gp(response.text)
            except Exception as error:
                # A throttled or blocked address is often answered with a page, or with
                # an error that names no cause. The first words of it go to the log, so
                # a reply that will not parse can be told from a block page and from an outage.
                error.reply = describe_reply(response)
                raise
            self.last_modified = response.headers.get("Last-Modified", "")
            self.last_transfer = {
                "bytes": len(response.content), "wire_bytes": int(response.num_bytes_downloaded),
                "encoding": response.headers.get("Content-Encoding", ""),
                "format": "JSON" if response.text.lstrip(_LEADING)[:1] in ("[", "{") else "CSV",
                "records": len(payload), "validator": bool(self.last_modified)}
            return payload
