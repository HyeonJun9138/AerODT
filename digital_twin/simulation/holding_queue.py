"""PSU-owned waiting reservations, separate from observed aircraft state."""
import math
from functools import lru_cache
from digital_twin.model_library.terminal_paths import segment_distance

# Slack kept in the broad phase so a segment whose true distance is exactly
# the separation is still handed to the exact test, whatever the last bit of
# that test's own rounding does. A millimetre is far above any of it.
BROAD_PHASE_MARGIN_M = 1e-3


def relative(origin, point):
    return ((point[0]-origin[0])*111320.,
            (point[1]-origin[1])*111320.*math.cos(math.radians(origin[0])), point[2]-origin[2])


def nearby(a, b, horizontal, vertical):
    n,e,z = relative(a,b)
    return math.hypot(n,e) < horizontal and abs(z) < vertical


def clip_height(a,b,low,high):
    if abs(b[2]-a[2])<1e-8:
        return (a,b) if low<=a[2]<=high else None
    times=sorted(((low-a[2])/(b[2]-a[2]),(high-a[2])/(b[2]-a[2])))
    first,last=max(0.,times[0]),min(1.,times[1])
    if first>last:return None
    return tuple(tuple(a[i]+(b[i]-a[i])*t for i in range(3)) for t in (first,last))


def blocks_leg(point,start,end,horizontal,vertical):
    p=relative(start,point);delta=relative(start,end)
    part=clip_height((0.,0.,0.),delta,p[2]-vertical,p[2]+vertical)
    return bool(part and segment_distance(part[0][:2],part[1][:2],p[:2],p[:2])<horizontal)


@lru_cache(maxsize=8192)
def _bay_conflict(target, rejoin, other_target, other_rejoin, horizontal, vertical):
    """Fixed geometry only. Current owners and permission are checked separately."""
    return (nearby(target, other_target, horizontal, vertical)
            or blocks_leg(target, other_target, other_rejoin, horizontal, vertical)
            or blocks_leg(other_target, target, rejoin, horizontal, vertical))


def settled_return(claim, observation):
    velocity=observation.get('velocity',(0.,0.,0.))
    return (math.hypot(*velocity[:2])<1 and abs(velocity[2])<.3 and
            nearby(observation['position'],claim['return_hold'],8.,3.))


def paused_return_yields(own, own_observation, other, observation, horizontal, vertical):
    """Only a settled follower yields its future merge to a nearer returner.

    Rank with actual observations, never a hypothetical detour origin. Keep
    the leader's claim for new arrivals, and the full claim while still braking.
    No physical observation, pad reservation or approach authority is released.
    """
    if not own or own.get('state')!='returning' or own_observation is None:
        return False
    if not nearby(own['rejoin'],other['rejoin'],horizontal,vertical):
        return False
    if not settled_return(other,observation):
        return False
    def priority(claim, observed):
        return (math.dist((0.,0.,0.),relative(claim['rejoin'],observed['position'])),
                claim.get('assigned_s',0.),claim['owner'])
    return priority(own,own_observation)<priority(other,observation)


def vacates_paused_corridor(own, own_observation, other, observation, position, target, horizontal):
    """Allow a bounded lateral exit, never passage through a paused merge.

    This relaxes only the uncommanded future leg. The body, fixed stop,
    residual velocity, other moving claims and reserved bays are still screened
    by transfer_clear. The returning leader retains its reservation and must
    recheck the follower's actual commanded exit before resuming.
    """
    if (not own or own.get('state') not in ('blocked','moving','holding','assigned','returning') or
            own_observation is None or not settled_return(other,observation) or
            not nearby(position,own_observation['position'],8.,3.)):
        return False
    delta=relative(position,target)
    # A metre accommodates the engine's geodesic 180 m detour in this local
    # flat projection; it is not a relaxation of the separation tests below.
    if abs(delta[2])>1 or math.hypot(*delta[:2])>max(180.,horizontal*1.5)+1.:
        return False
    start=relative(position,observation['position'])[:2]
    end=relative(position,other['rejoin'])[:2]
    leg=tuple(end[i]-start[i] for i in range(2))
    length_squared=sum(v*v for v in leg)
    if length_squared<1:
        return False
    t=max(0.,min(1.,-sum(start[i]*leg[i] for i in range(2))/length_squared))
    nearest=tuple(start[i]+t*leg[i] for i in range(2))
    # Distance to a convex segment cannot decrease along a ray whose initial
    # derivative is nonnegative. This excludes crossing to the opposite side.
    return (math.hypot(*nearest)<horizontal and
            sum(nearest[i]*delta[i] for i in range(2))<=0 and
            segment_distance(delta[:2],delta[:2],start,end)>=horizontal+10)


