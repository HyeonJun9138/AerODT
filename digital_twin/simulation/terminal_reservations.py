"""Observed terminal movements reserve intersecting route volumes.

This is deliberately conservative, independent of ETA. Following arrivals on
the same FATO remain under PSU headway/final occupancy checks. Other intersecting
movements wait until the owner is observed outside its terminal movement.
"""
from itertools import islice

from digital_twin.model_library.terminal_paths import conflict


class TerminalReservations:
    # How many answers and pair geometries are kept before starting over.
    blockers_limit = 4096
    geometry_limit = 8192

    def __init__(self, horizontal_m, vertical_m, enabled=True, *, assume_mixed_separated=False, assume_distinct_fatos_separated=False):
        self.horizontal_m, self.vertical_m = horizontal_m, vertical_m
        self.enabled = bool(enabled)
        self.assume_mixed_separated = bool(assume_mixed_separated)
        self.assume_distinct_fatos_separated = bool(assume_distinct_fatos_separated)
        self.claims, self._geometry = {}, {}
        # Answers of `blockers`, kept only while the claims they were read
        # from stand: `acquire` and `release` are the only writers of
        # `claims`, and both empty this.
        self._blockers = {}
        # How many times `_geometry` was emptied; a kept reading of it is good
        # only while this has not moved.
        self._geometry_clears = 0
        # During a departure dispatch pass (`begin_pass` .. `end_pass`) the
        # claims held when it began, and those a commit confirms, stand still
        # while the pass acquires and releases the claims of departures it is
        # preparing. Their share of a `blockers` answer is kept per question.
        self._pass = None

    def begin_pass(self, check=False):
        self._pass = {'tentative': {}, 'kept': {}, 'start': frozenset(self.claims), 'confirmed': set(),
                      'check': bool(check)}

    def end_pass(self, check=False):
        state, self._pass = self._pass, None
        if check and state is not None:
            settled = set(self.claims) - set(state['tentative'])
            if state['tentative'] or settled != set(state['start']) | state['confirmed']:
                raise AssertionError('terminal claims of the dispatch pass changed outside acquire/confirm/release')

    def confirm(self, flight_id, kind):
        """A committed departure's claim now stands like the ones held before the pass."""
        state = self._pass
        if state is not None:
            if state['tentative'].pop((flight_id, kind), None) is not None:
                state['confirmed'].add((flight_id, kind))
            state['kept'].clear()

    def blockers(self, flight, route, kind):
        # Switched off, the movements are still claimed and released - the
        # geometry stays available to whatever else reads it - but nothing is
        # held for crossing a volume somebody else has spoken for. Pads,
        # headway and stand egress go on deciding; only this one reason stops.
        if not self.enabled:
            return []
        place = flight['origin'] if kind == 'departure' else flight['destination']
        fato = flight[kind + '_fato']
        key = (flight['flight_id'], place, fato, route.key, kind,
               self.assume_mixed_separated, self.assume_distinct_fatos_separated)
        remembered = self._blockers.get(key)
        if remembered is not None:
            return [dict(item) for item in remembered]
        if self._pass is None:
            result = self._blockers_now(flight, route, kind, place, fato)
        else:
            result = self._blockers_in_pass(self._pass, key, flight, route, kind, place, fato)
        if len(self._blockers) >= self.blockers_limit:
            self._blockers.clear()
        self._blockers[key] = result
        return [dict(item) for item in result]

    def _blockers_now(self, flight, route, kind, place, fato):
        return sorted(self._conflicts(self.claims.items(), flight, route, kind, place, fato),
                      key=lambda r: (r['flight_id'], r['operation']))

    def _blockers_in_pass(self, state, key, flight, route, kind, place, fato):
        """`_blockers_now` as the sorted union of two claim groups.

        Every claim maps to at most one blocker on its own, and the sort key
        (owner, operation) is unique per claim, so the answer over all claims
        is the sorted union of the answers over any split of them. The share
        of the claims that stand still is kept while `_geometry` keeps the
        overlaps it read, and is used while the claims the pass acquired are
        the newest ones: reading the standing claims first would then only hit
        `_geometry` again, so skipping them leaves it exactly as it would be.
        Otherwise every claim is read again, in order, as `_blockers_now` does."""
        tentative = state['tentative']
        live_names = [name for name in tentative if name in self.claims]
        kept = state['kept'].get(key)
        if (kept is not None and kept[0] == self._geometry_clears
                and list(islice(reversed(self.claims), len(live_names))) == live_names[::-1]):
            live = self._conflicts([(name, self.claims[name]) for name in live_names],
                                   flight, route, kind, place, fato)
        else:
            # One blocker per claim at most, named by the claim's own key.
            clears = self._geometry_clears
            found = self._conflicts(self.claims.items(), flight, route, kind, place, fato)
            live = [item for item in found if (item['flight_id'], item['operation']) in tentative]
            kept = state['kept'][key] = (clears, [item for item in found
                                                  if (item['flight_id'], item['operation']) not in tentative])
        result = sorted(kept[1] + live, key=lambda r: (r['flight_id'], r['operation']))
        if state['check'] and result != self._blockers_now(flight, route, kind, place, fato):
            raise AssertionError(f'dispatch memo terminal blockers differ for {key!r}')
        return result

    def _conflicts(self, claims, flight, route, kind, place, fato):
        result = []
        # With arrivals and departures assumed separated, `overlap` answers None
        # for that pair before reading anything, so the call is skipped.
        separated = ({'arrival': 'departure', 'departure': 'arrival'}.get(kind)
                     if self.assume_mixed_separated and 'overlap' not in self.__dict__
                     and type(self).overlap is TerminalReservations.overlap else None)
        for (owner, other_kind), other in claims:
            if owner == flight['flight_id']:
                continue
            if kind == other_kind == 'arrival' and (place, fato) == (other['vertiport'], other['fato']):
                continue
            # Same-port distinct pads may share a nominal WP in the research
            # layout. Dynamic traffic and real pad occupancy still arbitrate.
            if self.assume_distinct_fatos_separated and place == other['vertiport'] and fato != other['fato']:
                continue
            if other_kind == separated:
                continue
            overlap = self.overlap(route, kind, other['route'], other_kind)
            if overlap:
                result.append(dict(overlap, flight_id=owner, operation=other_kind,
                                   vertiport=other['vertiport'], fato=other['fato']))
        return result

    def overlap(self, route, kind, other, other_kind):
        # Research assumption only: flight-side right-hand separation is
        # assumed, not computed here. Keep pad/ground and same-direction checks.
        if self.assume_mixed_separated and {kind, other_kind} == {'arrival', 'departure'}:
            return None
        key = (route.key, kind, other.key, other_kind)
        if key not in self._geometry:
            if len(self._geometry) >= self.geometry_limit:
                self._geometry.clear()
                self._geometry_clears += 1
            self._geometry[key] = conflict(route, kind, other, other_kind,
                                           self.horizontal_m, self.vertical_m)
        return self._geometry[key]

    def acquire(self, flight, route, kind):
        blockers = self.blockers(flight, route, kind)
        if blockers:
            return blockers
        state = self._pass
        if state is not None:
            if (flight['flight_id'], kind) in self.claims:
                state['kept'].clear()  # A standing claim takes a new route.
            else:
                state['tentative'][(flight['flight_id'], kind)] = True
        self.claims[(flight['flight_id'], kind)] = {
            'route': route, 'vertiport': flight['origin' if kind == 'departure' else 'destination'],
            'fato': flight[kind + '_fato']}
        self._blockers.clear()
        return []

    def release(self, flight_id, kind):
        released = self.claims.pop((flight_id, kind), None) is not None
        if released:
            self._blockers.clear()
            state = self._pass
            if state is not None and state['tentative'].pop((flight_id, kind), None) is None:
                state['kept'].clear()  # A standing claim went away.
        return released
