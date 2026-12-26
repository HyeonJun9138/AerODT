"""The compiled flight models that the guidance tests fly, by name.

  GENERAL   the tiltrotor without an aircraft package; the limits of these tests were measured with it
  FLEET     the KP-2A as it flies the scheduled day
"""
import pytest

from communication.python.native_model_artifacts import artifact_path
from communication.python.native_pilot import NativePilotLibrary

GENERAL, FLEET = 'v9', 'kp2a_tiltrotor'


def flight_model(name):
    try:
        return NativePilotLibrary(artifact_path('pilot', name))
    except ValueError:
        pytest.skip(f'build aerodt_uam_pilot_{name} to fly its guidance')
