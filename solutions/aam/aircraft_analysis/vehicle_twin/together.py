"""동시 접속 비행: pilots flying VehicleTwin's free flight on one server at the same time (2026-12-17).

Each pilot flies a flight of their own (`WS /flight`), exactly the free flight, on their own computer and under their
own screen's settings. The room shares only who is flying and where: a nickname and the aircraft, the gate each
started from, and each aircraft's pose, which the room passes on to the others. Nothing of a screen (time of day,
weather look, quality, camera, sound) is ever sent.

Gates: a pilot is handed a free gate at the deck of the pilot who has been in the room longest (the origin deck when
the room is empty): on an empty deck the free flight's own gate, else the free gate nearest those already taken; when
that deck is full, at the next nearest drawn deck.
A seat lasts as long as its room socket. One room per site for the whole server process: every simulation workspace
of the process meets in it (communication/web/simulation_workspace.py runs them all on one event loop).
"""

from dataclasses import dataclass, field
from hashlib import blake2s
import json
from math import hypot, isfinite
import secrets
import threading
from time import monotonic
import unicodedata

from models.passenger_boarding import cabin_profile, door_spec

from .manual_gate import Stand, gate_choices, gate_preview

NICKNAME_MAX = 20
POSE_NUMBERS = ("t", "north_m", "east_m", "altitude_m", "body_m", "heading_deg", "pitch_deg", "roll_deg")
CARRIER_NUMBERS = ("north_m", "east_m", "heading_deg", "lift_m", "grip", "travel_m")
LISTS_MAX = 18
SWITCHES = 4                                          # nav, strobe, landing, taxi
# The stages with people on the way or about to be: until they board the seats are empty, the pilot's too.
WALKING = ("alighting", "boarding", "gate", "service", "requested", "charging", "charged")
STOPPED_ELSEWHERE_M = .05                             # nearer to the gate's own stand than this is on it


def clean_nickname(text):
    """Any name a pilot types, one line of at most twenty characters."""
    if not isinstance(text, str):
        return ""
    text = "".join(ch for ch in text if not unicodedata.category(ch).startswith("C"))
    return " ".join(text.split())[:NICKNAME_MAX]


def _number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and isfinite(value)


def _word(value):
    return value if isinstance(value, str) and len(value) <= 24 else None


def clean_pose(raw):
    """The part of a pilot's drawn aircraft the others draw: where it is, how it sits, its moving parts, who is aboard
    and its carrier. What an older page does not send is left out, not made up."""
    if not isinstance(raw, dict) or not all(_number(raw.get(key)) for key in POSE_NUMBERS):
        raise ValueError("기체 위치 형식이 올바르지 않습니다.")
    pose = {key: float(raw[key]) for key in POSE_NUMBERS}
    pose["grounded"] = bool(raw.get("grounded"))
    for key in ("stage", "phase"):
        pose[key] = _word(raw.get(key))
    for key in ("tilt", "rpm", "surfaces", "thrust", "hands"):
        values = raw.get(key)
        pose[key] = [float(v) for v in values[:LISTS_MAX] if _number(v)] if isinstance(values, list) else []
    lamps = raw.get("lamps")
    if isinstance(lamps, list) and len(lamps) == SWITCHES:
        pose["lamps"] = [None if v is None else bool(v) for v in lamps]
    service = raw.get("service")
    if isinstance(service, dict) and _number(service.get("elapsed_s")):
        people = {key: int(min(LISTS_MAX, max(0, service[key]))) if _number(service.get(key)) else 0
                  for key in ("on_board", "passengers")}
        pose["service"] = dict(people, elapsed_s=float(service["elapsed_s"]),
                               **{key: _word(service.get(key)) for key in ("vertiport", "gate", "charger")})
        if service.get("plugged") is False:
            pose["service"]["plugged"] = False
    carrier = raw.get("carrier")
    if isinstance(carrier, dict) and isinstance(carrier.get("equipment"), str) and isinstance(carrier.get("phase"), str) \
            and all(_number(carrier.get(key)) for key in CARRIER_NUMBERS):
        pose["carrier"] = dict({key: float(carrier[key]) for key in CARRIER_NUMBERS},
                               equipment=carrier["equipment"][:40], phase=carrier["phase"][:16],
                               reverse=bool(carrier.get("reverse")))
    return pose


