"""Deployment budgets; no pools, allocations or runtime state are created here."""
import os
from pathlib import Path

import psutil

from communication.python import processor_classes


MIB = 1024 * 1024


def cgroup_limits(directory=Path('/sys/fs/cgroup')):
    """Docker cgroup v2. Missing/unlimited limits leave the host estimate alone."""
    def values(name):
        try:
            return [int(field) for field in (directory / name).read_text(encoding='ascii').split()]
        except (OSError, ValueError):
            return []

    quota = values('cpu.max')
    memory = values('memory.max')
    current = values('memory.current')
    return {
        'cpu_limit': quota[0] / quota[1] if len(quota) == 2 and min(quota) > 0 else None,
        'memory_limit_bytes': memory[0] if memory and memory[0] > 0 else None,
        'memory_used_bytes': current[0] if current else None,
    }


def constrained_capacity(host, directory=Path('/sys/fs/cgroup')):
    logical, total, available = host
    limits = cgroup_limits(directory)
    if limits['cpu_limit']:
        logical = min(logical, max(1, int(limits['cpu_limit'])))
    if limits['memory_limit_bytes']:
        total = min(total, limits['memory_limit_bytes'])
        remaining = limits['memory_limit_bytes'] - (limits['memory_used_bytes'] or 0)
        available = min(available, max(0, remaining))
    return logical, total, available


def host_capacity():
    logical = os.cpu_count() or 1
    try:
        logical = min(logical, len(psutil.Process().cpu_affinity()) or logical)
    except (AttributeError, psutil.Error, OSError):
        pass
    memory = psutil.virtual_memory()
    host = logical, memory.total, memory.available
    return constrained_capacity(host) if os.name == 'posix' else host


def _setting(value, name, low, high):
    if value is None or value == 'auto':
        return None
    if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
        raise ValueError(f'{name} must be auto or an integer in [{low}, {high}]')
    return value


def resource_budgets(settings, *, capacity=None, performance_units=None, module_mounts=0):
    """`performance_units`: physical performance cores of a hybrid CPU; read from
    the host unless `capacity` describes another one (then none)."""
    logical, total, available = capacity if capacity is not None else host_capacity()
    logical = max(1, int(logical))
    requested_workers = _setting(settings.get('scenario_physics_workers'), 'scenario_physics_workers', 1, 64)
    if performance_units is None:
        performance_units = len(processor_classes.performance_sets() or ()) if capacity is None else 0
    workers, fast_workers = processor_classes.scenario_worker_counts(logical, requested_workers, performance_units)
    requested_cache = _setting(settings.get('server_cache_mib'), 'server_cache_mib', 0, 8192)
    # Lazy byte-limited caches: <= 1/32 installed RAM, <= 1/8 available at startup.
    ceiling = max(0, min(total // 32, available // 8) // MIB)
    cache_mib = min(ceiling, 3072 if requested_cache is None else requested_cache)
    imagery_mib = model_mib = cache_mib // 6
    tile_mib = cache_mib - imagery_mib - model_mib
    # Reserve a bounded share for the dashboard's small, compressed imports.
    # A headless solution without web mounts keeps the full model allocation.
    per_mount = min(8 * MIB, model_mib * MIB // 32) if module_mounts else 0
    module_bytes = min(model_mib * MIB, per_mount * module_mounts)
    model_bytes = model_mib * MIB - module_bytes
    return {
        'logical_cpus': logical, 'scenario_physics_workers': workers,
        'scenario_physics_fast_workers': fast_workers,
        'server_cache_mib': cache_mib,
        'tile_cache_bytes': tile_mib * MIB,
        'imagery_cache_bytes': imagery_mib * MIB,
        'imagery_cache_entries': max(2048, min(65536, imagery_mib * 64)),
        'module_cache_bytes': module_bytes,
        'model_cache_bytes': model_bytes,
        'model_file_bytes': min(64 * MIB, model_bytes),
    }
