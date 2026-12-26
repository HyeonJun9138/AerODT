"""Central, deterministic ground permissions; never an aircraft motion owner.

Each call reads a complete same-tick local-metre observation batch. Claims
protect a swept route prefix, not a guessed future position. Their lower bound
advances only from the caller's actual route progress. Missing claim owners stay
protected until observed again or explicitly released by lifecycle handling.

Written in C++: src/ground_control.cpp.
"""
from foundation.native import load
from foundation.native_seat import passes_on

_native = load('ground_control')


@passes_on
class VertiportGroundControl:
    """Issue safe prefixes; the existing ground executor integrates movement.

    Callers retain aircraft state and enforce braking, route version and clock
    coherence. A finite stop point is not permission to teleport to that point.
    A blocked physical layout remains blocked, without timeout-based escape.
    """

    def __init__(self):
        self.native_seat = _native.VertiportGroundControl()

    @property
    def _claims(self):
        """Who holds which stretch, by aircraft. A claim is replaced, never changed."""
        return self.native_seat.claims()

    def reset(self):
        """Discard execution-specific permissions, never change observations."""
        self.native_seat.reset()

    def configure_vertiport(self, vertiport_id, layout, *, radius_m=7.0, alternatives=2):
        """Install one facility's taxi graph under its own ground controller.

        Layout geometry is static model input.  The vertiport, rather than the
        simulation engine, derives its shortest and next-shortest alternatives
        and later attaches live occupancy facts when it proposes a route.
        """
        self.native_seat.configure_vertiport(vertiport_id, layout, radius_m, alternatives)

    def review_stamp(self, vertiport_id):
        """Everything a proposal at this vertiport reads besides the observations
        it is handed: how many times its graph was configured and the taxi claims
        held there. Two proposals made under equal stamps from equal observations
        are the same proposal, so a caller that holds the last one may keep it
        until the stamp changes."""
        return self.native_seat.review_stamp(vertiport_id)

    def propose_routes(self, vertiport_id, start_id, goal_id, *, aircraft_id=None,
                       observations=(), radius_m=7.0, limit=2):
        """Offer shortest and alternative taxi routes with current blockers.

        This is a proposal for PSU comparison, not movement permission.  The
        later ``authorize`` call remains the only route-bound taxi authority.
        """
        return self.native_seat.propose_routes(
            vertiport_id, start_id, goal_id, aircraft_id, observations, radius_m, limit)

    def configure_routes(self, vertiport_id, paths_m, *, radius_m=7.0):
        """Register immutable possible taxi paths before issuing port claims.

        These paths identify potential conflict zones, not occupied corridors.
        Opposite directions of an identical path share one static geometry.
        Radius is the maximum admitted aircraft envelope for this port. Larger
        requests are rejected, while larger observations remain real obstacles.
        Reset clears this layout together with execution-specific claims.
        """
        self.native_seat.configure_routes(vertiport_id, paths_m, radius_m)

    def release(self, aircraft_id, route_id=None):
        """Release a lifecycle-ended route claim, not physical occupancy.

        Observations supplied to subsequent calls remain obstacles regardless
        of this operation. A mismatching route cannot release a newer claim.
        """
        self.native_seat.release(aircraft_id, route_id)

    def authorize(self, requests, observations, now_s):
        """Return route-bound authorities from one immutable input batch.

        Inputs use the same local NE origin within each vertiport. Request
        progress itself locates a moving aircraft when its separate observation
        is omitted. Other missing aircraft are not assumed to have departed.
        """
        return self.native_seat.authorize(requests, observations, now_s)
