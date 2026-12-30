"""Three elevated photo decks which end above the ground in the Seoul scene.

Use the mapped pair of carriageways at each crossing. Elevations, the
walks, piers, lane transitions and joints are visual estimates on FABDEM.
Only the decorative street layer uses the matching profiles.
"""
from dataclasses import dataclass
import io

import numpy as np
from PIL import Image

from tree_tiles import ecef, enu_frame


@dataclass(frozen=True)
class Span:
    name: str
    pair: tuple
    lanes: int
    width: float
    walk: float
    piers: tuple


SPANS = {
    "vp001": (Span("seoul", (453143060, 453143057), 6, 20.5, 3.85, (44, 87, 136, 196, 254)),),
    "vp002": (Span("olympic", (471814499, 471814501), 3, 10.5, 2.55, (51, 98, 147, 195)),
              Span("bongeunsa", (46619258, 1096256576), 2, 6.75, 3.15, (46, 99, 152, 205))),
}
# At Seoul Bridge the two mapped spans end above Olympic-daero. Run
# straight on down their two continuations to the first level junction.
CONTINUATIONS = (204683958, 204683960)
IDS = set(CONTINUATIONS).union(*(s.pair for spans in SPANS.values() for s in spans))
SIZE, SCALE = 1536, 30.


def verge(rng, grain):
    """A worn bank with grass tussocks at three scales. Wrap along the road."""
    y, x = np.indices((512, 512))
    def patches(n):
        table = rng.standard_normal((n, n))
        i, u = np.divmod(x*n/512., 1.)
        j, v = np.divmod(y*n/512., 1.)
        i, j, u, v = i.astype(int), j.astype(int), smooth(u), smooth(v)
        a, b = (i+1) % n, (j+1) % n
        return ((1.-u)*table[j, i]+u*table[j, a])*(1.-v) + ((1.-u)*table[b, i]+u*table[b, a])*v
    dry = np.clip(.48 + .24*patches(8) + .15*patches(42), 0., 1.)
    detail = 9.*patches(95) + .72*grain + rng.normal(0., 9., grain.shape)
    return [88., 106., 62.] + dry[..., None]*[68., 36., 41.] + detail[..., None]


