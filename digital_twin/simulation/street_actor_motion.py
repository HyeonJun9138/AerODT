"""Time-parametrized motion along a closed street or pavement, in metres and seconds."""

from bisect import bisect_right
from math import atan2, ceil, degrees, radians, sqrt


# Longitudinal acceleration, braking, lateral acceleration, path smoothing
# half-length, and dwell at a designated stop. These are urban scenario parameters.
LIMITS = {
    "person": (1.4, 2.0, 2.3, .45, 2.0),
    "car": (2.6, 4.0, 3.4, 1.6, 1.8),
    "van": (2.0, 3.3, 2.6, 1.9, 2.2),
    "bus": (1.1, 2.0, 1.65, 2.8, 3.5),
    "bicycle": (1.4, 2.4, 2.1, .9, 1.0),
    "scooter": (1.15, 2.7, 1.9, .86, 1.0),
}


class StreetMotion:
    def __init__(self, path, kind, cruise, stop=None):
        accel, brake, lateral, radius, dwell = LIMITS[kind]
        self.path = path
        self.radius = radius
        self.length = path.chainage[-1]
        count = max(4, ceil(self.length / 1.25))
        self.ds = self.length / count
        # The integral of a linear path has an exact quadratic expression in each segment.
        self.area = [(0., 0.)]
        for i, (a, b) in enumerate(zip(path.points, path.points[1:])):
            ds = path.chainage[i+1] - path.chainage[i]
            self.area.append(tuple(v + .5*ds*(x+y) for v,x,y in zip(self.area[-1], a, b)))
        headings = [self.pose(i*self.ds)[2] for i in range(count)]
        squared = []
        for i in range(count):
            turn = (headings[(i+1)%count] - headings[i-1] + 180) % 360 - 180
            curvature = abs(radians(turn)) / (2*self.ds)
            squared.append(min(cruise**2, lateral/max(curvature, 1e-6)))
        self.stop = None if stop is None else round(stop/self.ds) % count
        self.dwell = dwell
        if self.stop is not None:
            squared[self.stop] = 0.
        # A cyclic forward/backward pass propagates the speed constraints across the seam.
        for _ in range(2):
            for i in range(count):
                squared[i] = min(squared[i], squared[i-1] + 2*accel*self.ds)
            for i in reversed(range(count)):
                squared[i] = min(squared[i], squared[(i+1)%count] + 2*brake*self.ds)
        self.speed = [sqrt(v) for v in squared]
        self.speed.append(self.speed[0])
        self.times = [0.]
        for i in range(count):
            duration = 2*self.ds/(self.speed[i]+self.speed[i+1])
            self.times.append(self.times[-1] + duration + (dwell if i == self.stop else 0.))

    def _integral(self, distance):
        lap, s = divmod(distance, self.length)
        i = min(bisect_right(self.path.chainage, s)-1, len(self.path.points)-2)
        a, b = self.path.points[i:i+2]
        ds = s-self.path.chainage[i]
        f = .5*ds/(self.path.chainage[i+1]-self.path.chainage[i])
        return tuple(lap*total + area + ds*(x+f*(y-x))
                     for total,area,x,y in zip(self.area[-1], self.area[i], a, b))

    def pose(self, distance):
        # Average the path over the body length. The tangent is the difference
        # between the two ends, so wheelbase-scale corners have a continuous heading.
        left, right = distance-self.radius, distance+self.radius
        a,b = self._integral(left),self._integral(right)
        n,e = ((y-x)/(2*self.radius) for x,y in zip(a,b))
        p,q = self.path.pose(left),self.path.pose(right)
        return n,e,degrees(atan2(q[1]-p[1], q[0]-p[0])) % 360

    def time_at(self, distance):
        lap,s = divmod(distance,self.length)
        i = min(int(s/self.ds),len(self.speed)-2)
        x = max(0.,s-i*self.ds)
        v,w = self.speed[i:i+2]
        moving = 2*x/(v+sqrt(max(0.,v*v+(w*w-v*v)*x/self.ds))) if x else 0.
        return lap*self.times[-1]+self.times[i]+(self.dwell if i==self.stop and x else 0.)+moving

    def distance_at(self, time):
        lap,t = divmod(time,self.times[-1])
        i = min(bisect_right(self.times,t)-1,len(self.speed)-2)
        dt = max(0.,t-self.times[i]-(self.dwell if i==self.stop else 0.))
        v,w = self.speed[i:i+2]
        a = (w*w-v*v)/(2*self.ds)
        return lap*self.length+i*self.ds+dt*(v+.5*a*dt)
