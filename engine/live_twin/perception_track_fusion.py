"""Reserved contract. Single-source ID association is not perception/fusion."""
from engine.contracts.live import ExtensionOutcome


def process(observations):
    return ExtensionOutcome()