def texture(stone):
    """A long repeat along the lanes keeps the dashes sharp in a shallow
    approach view. Separate rows for edges, walks, walls and hatched islands.
    """
    y, x = np.indices((1024, 512))
    gravel = np.tile(np.frombuffer(stone, np.uint8).reshape(256, 256), (4, 2)).astype(float) - 127.5
    along, side = (x+.5) / 8., (y+.5-32) / SCALE
    offset = abs((side-.29) % 3.25 - 1.625)
    rut = np.exp(-((offset-.85)/.24)**2)
    wear = np.clip(.94 + .004*gravel, .58, 1.)
    rubber = 7 * rut + 2.5 * np.sin(along * np.pi/8 + side*.6)
    # Match the adjacent ground in the lit scene. The lit GLB picks up
    # blue skylight that is absent from the ground's post-process paint.
    asphalt = (gravel*.56 - rubber)[:, :, None] + [136., 133., 131.]
    rng = np.random.default_rng(453143060)
    for k in range(6):
        line = .29 + k*3.25
        for start in rng.uniform(0., 51., 3):
            patch = ((along > start) & (along < start + rng.uniform(3., 12.))
                     & (side > line+.04) & (side < line + rng.uniform(1.45, 3.2)))
            asphalt[patch] *= rng.uniform(.90, 1.05)
    paint = np.clip(wear + rng.normal(0., .06, x.shape), .55, 1.)
    paint[rng.random(x.shape) < .04] *= .32
    for k in range(6):
        mask = np.clip(.5 + (.086 - abs(side-.29-k*3.25))*SCALE, 0., 1.) * paint
        if k:
            mask *= (along % 8) < 3.25
        colour = [255, 246, 219] if k else [255, 191, 46]
        asphalt += mask[:, :, None] * (colour - asphalt)
    # Straight-ahead arrows in the through lanes. U increases in each
    # lane's own direction of traffic, including the opposite carriageway.
    arrow = (offset < .135) & (along > 14.) & (along < 18.)
    arrow |= (along >= 17.) & (along < 19.2) & (offset < .42 * (19.2-along)) & (offset < .13 + .8*(along-17.))
    mask = arrow * (side > .4) * (side < 9.8) * paint
    asphalt += mask[:, :, None] * ([254, 248, 228] - asphalt)
    edge = np.clip(.5 + (2.25-abs(y-658.5)), 0., 1.) * paint
    asphalt += edge[:, :, None] * ([242, 238, 214] - asphalt)
    # A dark drainage seam, a warm paved walk with staggered paver joints,
    # and a concrete strip with its own aggregate for the faces below.
    asphalt[665:668] *= .53
    grout = ((y % 10 == 0) | ((x + (y//10 % 2)*8) % 16 == 0))
    tile = (gravel*.46 + rng.normal(0., 3., x.shape) - 27.*grout)[:, :, None] + [175., 146., 129.]
    asphalt[690:834] = tile[690:834]
    asphalt[840:956] = (190. + .66*gravel[840:956])[:, :, None] + [1., 0., -3.]
    # Panel seams, a slightly stained toe, and a separate white paint swatch.
    panel = ((x % 128 < 2) | (y == 909)) & (y >= 891) & (y < 954)
    asphalt[panel] *= .69
    asphalt[891:955] *= np.linspace(1., .74, 64)[:, None, None]
    asphalt[960:995] = (132.+.4*gravel[960:995]+86*(x[960:995] < 52))[:, :, None] + [2., 0., -5.]
    asphalt[1000:] = (paint[1000:]*245)[:, :, None] + [6., 2., -23.]
    asphalt = np.vstack([asphalt, verge(rng, gravel[:512])])
    out = io.BytesIO()
    Image.fromarray(np.clip(asphalt, 0, 255).astype(np.uint8)).save(out, "JPEG", quality=91, subsampling=0)
    return {"image": out.getvalue(), "mime": "image/jpeg", "wrap": 10497, "roughness": .92, "mask": False}


def smooth(t):
    v = np.clip(t, 0., 1.)
    return v*v*(3.-2.*v)


class Crossing:
    """Coordinates along and left of the measured span. The ends sample
    the render grid independently across the road, including the walks.
    """
    def __init__(self, spec, ways, centre, dem):
        self.spec, self.centre, self.dem = spec, centre, dem
        self.scale = np.array([111320*np.cos(np.radians(centre[1])), 110980.])
        tracks = []
        for key, sign in zip(spec.pair, (1, -1)):
            line, tags = ways[key]
            if tags.get("bridge") != "yes" or tags.get("oneway") != "yes":
                raise ValueError(f"Recheck crossing {key}")
            tracks.append((np.asarray(line[::sign])-centre)*self.scale)
        self.origin = sum(p[0] for p in tracks)/2
        axis = sum(p[-1] for p in tracks)/2 - self.origin
        length = np.linalg.norm(axis)
        self.forward = axis / length
        self.left = self.forward[::-1] * [-1., 1.]
        self.start, self.end = 0., length
        self.span = length
        if spec.name == "seoul":
            for i, (key, sign) in enumerate(zip(CONTINUATIONS, (1, -1))):
                tail = (np.asarray(ways[key][0][::sign])-centre)*self.scale
                if np.linalg.norm(tail[0]-tracks[i][-1]) > .02:
                    raise ValueError("Recheck the approach to Seoul Bridge")
                tracks[i] = np.vstack((tracks[i], tail[1:]))
            self.end = length + 82.
        if spec.name == "bongeunsa":
            # Meet the raised T. The road through the car park is just
            # 15 m west of the mapped joint and passes below this deck.
            self.start = -10.8
        self.edges = []
        for line in tracks:
            distance = (line - self.origin) @ self.forward
            if np.any(np.diff(distance) <= 0.):
                raise ValueError("The approach has reversed")
            self.edges.append((distance, (line-self.origin) @ self.left))
        self.parts = []

    def xy(self, at, offset):
        return self.origin + np.asarray(at)[..., None]*self.forward + np.asarray(offset)[..., None]*self.left

    def ground(self, xy):
        at = xy / self.scale + self.centre
        return self.dem.at(at[..., 0], at[..., 1])

    def level(self, at, offset):
        # Follow crossfall at both joints, fading to a level transverse
        # section over the piers. A steep bank must not twist the span.
        t = (at-self.start)/(self.end-self.start)
        def at_end(s):
            centre = self.ground(self.xy(s, 0.))
            side = self.ground(self.xy(s, offset))
            return centre + (side-centre) * smooth(1.-abs(at-s)/54.)
        first, last = at_end(self.start), at_end(self.end)
        if self.spec.name == "seoul":
            # Stay above *both* carriageways of the expressway, including
            # the skewed southbound one on the southern bank.
            high = 40.25
            z = high - (high-first)*np.maximum(0., 1.-at/157.)**1.32
            z -= (high-last)*np.maximum(0., 1.-(self.end-at)/108.)**1.18
        else:
            if self.spec.name == "bongeunsa":
                first = np.full_like(t, 39.55)
            z = (1.-t)*first + t*last + 2.55*np.sin(np.pi*t)
        return z + .085

    def traffic(self, ways, frame):
        """Join only the two open primary roads. The visual street grid
        quantises its graph nodes to 25 cm. Matching the two exact endpoints
        keeps the lower roads, even those directly under the span, separate.
        """
        def point(xy):
            return np.array(frame.local(*(xy/self.scale+self.centre)))

        def joint(ll):
            return [round(4*x)/4 for x in frame.local(*ll)]

        origin = point(self.origin)
        stations = np.linspace(0., self.end, 1+int(np.ceil(self.end/6.)))
        step = point(self.xy(stations[1], 0.))-origin
        axis = step / (step @ step)
        transverse = point(self.xy(0., 1.))-origin
        across = transverse / (transverse @ transverse)
        for i, key in enumerate(self.spec.pair):
            line, tags = ways[key]
            if tags["highway"] != "primary":
                continue
            # Keep the through lanes on the narrow approaches. The extra
            # marked lanes across the middle do not create new routes.
            seoul = self.spec.name == "seoul"
            count = 3-i if seoul else self.spec.lanes
            # Use the same two edges as the triangles carrying the paint.
            # Across the steep western landing the two outer wheels would
            # otherwise miss the surface by nearly half a metre.
            sign, _, inner, _, width = self.carriageway(stations, i)
            lip = inner + sign*(width-.59)
            z = self.level(stations, inner)
            slope = (self.level(stations, lip)-z)/(lip-inner)
            level = z-slope*inner
            course = []
            for s in np.linspace(0., self.span, 9)[1:-1]:
                side = np.interp(s, *self.edges[i])
                if seoul and not i:
                    side += 1.62*smooth(s/83.)*smooth((self.span-s)/44.)
                course.append(point(self.xy(s, side)).round(2).tolist())
            approaches = []
            if seoul:
                for ll in ways[CONTINUATIONS[i]][0]:
                    at = ((np.asarray(ll)-self.centre)*self.scale-self.origin) @ self.forward
                    if at < self.end+9.:
                        approaches.append(joint(ll))
            yield dict(way=key, lanes=count, start=joint(line[0]), end=joint(line[-1]),
                       via=course[::-1] if i else course, approach=approaches,
                       deck=dict(x=round(origin[0], 2), y=round(origin[1], 2),
                                 u=round(axis[0], 8), v=round(axis[1], 8), left=across.round(7).tolist(),
                                 slope=slope.round(5).tolist(), heights=level.round(3).tolist()))

    def ribbon(self, at, left, right, a, b, row_a, row_b, shade, sign=1, *, keep=None,
               repeat=16., slant=0., phase=0., project=None):
        """One longitudinal face. Render crisp creases using independent normals."""
        points, coords = [], []
        for offset, level, row in ((left, a, row_a), (right, b, row_b)):
            xy = (project or self.xy)(at, offset)
            points.append(np.column_stack([xy, level+np.zeros_like(at)]))
            coords.append(np.column_stack([(at+phase+slant*offset)/repeat, (row+np.zeros_like(at))/SIZE]))
        order = np.column_stack((np.arange(len(at)-1), np.arange(1, len(at))))
        if keep is not None:
            order = order[keep]
        if not len(order):
            return
        pos, uv = (np.concatenate([pair[0][order], pair[1][order[:, ::-1]]], axis=1) for pair in (points, coords))
        color = np.ones((len(order), 4, 4))
        color[:, :, :3] = np.asarray(shade)
        if sign < 0:
            pos, uv, color = pos[:, ::-1], uv[:, ::-1], color[:, ::-1]
        self.parts.append((pos, uv, color))

    def lane(self, at, sign, centre, inner, lanes, width):
        """From the median towards the outside walk. Lane paint is anchored
        at the median while additional lanes open towards the shoulder.
        """
        edge = inner + sign*width
        def strip(p, q, h, k, a, b, shade, **kwargs):
            self.ribbon(at, p, q, self.level(at, p)+h, self.level(at, q)+k, a, b, shade, sign, **kwargs)
        # A low concrete separator and diagonal hatch in the widening
        # gore between the two carriageways. Drop the nose at the ends.
        taper = np.clip(np.minimum(at-self.start, self.end-at)/5., .1, 1.)
        # The two exits diverge on the south bank. Continue the kerbs
        # along them, opening out into the unpaved strip between the roads.
        gap = np.zeros_like(at)
        if self.spec.name == "seoul":
            gap = np.maximum(0., abs(inner-centre)-1.75)*smooth((at-244.)/42.)
        separator = centre+sign*gap
        cap, foot = separator+sign*.14, separator+sign*.36
        high = (.71-.47*smooth(gap/4.))*taper
        if self.spec.name == "seoul":
            # Keep the texture scale fixed across the diverging exits.
            strip(centre, separator, -.04, .10*taper, 1280, 1280+sign*gap*15, .94,
                  keep=gap[1:] > 0., repeat=34.)
            strip(separator, separator, .10*taper, high, 896, 939, .71, keep=gap[1:] > 0.)
        strip(separator, cap, high, high, 857, 868, 1.)
        strip(cap, foot, high, .035, 893, 952, .94)
        strip(foot, inner, .035, 0., 969, 987, .88, repeat=5., slant=sign)
        lip = edge - sign*.59
        intensity = .978 + .022*np.sin(at*.33) + .014*np.cos(at*.77+sign)
        intensity[np.isin(at, self.joints)] *= .30
        wear = np.column_stack([intensity[:-1], intensity[1:], intensity[1:], intensity[:-1]])[:, :, None]
        strip(inner, lip, 0., 0., 32, 32+SCALE*(3.25*lanes-.01), wear, repeat=-sign*64.)
        strip(lip, edge, 0., 0., 650, 668, wear)
        far = edge + sign*self.spec.walk
        if self.spec.name == "seoul":
            # Lower the footway at the slip road mouths.
            taper = np.minimum(taper, np.maximum(.02, smooth((self.end-at-17.)/12.)))
        strip(edge, edge, 0., .15*taper, 860, 885, .67)
        strip(edge, edge+sign*.24, .15*taper, .15*taper, 860, 885, .99)
        strip(edge+sign*.24, far, .15*taper, .19*taper, 702, 813, .94)
        top = self.level(at, far)
        # Narrow parapet, inset metal handrail and a shadow line on
        # the outer girder. The rail runs down into each landing.
        for (x, z), (y, h), shade in (
                ((0, .19), (0, .78), .78), ((0, .78), (.24, .78), .93),
                ((.24, .78), (.24, .14), .70), ((.24, .14), (.16, .05), .46),
                ((.16, .05), (.16, -.20), [.34, .42, .47])):
            strip(far+sign*x, far+sign*y, z*taper, h*taper, 855, 889, shade)
        landing = (at-self.start < 11.) | (self.end-at < 14.)
        if self.spec.name == "seoul":
            landing |= at >= 249.
        bottom = np.where(landing, self.ground(self.xy(at,far))-.4, top-1.16)
        self.ribbon(at, far+sign*.16, far, top-.2*taper, bottom, 893, 952, .89, sign)
        # The underside runs between the beams. The retaining walls only
        # come down at the ends, clear of the streets along the river.
        return far, bottom

    def box(self, s, side, base, length, width, height, shade, row=860):
        """A fitting in the deck frame, sharing the existing material and draw."""
        x = s + length*np.array([-.5, .5, .5, -.5])
        y = side + width*np.array([-.5, -.5, .5, .5])
        bottom = np.column_stack([self.xy(x, y), np.full(4, base)])
        corners = np.vstack([bottom, bottom+[0., 0., height]])
        faces = [[3, 2, 1, 0], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]]
        uv = np.tile([[0., row/SIZE], [.12, row/SIZE], [.12, (row+14)/SIZE], [0., (row+14)/SIZE]], (6, 1, 1))
        color = np.ones((6, 4, 4))
        color[:, :, :3] = shade
        self.parts.append((corners[faces], uv, color))

    def lamps(self, at, edge, sign):
        # Alternate the poles on the narrower crossings. Stop short of
        # the expressway which runs above the west end of Olympic-ro.
        seoul = self.spec.name == "seoul"
        last = self.end-(56. if self.spec.name == "olympic" else 28.)
        start = 28. if seoul or sign < 0 else 47.
        for s in np.arange(start, last, 39.):
            side = np.interp(s, at, edge)-sign*(self.spec.walk-.78)
            z = np.interp(s, at, self.level(at, side))+.12
            height = 9.1 if seoul else 8.15
            steel = [.46, .49, .50]
            self.box(s, side, z, .38, .38, .54, .64)
            self.box(s, side, z+.5, .17, .17, height-.46, steel)
            self.box(s, side-1.3*sign, z+height-.1, .11, 2.7, .12, steel)
            self.box(s, side-2.7*sign, z+height-.19, .46, 1.12, .2, .86)

    def supports(self, at, outer):
        for station in self.spec.piers:
            half = np.interp(station, at, outer) * .62
            for off in (-half, half):
                height = np.interp(station, at, self.level(at, off))
                s = np.array([station-.98, station+.98])
                base = self.ground(self.xy(s, off)) - 2.
                top = height-1.58
                self.ribbon(s, off-1.15, off-1.15, base, top, 950, 892, .82)
                self.ribbon(s, off+1.15, off+1.15, top, base, 892, 950, .89)
                for i in range(2):
                    side = np.array([s[i], s[i]])
                    self.ribbon(side, np.array([off-1.15, off+1.15]), np.array([off-1.15, off+1.15]),
                                base[i], top, 950, 892, .83, 1 if i else -1)
            # Shared bearing cap under the pair.
            s = np.array([station-1.45, station+1.45])
            z = self.level(s, 0.)
            for i in (-1, 1):
                a = (half+2.)*i
                self.ribbon(s, a, a, z-.76, z-2.1, 860, 905, .65, i)
                ends = np.full(2, station+i*1.45)
                sides = np.array([-half-2., half+2.])
                self.ribbon(ends, sides, sides, z[(i+1)//2]-2.1, z[(i+1)//2]-.76, 860, 905, .73, i)
            self.ribbon(s, half+2., -half-2., z-2.1, z-2.1, 860, 950, .38)

    def carriageway(self, at, i):
        paths = [np.interp(at, *line) for line in self.edges]
        centre = (paths[0]+paths[1])/2
        sign = 2*i-1
        lanes, width = self.spec.lanes, self.spec.width
        if self.spec.name == "seoul":
            # The full six lanes join three at the park. The other bank
            # fans out to separate three- and two-lane exits.
            enter, leave = smooth(at/83.), smooth((at-211.)/98.)
            lanes = 3. + 3.*enter - (3.+i)*leave
            width = 10.5 + 10.*enter - (10.+3.25*i)*leave
        inner = centre + sign*np.maximum(.55, sign*(paths[i]-centre)-width/2)
        return sign, centre, inner, lanes, width

    def draw(self):
        self.joints = np.linspace(self.start+4., self.end-4., 6)
        grid = np.linspace(self.start, self.end, int((self.end-self.start)/5)+1)
        grid = grid[np.min(abs(grid[:, None]-self.joints), axis=1) > .45]
        at = np.sort(np.r_[grid, self.joints-.13, self.joints, self.joints+.13])
        (a, za), (b, zb) = [self.lane(at, *self.carriageway(at, i)) for i in range(2)]
        self.ribbon(at, b, a, zb, za, 858, 950, .34)
        self.supports(at, (b-a)/2)
        self.lamps(at, a, -1)
        self.lamps(at, b, 1)
        if self.spec.name == "bongeunsa":
            self.bank_junction()
        return self.arrays()

    def bank_junction(self):
        """Bring Tancheondong-ro up to the east joint on a low retaining wall.
        Leave the surface open across the T and put the walks on the plateau.
        """
        origin, forward, left = self.origin, self.forward, self.left
        self.origin = self.xy(self.start-6.6, 0.)
        self.forward, self.left = -left, forward
        at = np.r_[np.linspace(-99., -20., 20), -16., -11., 0., 11., 16., np.linspace(20., 98., 20)]
        mid = .5*(at[1:]+at[:-1])
        end = abs(mid) > 11.
        def top(side):
            ground = self.ground(self.xy(at, side))
            south = ground + (39.55-ground)*smooth((98.+at)/78.)
            north = 39.55 - 1.25*smooth((at-20.)/78.)
            return .085 + np.where(at < 0., south, north)
        # The lane and edge bands use the same scale as the crossing.
        for sign in (-1, 1):
            edge = 6.75*sign
            self.ribbon(at, 0., 6.16*sign, top(0.), top(6.16*sign), 36, 226, 1., sign, keep=end,
                        repeat=-sign*64., phase=sign*8.)
            self.ribbon(at, 6.16*sign, edge, top(6.16*sign), top(edge), 650, 668, 1., sign, keep=end)
            self.ribbon(at, 0., edge, top(0.), top(edge), 51, 109, 1., sign, keep=~end, repeat=64., phase=40.)
            outer = 8.25*sign
            keep = end if sign > 0 else None
            self.ribbon(at, edge, edge, top(edge), top(edge)+.15, 870, 880, .69, sign, keep=keep)
            self.ribbon(at, edge, outer, top(edge)+.15, top(outer)+.15, 855, 900, .9, sign, keep=keep)
            self.ribbon(at, outer, outer, top(outer)+.15, self.ground(self.xy(at, outer))-.25,
                        893, 951, 1., sign, keep=keep)
            fence = top(outer)+.15+.68*smooth((at+94.)/45.)
            cap = outer-sign*.21
            self.ribbon(at, cap, cap, top(cap)+.14, fence, 865, 884, .75, sign, keep=keep)
            self.ribbon(at, cap, outer, fence, fence, 862, 881, .98, sign, keep=keep)
            self.ribbon(at, outer, outer, fence, top(outer)+.14, 868, 889, .86, sign, keep=keep)
        for s in (-16., 16.):
            for side in np.arange(-6.2, 6., .86):
                self.ribbon(np.array([s-2., s+2.]), side, side+.47, 39.66, 39.66, 1006, 1017, 1.)
        # The north approach divides. A skew joint meets the end of the
        # photo ramp from Olympic-daero. The other arm reaches the road
        # under the expressway. Both meet the full width of the same T.
        joint = self.xy(98., np.array([6.75, 0., -6.75]))
        # Resurface the last curve as far as the fork. At the toe the old
        # texture has a tree shadow baked all the way across both lanes.
        self.link([[-204.6, 571.5], [-197.95, 576.95]], joint[:2], 45.22, 38.385, 2, lead=(
            ((-258., 635.6), (-250.1, 642.35), 49.42),
            ((-247.6, 632.1), (-240.9, 638.75), 49.41),
            ((-236.65, 625.8), (-233.55, 634.2), 49.43),
            ((-231.4, 621.2), (-224.7, 626.8), 49.41),
            ((-225.3, 613.7), (-218.65, 619.3), 48.44),
            ((-218.9, 605.4), (-212.0, 610.9), 48.31),
            ((-216.8, 600.95), (-210., 606.5), 48.22),
            ((-211.1, 589.45), (-204.4, 595.), 48.06),
        ))
        self.link(joint[1:, :], [[-197.65, 550.4], [-190.7, 551.]], 38.385, None, 2, reverse=True)
        # The eastbound main deck also ends above the modelled bank.
        self.link([[-119.95, 641.05], [-121.45, 657.4]], [[3., 653.6], [3., 667.35]], 47.34, None, 4)
        self.origin, self.forward, self.left = origin, forward, left

    def link(self, start, finish, height, landing, lanes, *, reverse=False, lead=()):
        """A skew joint at each end. Each pair runs from right to left in
        the direction of travel. The faces of the fill reach the ground.
        """
        start, finish = np.asarray(start), np.asarray(finish)
        if reverse:
            start, finish = start[::-1], finish[::-1]
        distance = np.linalg.norm((finish-start).mean(axis=0))
        at = np.linspace(0., distance, 1+int(np.ceil(distance/3.)))
        t = at/distance
        # Both branches meet the T along the same transverse section.
        right, left = (start[:, None] + t[None, :, None]*(finish-start)[:, None])
        if lead:
            r, l, levels = zip(*lead)
            right, left = np.vstack([r, right]), np.vstack([l, left])
            steps = np.diff((right+left)[:len(lead)+1]/2, axis=0)
            at = np.r_[-np.cumsum(np.linalg.norm(steps, axis=1)[::-1])[::-1], at]
        cross = left-right
        width = np.linalg.norm(cross, axis=1)
        def across(_, side):
            return right + cross*(np.asarray(side)/width)[:, None]
        def top(side):
            target = self.ground(across(at, side)[-1]) + .085 if landing is None else landing
            up = height + t*(target-height)
            return np.r_[levels, up] if lead else up
        def surface(a, b, z, h, u, v, light, **options):
            self.ribbon(at, a, b, top(a)+z, top(b)+h, u, v, light, project=across, **options)
        surface(0., .53, 0., 0., 667, 650, .99)
        surface(.53, width, 0., 0., 32+SCALE*(3.25*lanes-.01), 32, .99, repeat=64., phase=-18.)
        fade = smooth((distance-at)/12.) if landing is None else smooth((at-at[0])/7.)
        for i in (-1, 1):
            edge = width if i > 0 else 0.
            tip = edge + i*.29
            surface(edge, edge, 0., .68*fade+.02, 855, 890, .92, sign=i)
            surface(edge, tip, .68*fade+.02, .68*fade+.02, 863, 880, 1., sign=i)
            bottom = np.where(at < 0., top(tip)-1., self.ground(across(at, tip))-.24)
            self.ribbon(at, tip, tip, top(tip)+.68*fade+.02, bottom,
                        893, 951, .95, i, project=across)
        if lead:
            # Keep the parking aisle open between two bearings on the
            # curve. The soffit meets the toe of the retaining wall.
            surface(-.29, width+.29, -1., -1., 897, 951, .48, sign=-1, keep=at[:-1] < 0.)
            for k in (2, 6):
                foot = (right[k]+left[k])/2
                station, side = (foot-self.origin) @ np.array([self.forward, self.left]).T
                base = self.ground(foot).item()-.4
                cap = levels[k]-1.95
                self.box(station, side, base, 1.65, 1.65, cap-base, .9)
                self.box(station, side, cap, 2.4, 4.3, 1.17, .8)
        # Close the end of the retaining wall. The curved reach above the
        # parking aisle stays open underneath, including the earlier span.
        if not reverse:
            edge = start[1]-start[0]
            along = np.array([0., np.linalg.norm(edge)])
            def wall(s, _):
                return start[0] + s[:, None]*edge/along[-1]
            self.ribbon(along, 0., 0., height-.04, self.ground(start)-.24,
                        893, 951, .86, project=wall)

    def arrays(self):
        pos, uv, colour = (np.concatenate(parts) for parts in zip(*self.parts))
        # Convert the heights above the ellipsoid to the port's tangent frame.
        geo = pos[..., :2] / self.scale + self.centre
        enu = (ecef(geo[..., 0], geo[..., 1], pos[..., 2]) - ecef(*self.centre, 0.)) @ np.asarray(enu_frame(*self.centre)).T
        xyz = enu[..., [0, 2, 1]] * [1., 1., -1.]
        normal = np.cross(xyz[:, 1]-xyz[:, 0], xyz[:, 3]-xyz[:, 0])
        size = np.linalg.norm(normal, axis=1)
        if (size < 1e-7).any() or not np.isfinite(xyz).all():
            raise ValueError("Check the crossing faces against the DEM")
        arrays = dict(position=xyz.reshape(-1, 3), normal=(normal/size[:, None]).repeat(4, axis=0),
                      uv=uv.reshape(-1, 2), color=colour.reshape(-1, 4),
                      index=(np.arange(len(pos))[:, None]*4 + [0, 1, 2, 0, 2, 3]).ravel())
        return arrays, enu.reshape(-1, 3)
