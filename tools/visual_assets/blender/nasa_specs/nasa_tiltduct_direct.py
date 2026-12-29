"""NASA tilting-duct reference aircraft, direct drive."""
from . import tiltduct


def model(N):
    tiltduct.model(N, tiltduct.DIRECT)
