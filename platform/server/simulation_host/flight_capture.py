"""Project the current visit's newly produced states at the private ASGI boundary."""

import json

FLIGHTS = {
    "/api/v1/drone/flight": "drone",
    "/api/v1/uam/vehicle-twin/vdt/flight": "vdt",
    "/api/simulation/manual": "manual",
}
CONTROL = "/api/simulation/scenario/control"
STATUS = "/api/simulation/scenario/status"
RUN = "/api/simulation/runs"


def packet(raw):
    if not raw:
        return {}
    try:
        value = json.loads(raw)
    except (ValueError, TypeError, RecursionError):
        return {}
    return value if isinstance(value, dict) else {}


class FlightCapture:
    """Only a socket authenticated with this renderer's private cookie reaches this observer."""

    def __init__(self, record):
        self.record = record
        self.fleet = None
        self.scenario = None

    async def serve(self, app, scope, receive, send):
        path = scope["path"]
        if scope["type"] == "websocket" and (path in FLIGHTS or path == "/ws/live"):
            return await self.socket(app, scope, receive, send, FLIGHTS.get(path))
        method = scope.get("method")
        if (method == "POST" and path in (CONTROL, RUN)) or (method == "GET" and path == STATUS and self.fleet):
            return await self.response(app, scope, receive, send)
        return await app(scope, receive, send)

    async def socket(self, app, scope, receive, send, mode):
        flight = None

        async def observe(message):
            nonlocal flight
            await send(message)
            if message["type"] != "websocket.send" or not (mode or self.fleet):
                return
            data = packet(message.get("text"))
            if mode:
                if data.get("type") == "ready":
                    flight = self.record.begin(mode)
                if data.get("type") in ("ready", "state"):
                    self.record.append(flight, data.get("state", data.get("sample")))
            elif isinstance(data.get("entities"), list):
                for row in data["entities"]:
                    if isinstance(row, dict) and row.get("source") == "scenario":
                        self.record.append(self.fleet, row, row.get("entity_id"))

        try:
            await app(scope, receive, observe)
        finally:
            self.record.finish(flight)

    async def response(self, app, scope, receive, send):
        path = scope["path"]
        body = bytearray()
        status = None
        at_start = self.record.flight
        fleet = self.fleet

        async def read():
            message = await receive()
            if path == CONTROL and message["type"] == "http.request" and len(body) <= 8192:
                body.extend(message.get("body", b"")[:8193 - len(body)])
            return message

        async def observe(message):
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
            # The three routes return JSONResponse (one body). Do not buffer arbitrary
            # files, state replays, exports, or responses from any other endpoint.
            if (message["type"] == "http.response.body" and status in (200, 201)
                    and not message.get("more_body", False)):
                if path == RUN and status == 201 and self.record.flight is at_start:
                    states = packet(message.get("body")).get("states")
                    if isinstance(states, list) and states:
                        flight = self.record.begin("single")
                        for row in states:
                            self.record.append(flight, row)
                        self.record.finish(flight)
                elif path == CONTROL and len(body) <= 8192 and fleet is self.fleet:
                    action = packet(body).get("action")
                    if action == "play" and not self.fleet and self.record.flight is at_start:
                        self.scenario = packet(message.get("body")).get("scenario_id")
                        self.fleet = self.record.begin("multi")
                    elif action in ("stop", "reset", "close_control", "release_control"):
                        self.close()
                elif path == STATUS and fleet is self.fleet:
                    state = packet(message.get("body"))
                    if (state.get("state") == "finished" and
                            (not self.scenario or state.get("scenario_id") == self.scenario)):
                        self.close()
            await send(message)

        await app(scope, read, observe)

    def close(self):
        self.record.finish(self.fleet)
        self.fleet = self.scenario = None
