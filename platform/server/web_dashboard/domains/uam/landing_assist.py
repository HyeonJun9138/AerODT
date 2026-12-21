"""Assemble the landing assist lab and its routes (ADR 20261123_uam_landing_assist).

Making the lab reads the sensor rig and nothing else: approaches, training and verification start
only when the page asks for them.
"""
from communication.web.domains.uam.landing_assist_routes import create_landing_assist_router
from solutions.aam.flight_simulation.landing_assist.lab import LandingAssistLab


def landing_assist_router(workspace):
    lab = LandingAssistLab(workspace)
    return create_landing_assist_router(lab), lab