def positions(anchor, inbound, horizontal=120., vertical=45.):
    """Six fixed side bays per level; add levels before going farther away.

    The anchor is a route-defined approach entry, never the querying aircraft.
    Bays have an approach-side identity shared by all users of this entry.
    """
    n,e,_ = relative(anchor,inbound)
    length = math.hypot(n,e)
    n,e = (n/length,e/length) if length > 1 else (1.,0.)
    spacing = max(300.,horizontal*1.5)
    lateral = max(480.,horizontal*2)
    scale = 111320.*math.cos(math.radians(anchor[0]))
    for level in range(6):
        for along in (0.,spacing,-spacing):
            for side in (1,-1):
                north,east = n*along-e*lateral*side,e*along+n*lateral*side
                point = (anchor[0]+north/111320.,anchor[1]+east/scale,
                         anchor[2]+level*max(120.,vertical*2))
                yield f'{"R" if side==1 else "L"}{int(along/spacing)+2}-H{level+1}',point


def fato_positions(anchor, rank, horizontal=120.):
    """Candidate bays around one FATO at the queue rank's exact altitude.

    Rank one is ten metres above the authored landing-start altitude, rank two
    twenty metres above it, and so on.  Horizontal alternatives let separate
    FATOs and departure corridors reject one side without losing the level.
    """
    if isinstance(rank, bool) or int(rank) < 1:
        raise ValueError('holding rank must be a positive integer')
    radius=max(180.,float(horizontal)*1.5)
    scale=111320.*math.cos(math.radians(anchor[0]))
    altitude=anchor[2]+10.*int(rank)
    for index,bearing in enumerate(range(0,360,45),1):
        angle=math.radians(bearing)
        north,east=math.cos(angle)*radius,math.sin(angle)*radius
        yield f'Q{int(rank)}-S{index}',(
            anchor[0]+north/111320.,anchor[1]+east/scale,altitude)


def required_bay_height(fixed, bay, floor, side_m):
    """Least bay altitude clearing each sampled strip on the straight transfer."""
    north, east, _ = relative(fixed, bay)
    distance = math.hypot(north, east)
    count = max(1, math.ceil(distance / 50.))
    radius = side_m + distance / (2 * count)
    required = -math.inf
    for i in range(count):
        fraction = (i + .5) / count
        lat, lon = (a + (b - a) * fraction for a, b in zip(fixed[:2], bay[:2]))
        height = floor(lat, lon, radius)
        if not math.isfinite(height):
            return math.inf
        # Both ends of a strip must clear its highest sampled roof. The nearer
        # end constrains a climb; the farther end constrains a descent.
        if i == 0 and fixed[2] < height - 1.e-6:
            return math.inf
        for end in (i, i + 1):
            if end:
                required = max(required, fixed[2] + (height - fixed[2]) * count / end)
    return required


def surveyed_sites(anchor, entry, rejoin, inner, outer, side_m, floor):
    """Static PSU sites in the operator's annulus with two surveyed transfers."""
    scale = 111320. * math.cos(math.radians(anchor[0]))
    sites = []
    for ring, radius in enumerate(dict.fromkeys((inner, outer)), 1):
        for bearing in range(0, 360, 30):
            angle = math.radians(bearing)
            point = (anchor[0] + radius * math.cos(angle) / 111320.,
                     anchor[1] + radius * math.sin(angle) / scale, anchor[2])
            local = floor(point[0], point[1], side_m, open_ground_margin_m=30.)
            if not math.isfinite(local):
                continue
            height = max(local, required_bay_height(entry, point, floor, side_m),
                         required_bay_height(rejoin, point, floor, side_m))
            if height > max(anchor[2], min(entry[2], rejoin[2])) + 120.:
                continue
            inbound = math.hypot(*relative(entry, point)[:2])
            outbound = math.hypot(*relative(rejoin, point)[:2])
            detour = inbound + outbound
            if detour:
                # Retain the descent profile through the detour. A low pad
                # must not pull a follower beneath a still-high rejoin point.
                height = max(height, entry[2] + (rejoin[2] - entry[2]) * inbound / detour)
            sites.append((ring, bearing, (*point[:2], math.ceil(height)), detour))
    return sites


