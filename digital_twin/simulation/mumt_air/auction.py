"""Task allocation by auction among the unmanned aircraft, approved by the lead.

Rounds: every free bidder bids for the open task worth most to it (the task's value minus its
cost). A task only one bidder wants goes to it; a task several want goes to the lowest cost (a
conflict) and the others bid again in the next round on what is left. A bidder takes at most one task per auction (a task is a
package, such as an anti-radiation missile and a bomb on the same site). The auction ends
when every task is taken or nobody can bid; its rounds are the rounds that had bids. Two
rounds is what a conflict in the first round settled in the second looks like.

Cost of a bid, in seconds: flight time to where the task starts, plus w times the exposure
(seconds inside the known threats' rings on the straight way there), plus the weapon fit (0
with the preferred weapon, a penalty with an alternate one, no bid without either), plus a
risk penalty for a manned aircraft (the lead commits its wingmen first). The run supplies the
cost function; this module only runs the rounds.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable, Optional


@dataclass(frozen=True)
class Bid:
    bidder: str
    task: str
    cost: float
    flight_s: float = 0.0
    exposure_s: float = 0.0
    fit_s: float = 0.0
    risk_s: float = 0.0
    value: float = 0.0      # what the task is worth (seconds), the same for every bidder

    @property
    def score(self) -> float:
        return self.value - self.cost


@dataclass
class AuctionRound:
    number: int
    bids: list[Bid]
    awards: dict[str, Bid]          # task -> winning bid
    conflicts: dict[str, list[Bid]]  # task -> every bid on it, when more than one


@dataclass
class Auction:
    id: str
    reason: str
    t: float
    approver: str
    rounds: list[AuctionRound] = field(default_factory=list)
    awards: dict[str, Bid] = field(default_factory=dict)
    unassigned: list[str] = field(default_factory=list)

    @property
    def round_count(self) -> int:
        return len(self.rounds)


def run_auction(auction_id: str, reason: str, t: float, approver: str, bidders: list[str], tasks: list[str],
                cost: Callable[[str, str], Optional[Bid]]) -> Auction:
    """Rounds until every task is taken or nobody can bid (see the module docstring)."""
    auction = Auction(id=auction_id, reason=reason, t=float(t), approver=approver)
    open_tasks = list(tasks)
    free = list(bidders)
    number = 0
    while open_tasks and free:
        bids = []
        for bidder in free:
            best = None
            for task in open_tasks:
                bid = cost(bidder, task)
                if bid is None:
                    continue
                if best is None or bid.score > best.score:
                    best = bid
            if best is not None:
                bids.append(best)
        if not bids:
            break
        number += 1
        by_task: dict[str, list[Bid]] = {}
        for bid in bids:
            by_task.setdefault(bid.task, []).append(bid)
        awards, conflicts = {}, {}
        for task in sorted(by_task, key=open_tasks.index):
            group = sorted(by_task[task], key=lambda bid: (bid.cost, bid.bidder))
            awards[task] = group[0]
            if len(group) > 1:
                conflicts[task] = group
        auction.rounds.append(AuctionRound(number=number, bids=bids, awards=awards, conflicts=conflicts))
        for task, bid in awards.items():
            auction.awards[task] = bid
            open_tasks.remove(task)
            free.remove(bid.bidder)
    auction.unassigned = open_tasks
    return auction