@dataclass
class Seat:
    id: str
    ticket: str
    number: int
    nickname: str
    model: str
    exterior: str | None
    vertiport: str
    gate: str
    joined: float
    pose: dict | None = None
    posed: float = 0.
    sent: dict = field(default_factory=dict)
    walk: dict | None = None                          # {stage, vertiport, schedule}: the way of the passengers of now
    walks: int = 0
    walks_sent: dict = field(default_factory=dict)

    def public(self, decks=None):
        row = dict(id=self.id, nickname=self.nickname, model=self.model, exterior=self.exterior,
                   vertiport=self.vertiport, gate=self.gate)
        if decks:
            row["vertiport_name"] = decks.get(self.vertiport, self.vertiport)
        return row


class TogetherRoom:
    """Who is flying the free flight at once on this server, which gate each has, and where each aircraft is."""

    def __init__(self, site, clock=monotonic):
        self.site, self.clock = site, clock
        self.lock = threading.Lock()
        self.seats = {}
        self.stands = {}                              # by (vertiport, gate), once somebody boards or gets off there
        self.decks = []
        for port in site["vertiports"]:
            if not port.get("record"):
                continue
            # The free flight's own gate first (Stand's choice), then by the way to the FATO.
            first = Stand(port, site["origin"]).gate
            gates = [dict(gate=gate, route_m=metres, north_m=parked[0], east_m=parked[1])
                     for gate, metres in gate_choices(port)
                     for parked in [Stand(port, site["origin"], gate).parked]]
            gates.sort(key=lambda row: (row["gate"] != first, row["route_m"], row["gate"]))
            self.decks.append(dict(id=port["id"], name=port.get("name") or port["id"], role=port.get("role"),
                                   north_m=port["north_m"], east_m=port["east_m"], gates=gates))
        self.names = {deck["id"]: deck["name"] for deck in self.decks}
        self.capacity = sum(len(deck["gates"]) for deck in self.decks)

    def _ordered(self):
        return sorted(self.seats.values(), key=lambda seat: (seat.joined, seat.number))

    def summary(self):
        with self.lock:
            return dict(count=len(self.seats), capacity=self.capacity,
                        pilots=[seat.public(self.names) for seat in self._ordered()])

    def _free_gate(self):
        taken = {(seat.vertiport, seat.gate) for seat in self.seats.values()}
        first = min(self.seats.values(), key=lambda seat: (seat.joined, seat.number), default=None)
        home = next((d for d in self.decks if first and d["id"] == first.vertiport), None) or \
            next((d for d in self.decks if d["role"] == "origin"), self.decks[0] if self.decks else None)
        if home is None:
            raise ValueError("게이트가 있는 버티포트가 없습니다.")
        near = sorted(self.decks, key=lambda d: hypot(d["north_m"] - home["north_m"], d["east_m"] - home["east_m"]))
        for deck in near:
            free = [row for row in deck["gates"] if (deck["id"], row["gate"]) not in taken]
            if not free:
                continue
            busy = [row for row in deck["gates"] if (deck["id"], row["gate"]) in taken]
            if not busy:
                return deck["id"], free[0]["gate"]
            # Beside the pilots already on this deck, so each sees the others from the gate.
            nearest = lambda row: min(hypot(row["north_m"] - b["north_m"], row["east_m"] - b["east_m"]) for b in busy)
            return deck["id"], min(free, key=lambda row: (round(nearest(row), 1), row["route_m"], row["gate"]))["gate"]
        raise ValueError(f"빈 게이트가 없습니다. 지금 {len(self.seats)}명이 비행 중입니다.")

    def join(self, nickname, model, exterior=None):
        """A seat and the gate start it flies from: (seat, preview)."""
        with self.lock:
            vertiport, gate = self._free_gate()
            numbers = {seat.number for seat in self.seats.values()}
            number = next(n for n in range(1, len(numbers) + 2) if n not in numbers)
            seat = Seat(id=secrets.token_hex(6), ticket=secrets.token_urlsafe(18), number=number,
                        nickname=clean_nickname(nickname) or f"조종사 {number}", model=model, exterior=exterior,
                        vertiport=vertiport, gate=gate, joined=self.clock())
            self.seats[seat.id] = seat
        try:
            preview = gate_preview(self.site, vertiport, gate)
        except Exception:
            self.leave(seat.id)
            raise
        return seat, dict(preview, vertiport_name=self.names.get(vertiport, vertiport))

    def leave(self, seat_id):
        with self.lock:
            return self.seats.pop(seat_id, None) is not None

    def look(self, seat_id, model, exterior):
        """Another exterior chosen at the gate: the others draw this pilot's aircraft anew."""
        with self.lock:
            seat = self.seats.get(seat_id)
            if seat is not None:
                seat.model, seat.exterior = model, exterior

    def pose(self, seat_id, raw):
        pose = clean_pose(raw)
        with self.lock:
            seat = self.seats.get(seat_id)
            if seat is None:
                return
            before, seat.pose, seat.posed = seat.pose, pose, self.clock()
            if before is None or before["stage"] != pose["stage"]:
                walk = self._walk(seat, pose)
                if walk != seat.walk:
                    seat.walk, seat.walks = walk, seat.walks + 1

    def _walk(self, seat, pose):
        """The way the passengers take who board next or are getting off, as the pilot's own flight has it (ground_procedure.cpp):
        worked out here from the gate and the number of people, so no page is sent a path another page made up."""
        service = pose.get("service")
        if pose["stage"] not in WALKING or not service or not service["passengers"]:
            return None
        port = next((p for p in self.site["vertiports"] if p.get("record") and p["id"] == service["vertiport"]), None)
        asset = "kp2a_skid" if seat.exterior == "skid" else "kp2a"
        if port is None or service["passengers"] > len(cabin_profile(asset)["occupant_nodes"]):
            return None
        try:
            key = port["id"], service["gate"]
            stand = self.stands.get(key) or self.stands.setdefault(key, Stand(port, self.site["origin"], service["gate"]))
        except ValueError:
            return None
        here = pose["north_m"], pose["east_m"], pose["heading_deg"]
        parked = hypot(here[0] - stand.parked[0], here[1] - stand.parked[1]) < STOPPED_ELSEWHERE_M
        stage = "alighting" if pose["stage"] == "alighting" else "boarding"
        schedule = stand.walk(service["passengers"], door_spec(asset), stage == "alighting", None if parked else here)
        return schedule and dict(stage=stage, vertiport=port["id"], schedule=schedule)

    def peers(self, seat_id):
        """The others, and for each the pose not yet passed to `seat_id` (None when it has not moved since). With it, once
        for each boarding or alighting, the way its passengers walk."""
        with self.lock:
            me = self.seats.get(seat_id)
            if me is None:
                return None
            rows = []
            for seat in self._ordered():
                if seat.id == seat_id:
                    continue
                fresh = seat.pose is not None and me.sent.get(seat.id) != seat.posed
                if fresh:
                    me.sent[seat.id] = seat.posed
                row = dict(seat.public(self.names), pose=seat.pose if fresh else None)
                if seat.walk and me.walks_sent.get(seat.id) != seat.walks:
                    me.walks_sent[seat.id] = seat.walks
                    row["walk"] = seat.walk
                rows.append(row)
            for gone in set(me.sent) - {row["id"] for row in rows}:
                del me.sent[gone]
                me.walks_sent.pop(gone, None)
            return dict(count=len(self.seats), capacity=self.capacity, peers=rows)

    def place(self, service):
        """A 동시 접속 flight's ground service with its seat turned into the gate it was handed."""
        if not isinstance(service, dict) or "seat" not in service:
            return service
        with self.lock:
            seat = next((s for s in self.seats.values() if secrets.compare_digest(s.ticket, str(service["seat"]))), None)
            if seat is None:
                raise ValueError("동시 접속이 끊겼습니다. 다시 입장해 주세요.")
            return dict({key: value for key, value in service.items() if key != "seat"},
                        vertiport=seat.vertiport, gate=seat.gate)


_ROOMS = {}
_ROOMS_LOCK = threading.Lock()


def _fingerprint(site):
    decks = [(p["id"], round(p["north_m"], 1), round(p["east_m"], 1)) for p in site["vertiports"] if p.get("record")]
    text = json.dumps([site.get("id"), round(site["origin"]["latitude"], 7), round(site["origin"]["longitude"], 7), decks])
    return blake2s(text.encode("utf-8"), digest_size=12).hexdigest()


def room_for(site):
    """The process's room for this site: every workspace flying the same decks meets in the same one."""
    key = _fingerprint(site)
    with _ROOMS_LOCK:
        room = _ROOMS.get(key)
        if room is None:
            room = _ROOMS[key] = TogetherRoom(site)
        return room
