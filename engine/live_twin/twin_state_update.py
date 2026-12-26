"""Create immutable update values; the caller commits them to the runtime."""
from engine.contracts.live_entities import LiveEntities


def prepare(entities):
    if isinstance(entities, LiveEntities):  # finished: it answers for itself
        if entities.repeats_a_name:
            raise ValueError("Duplicate entity IDs in twin update")
        return entities
    values = tuple(entities)
    if len({entity.entity_id for entity in values}) != len(values):
        raise ValueError("Duplicate entity IDs in twin update")
    return values
