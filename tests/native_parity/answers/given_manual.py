"""The stick of a hand flown aircraft on the map, for the stories that fly one."""
NEUTRAL = {'throttle': 0, 'roll': 0, 'pitch': 0, 'yaw': 0, 'flight_mode': 'multirotor'}


def decks(plan, height):
    """The decks of both ends, as the map sends them: a square around the stand, at the height the map has there."""
    plan = plan.get('plan', plan)
    ends = {'one end': (plan['request']['from_vertiport'], plan['legs'][0]['path'][0]),
            'other end': (plan['request']['to_vertiport'], plan['legs'][-1]['path'][-1])}
    return [{'id': port, 'height_m': height, 'outline': [[at[0] + east, at[1] + north] for east, north in ((-.002, -.002), (.002, -.002), (.002, .002), (-.002, .002))]}
            for port, at in ends.values()]


class Stick:
    """Sends the stick twenty times a second, the way the page does, and keeps every answer."""

    def __init__(self, s, socket, plan):
        self.s, self.socket, self.plan, self.number, self.sample = s, socket, plan, 0, {}

    async def hold(self, seconds, every=1, **stick):
        for _ in range(round(seconds * 20)):
            await self.s.wait(.05)
            self.number += 1
            await self.socket.send({'sequence': self.number, **NEUTRAL, **stick})
            answer = await self.socket.receive(2, keep=self.number % every == 0)
            if answer and answer.get('sample'):
                self.sample = answer['sample']

    async def ask(self, **message):
        await self.socket.send(message)
        return await self.socket.receive(3)
