"""Help for stories with a flight on a socket (not an area): the drone room, the vehicle twin, the practice of an air taxi."""


class Flight:
    def __init__(self, s, socket):
        self.s, self.socket, self.state = s, socket, {}

    @classmethod
    async def start(cls, s, path, label, request, *, headers=None, loose=None):
        """Opened and answered: `ready` is None when the flight was refused."""
        socket = await s.socket(path, label, headers=headers, loose=loose)
        flight = cls(s, socket)
        flight.ready = None
        if socket.closed is None:
            await socket.send(request)
            answer = await socket.receive(20)
            if answer and answer.get('type') == 'ready':
                flight.ready, flight.state = answer, answer.get('state') or {}
            else:
                await socket.receive(1)
        return flight

    async def fly(self, seconds, stick=None, *, every=25, until=None):
        """So many seconds of the server, with the stick held; one report in `every` is kept, and every one that is no report."""
        for index in range(int(seconds * 25)):
            if stick is not None and index % 5 == 0:
                await self.socket.send({'type': 'input', 'input': stick})
            answer = await self.socket.receive(5, keep=False)
            if answer is None:
                self.s.note(f'{self.socket.label} ended', self.socket.closed)
                return False
            if answer.get('type') != 'state' or index % every == 0:
                self.s.keep('WS', self.socket.path, f'{self.socket.label} flown', 200, [('content-type', 'application/json')], text(answer), self.socket.loose)
            self.state = answer.get('state') or self.state
            if until and until(self.state):
                self.s.keep('WS', self.socket.path, f'{self.socket.label} there', 200, [('content-type', 'application/json')], text(answer), self.socket.loose)
                return True
        return until is None

    async def act(self, action, value=None):
        await self.socket.send({'type': 'action', 'action': action, **({} if value is None else {'value': value})})

    async def close(self):
        await self.socket.close()


def text(value):
    import json
    return json.dumps(value, ensure_ascii=False).encode()
