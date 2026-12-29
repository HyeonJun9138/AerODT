"""See quadrotor.py."""
from nasa_specs import quadrotor


def model(N):
    quadrotor.model(N, quadrotor.COLLECTIVE)
