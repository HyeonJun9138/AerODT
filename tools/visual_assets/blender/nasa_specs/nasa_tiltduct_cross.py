"""NASA tilting-duct reference aircraft, cross-shafted."""
from . import tiltduct


def model(N):
    tiltduct.model(N, tiltduct.CROSS)
