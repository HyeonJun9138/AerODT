"""Host migration must scale resources without overcommitting smaller hosts."""
from types import SimpleNamespace

import pytest

from user_application.apps.web_dashboard.resource_budget import MIB, resource_budgets
from solutions.aam.integrated_operations.mission.scenario_pilots import ScenarioPilots


def test_server_81_has_cpu_headroom_and_three_gib_of_lazy_caches():
    budgets = resource_budgets({}, capacity=(32, 128 * 1024 * MIB, 96 * 1024 * MIB))
    assert budgets['scenario_physics_workers'] == 24
    assert budgets['tile_cache_bytes'] == 2048 * MIB
    assert budgets['imagery_cache_bytes'] == budgets['model_cache_bytes'] == 512 * MIB
    assert budgets['imagery_cache_entries'] == 32768
    pilots = ScenarioPilots(SimpleNamespace(tunable=False), workers=budgets['scenario_physics_workers'])
    assert pilots.workers == 24 and pilots._pool is None
    pilots.close()


@pytest.mark.parametrize('logical,total_mib,available_mib', [(1, 1024, 64), (4, 8192, 2048), (8, 16384, 64)])
def test_small_or_busy_hosts_stay_within_memory_and_cpu_capacity(logical, total_mib, available_mib):
    b = resource_budgets({}, capacity=(logical, total_mib * MIB, available_mib * MIB))
    assert 1 <= b['scenario_physics_workers'] <= logical
    total = sum(b[key] for key in ('tile_cache_bytes', 'imagery_cache_bytes', 'model_cache_bytes'))
    assert total <= min(total_mib * MIB // 32, available_mib * MIB // 8)
    assert b['model_file_bytes'] <= b['model_cache_bytes']


def test_explicit_budgets_respect_affinity_and_memory_and_can_disable_cache():
    b = resource_budgets({'scenario_physics_workers': 32, 'server_cache_mib': 8192},
                         capacity=(4, 8192 * MIB, 4096 * MIB))
    assert b['scenario_physics_workers'] == 4 and b['server_cache_mib'] == 256
    assert resource_budgets({'server_cache_mib': 0}, capacity=(32, 128 * 1024 * MIB, 96 * 1024 * MIB))['server_cache_mib'] == 0


@pytest.mark.parametrize('key,value', [('scenario_physics_workers', 0), ('scenario_physics_workers', True),
    ('scenario_physics_workers', 65), ('server_cache_mib', -1), ('server_cache_mib', 'large'),
    ('server_cache_mib', 8193), ('scenario_physics_workers', 2.5)])
def test_bad_configuration_fails_before_starting(key, value):
    with pytest.raises(ValueError, match=key):
        resource_budgets({key: value}, capacity=(32, 128 * 1024 * MIB, 96 * 1024 * MIB))


def test_composer_applies_budgets_to_models_and_native_pilot_factory(tmp_path):
    from user_application.apps.web_dashboard.application import create_app
    from communication.web.visual_static import BufferedModelFiles
    app = create_app({'workspace_directory': str(tmp_path), 'scenario_physics_workers': 12,
                      'server_cache_mib': 192}, sources=[])
    files = next(route.app for route in app.routes if isinstance(getattr(route, 'app', None), BufferedModelFiles))
    assert app.state.resource_budgets['scenario_physics_workers'] == 12
    assert files.cache_bytes == app.state.resource_budgets['model_cache_bytes']
    assert files.file_bytes == app.state.resource_budgets['model_file_bytes']


@pytest.mark.parametrize("cache_mib", [0, 64, 192, 3072])
def test_compressed_modules_fit_the_existing_cache_ceiling(cache_mib):
    budgets = resource_budgets({"server_cache_mib":cache_mib}, capacity=(32,128*1024*MIB,96*1024*MIB),
                               module_mounts=3)
    assert sum(budgets[k + "_cache_bytes"] for k in ("module", "model", "tile", "imagery")) == cache_mib*MIB
    assert 0 <= budgets["module_cache_bytes"] <= 24*MIB
    assert budgets["model_file_bytes"] <= budgets["model_cache_bytes"]
