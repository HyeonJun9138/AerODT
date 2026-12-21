"""Use the operator's storage only on the managed desktop port."""
from contextlib import contextmanager

from data.simulation.operations_records import OperationsRecords
from data.simulation.storage_layout import active_storage, plain
from user_application.apps.simulation_host.maintenance import _claim


def refresh_operation_indexes(workspace):
    """Use only the active desktop's own directories, leave the originals alone."""
    sessions = workspace / "sessions"
    roots = [workspace]
    if plain(sessions):
        roots.extend(p for p in sessions.iterdir() if plain(p) and p.is_dir())
    for root in roots:
        for group, section in (("simulation", "scenarios"), ("physical_uam", "operations")):
            path = root / group / section
            if plain(path.parent) and plain(path):
                OperationsRecords(path).refresh_indexes()


def check_desktop_port(parser, root, port, *, custom):
    """Reject an incompatible launch before a restart can interrupt the real portal."""
    if custom and port == 8766 and active_storage(root):
        parser.error("운영 저장소가 연결된 포트입니다. 시험용 실행에는 다른 포트를 지정해 주세요.")


@contextmanager
def desktop_storage(root, port):
    """Exclude another desktop start before opening any databases."""
    if port != 8766:
        yield
        return
    with _claim(root, port, "operator") as acquired:
        if not acquired:
            raise RuntimeError("운영 저장소를 사용 중인 서버가 있습니다.")
        site = active_storage(root)
        if site is None:
            yield
            return
        refresh_operation_indexes(site.workspace)
        from user_application.apps.web_dashboard import credentials
        previous = credentials.LOCAL_CREDENTIAL_DIRECTORY
        try:
            credentials.LOCAL_CREDENTIAL_DIRECTORY = site.workspace / "settings/providers"
            yield
        finally:
            credentials.LOCAL_CREDENTIAL_DIRECTORY = previous


def desktop_paths(root, port, config):
    site = active_storage(root)
    if not site:
        return
    workspace = site.workspace if port == 8766 else site.host / "previews" / str(port)
    config.update(workspace_directory=str(workspace), cache_directory=str(workspace / "live_ingestion"),
                  tile_cache_directory=str(site.cache if port == 8766 else workspace / "cache"),
                  space_asset_directory=str(site.workspace / "space_assets/web"),
                  orthophoto_package=str(site.workspace / "imagery/ngii_ortho/package/ngii_ortho.mbtiles"),
                  desktop_workspace=True)
    # The separate camera trainers and their source datasets still publish here.
    if (site.original / "models/drone_urban").is_dir():
        config["urban_training_directory"] = str(site.original)
