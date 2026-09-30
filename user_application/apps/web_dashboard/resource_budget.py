"""Deployment budgets; no pools, allocations or runtime state are created here."""
import os

import psutil


MIB = 1024 * 1024


def host_capacity():
    logical = os.cpu_count() or 1
    try:
        logical = min(logical, len(psutil.Process().cpu_affinity()) or logical)
    except (AttributeError, psutil.Error, OSError):
        pass
    memory = psutil.virtual_memory()
    return logical, memory.total, memory.available


def _setting(value, name, low, high):
    if value is None or value == 'auto':
        return None
    if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
        raise ValueError(f'{name} must be auto or an integer in [{low}, {high}]')
    return value


def resource_budgets(settings, *, capacity=None):
    logical, total, available = capacity if capacity is not None else host_capacity()
    logical = max(1, int(logical))
    requested_workers = _setting(settings.get('scenario_physics_workers'), 'scenario_physics_workers', 1, 64)
    # Leave CPU capacity for the event loop, PSU, recording, and texture workers.
    automatic_workers = min(24, max(1, logical - max(2, logical // 4)))
    workers = min(logical, requested_workers or automatic_workers)
    requested_cache = _setting(settings.get('server_cache_mib'), 'server_cache_mib', 0, 8192)
    # Lazy byte-limited caches: <= 1/32 installed RAM, <= 1/8 available at startup.
    ceiling = max(0, min(total // 32, available // 8) // MIB)
    cache_mib = min(ceiling, 3072 if requested_cache is None else requested_cache)
    imagery_mib = model_mib = cache_mib // 6
    tile_mib = cache_mib - imagery_mib - model_mib
    return {
        'logical_cpus': logical, 'scenario_physics_workers': workers,
        'server_cache_mib': cache_mib,
        'tile_cache_bytes': tile_mib * MIB,
        'imagery_cache_bytes': imagery_mib * MIB,
        'imagery_cache_entries': max(2048, min(65536, imagery_mib * 64)),
        'model_cache_bytes': model_mib * MIB,
        'model_file_bytes': min(64, model_mib) * MIB,
    }
