"""Three floating venues of Banpo Hangang Park. Heights from the official venue schedule.
https://www.somesevit.co.kr/kr/company/facilities.do
Plan centres and axes fit the three registered floats. Rings approximate the glazed envelopes.
"""
from dataclasses import dataclass
from math import atan2, cos, hypot, radians, sin


@dataclass(frozen=True)
class Island:
    NAME: str
    NORTH: float
    EAST: float
    HEIGHT: float
    heading: float
    a: float
    b: float
    profile: tuple  # (height, fraction of platform radius)

    def plan_bounds(self):
        """Include the rotated pontoon where it projects outside the older registered outline."""
        c, s = cos(radians(self.heading)), sin(radians(self.heading))
        dn, de = hypot(self.a*c, self.b*s), hypot(self.a*s, self.b*c)
        return self.NORTH-dn, self.NORTH+dn, self.EAST-de, self.EAST+de

    def scale(self, theta):
        if self.NAME == "가빛":
            return 1 + .072*cos(3*theta) + .046*sin(5*theta)
        return 1 + .04*sin(2*theta)

    def touches(self, north, east, bottom, top, radius):
        if bottom > self.HEIGHT + radius:
            return False
        dn, de = north - self.NORTH, east - self.EAST
        c, s = cos(radians(self.heading)), sin(radians(self.heading))
        x, y = (dn*c+de*s)/self.a, (dn*s-de*c)/self.b
        if bottom < 1.33 + radius:
            return hypot(x,y) <= 1 + radius/self.b
        reach = (hypot(x,y) - radius/self.b) / self.scale(atan2(y,x))
        for (h0,r0),(h1,r1) in zip(self.profile, self.profile[1:]):
            if h0 > top+radius or h1 < bottom-radius:
                continue
            if h1 == h0:
                if reach <= max(r0,r1):
                    return True
                continue
            h = min(h1, top+radius) if r1>r0 else max(h0,bottom-radius)
            if reach <= r0 + (r1-r0)*(h-h0)/(h1-h0):
                return True
        return False


ISLANDS = (
    Island("가빛", 213.1, 13.6, 27., 20., 46., 34.,
           ((1.3,.73), (6.,.75), (14.,.8), (18.,.82), (18.,.43), (26.5,.45), (27.,.4))),
    Island("채빛", 293.9, 105.7, 21., 63., 41., 25.,
           ((1.3,.61), (6.,.7), (12.,.75), (16.,.71), (18.,.62), (20.,.48), (21.,.28))),
    Island("솔빛", 303.8, 7.4, 13., 35., 25., 21.,
           ((1.3,.72), (6.,.75), (10.,.74), (12.,.62), (13.,.53))),
)