@lru_cache(maxsize=512)
def _ordered_sites(sites, anchor_height, rank):
    """Rank fixed survey geometry only. A reservation still tests live occupants."""
    choices = []
    for ring, bearing, point, detour in sites:
        altitude = max(point[2], anchor_height + min(rank, 6) * 10.)
        score = detour + 6. * max(0., altitude - anchor_height)
        choices.append((ring != min(rank, 2), score, bearing,
                        f'Q{rank}-R{ring}-{bearing:03}', (*point[:2], altitude)))
    return tuple((name, point) for _, _, _, name, point in sorted(choices))


class HoldingQueue:
    required_bay_height = staticmethod(required_bay_height)

    def __init__(self):
        self.reservations = {}
        self.sites = {}

    def surveyed_candidates(self, port, fato, anchor, entry, rejoin, rank, inner, outer, side_m, floor):
        key = (port, fato, tuple(anchor), tuple(entry), tuple(rejoin), inner, outer, side_m)
        if key not in self.sites:
            self.sites[key] = tuple(surveyed_sites(anchor, entry, rejoin, inner, outer, side_m, floor))
        # Nearer flights use the inner ring first. Followers prefer the outer
        # ring. Within the ring minimise extra travel and climb for this arrival.
        yield from _ordered_sites(self.sites[key], anchor[2], rank)

    def reserve(self, owner, port, candidates, rejoin, now, horizontal, vertical, allowed):
        if owner in self.reservations:
            return self.reservations[owner]
        for name,target in candidates:
            if any(_bay_conflict(tuple(target), tuple(rejoin), tuple(r['target']), tuple(r['rejoin']),
                                 horizontal, vertical) for r in self.reservations.values()):
                continue
            if not allowed(target):
                continue
            r = dict(owner=owner,port=port,slot=name,target=tuple(target),rejoin=tuple(rejoin),
                     state='assigned',assigned_s=now,move_start=None)
            self.reservations[owner] = r
            return r
        return None

    def conflicts(self, target, rejoin, horizontal, vertical, owners):
        """Whether a bay held by one of `owners` conflicts with `target` rejoining at `rejoin`.

        `reserve` takes the first candidate no reservation conflicts with. Split
        the reservations into two groups and a candidate is free when neither
        group conflicts, so a caller may keep the answers for the group that
        does not change."""
        target, rejoin, reservations = tuple(target), tuple(rejoin), self.reservations
        return any(_bay_conflict(target, rejoin, tuple(r['target']), tuple(r['rejoin']), horizontal, vertical)
                   for r in (reservations[key] for key in owners if key in reservations))

    def unblocked(self, candidates, rejoin, horizontal, vertical, owners):
        """The candidates no bay of `owners` conflicts with, in their order."""
        owners = [key for key in owners if key in self.reservations]
        for name, target in candidates:
            if not self.conflicts(target, rejoin, horizontal, vertical, owners):
                yield name, target

    def reserve_free(self, owner, port, name, target, rejoin, now):
        """`reserve` for a candidate already found free: the same reservation."""
        if owner in self.reservations:
            return self.reservations[owner]
        r = dict(owner=owner,port=port,slot=name,target=tuple(target),rejoin=tuple(rejoin),
                 state='assigned',assigned_s=now,move_start=None)
        self.reservations[owner] = r
        return r

    def retarget(self, owner, port, candidates, rejoin, now, horizontal, vertical, allowed):
        """Move an existing reservation to its new live queue-rank position."""
        current=self.reservations.get(owner)
        if current is None:
            return self.reserve(owner,port,candidates,rejoin,now,horizontal,vertical,allowed)
        for name,target in candidates:
            if any(key != owner and _bay_conflict(tuple(target), tuple(rejoin), tuple(r['target']), tuple(r['rejoin']),
                                                   horizontal, vertical)
                   for key, r in self.reservations.items()):
                continue
            if not allowed(target):
                continue
            target=tuple(target);rejoin=tuple(rejoin)
            if current['slot']==name and current['target']==target and current['rejoin']==rejoin:
                return current
            previous=current['target']
            current.update(port=port,slot=name,target=target,rejoin=rejoin,state='moving',
                           move_start=None,previous_target=previous,retargeted_s=now)
            current.pop('settled_target',None);current.pop('return_hold',None);current.pop('via',None)
            return current
        return current

    def release(self, owner):
        return self.reservations.pop(owner,None)

    def transfer_clear(self, owner, position, target, observations, horizontal, vertical, lookahead):
        """Screen the whole transfer against observed traffic and moving claims.

        A stopped pre-existing infringement may only diverge. Assigned but
        stationary bays reserve their endpoint, not an imaginary moving path.
        Settled followers may yield their unflown merge leg to a nearer return,
        but still protect the observed body, commanded stop and residual speed.
        A yielding follower may also vacate a stopped leader's future corridor
        laterally, but cannot cross it or take its merge. Equal full claims
        otherwise let paused returns lock a shared entry.
        """
        delta = relative(position,target)
        # How far the own transfer reaches from its origin, laterally. Any point
        # of it lies within this of the origin, so an other segment whose every
        # point is farther away than this plus the separation cannot come
        # within the separation of it (triangle inequality), and the exact
        # segment tests below could only answer 'clear' for it. Those tests are
        # most of the cost of screening a transfer against a whole fleet, and
        # nearly all of the fleet is at other vertiports.
        own_reach=math.hypot(delta[0],delta[1])+BROAD_PHASE_MARGIN_M
        own=self.reservations.get(owner)
        own_observation=next((o for o in observations if o['owner']==owner),None)
        for other in observations:
            if other['owner']==owner:
                continue
            p = relative(position,other['position'])
            velocity = other.get('velocity',(0.,0.,0.))
            claim = self.reservations.get(other['owner'])
            moving = claim and claim['state'] in ('moving','returning')
            paused = moving and claim.get('return_hold') is not None
            escaping_pause = paused and vacates_paused_corridor(
                own,own_observation,claim,other,position,target,horizontal)
            observed_end = tuple(p[i]+velocity[i]*lookahead for i in range(3))
            if paused:
                # Both envelopes are needed while braking/settling: the fixed
                # stop alone misses overshoot, velocity alone misses return to it.
                ends = (relative(position,claim['return_hold']), observed_end)
                if not (paused_return_yields(own,own_observation,claim,other,horizontal,vertical) or
                        escaping_pause):
                    ends += (relative(position,claim['rejoin']),)
            elif moving:
                # A new target does not instantly cancel the observed velocity.
                # Protect braking/turning motion as well as commanded movement.
                ends = (relative(position,claim.get('movement_target',claim['rejoin'] if claim['state']=='returning' else claim['target'])),
                        observed_end)
            else:
                ends = (observed_end,)
            for end in ends:
                if min(p[2],end[2])-max(0.,delta[2]) >= vertical or min(0.,delta[2])-max(p[2],end[2]) >= vertical:
                    continue
                # Broad phase (exact): the other segment stays farther from the
                # origin than the own transfer reaches plus the separation, so
                # neither `distance < horizontal` nor `closest < horizontal`
                # below can hold for it.
                if math.hypot(p[0],p[1])-math.hypot(end[0]-p[0],end[1]-p[1]) >= own_reach+horizontal:
                    continue
                portion=clip_height((0.,0.,0.),delta,min(p[2],end[2])-vertical,max(p[2],end[2])+vertical)
                if portion is None:continue
                closest = segment_distance(portion[0][:2],portion[1][:2],p[:2],end[:2])
                distance = math.hypot(*p[:2])
                if distance < horizontal and abs(p[2]) < vertical:
                    # Do not cross another aircraft's altitude while escaping an
                    # overlap. A level lateral escape can increase horizontal gap.
                    # 'returning' owns a future merge but may be physically
                    # stopped. The same checked, bounded lateral exit used
                    # above must also be allowed to increase an existing close
                    # gap. Never exempt a moving/braking body or a crossing.
                    if (math.hypot(*velocity[:2])>1 or abs(velocity[2])>.3 or (moving and not escaping_pause) or
                        closest<distance-.05 or math.dist(delta[:2],p[:2])<horizontal+10 or
                        abs(delta[2])>1):
                        return False
                elif closest < horizontal:
                    return False
        for key,r in self.reservations.items():
            if key==owner:
                continue
            p=relative(position,r['target'])
            # Broad phase (exact), as above with a point for the other segment.
            if math.hypot(p[0],p[1]) >= own_reach+horizontal:
                continue
            portion=clip_height((0.,0.,0.),delta,p[2]-vertical,p[2]+vertical)
            if portion:
                closest=segment_distance(portion[0][:2],portion[1][:2],p[:2],p[:2])
                initial=math.hypot(*p[:2])
                if closest<horizontal and not (initial<horizontal and closest>=initial-.05 and
                        math.dist(delta[:2],p[:2])>=horizontal+10):
                    return False
        return True
