"""Propagate source roots to child Python processes spawned by integration tests, and name a C++ library that is not of today."""
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
os.environ["PYTHONPATH"] = os.pathsep.join(filter(None, (str(ROOT), str(ROOT / "platform"), os.getenv("PYTHONPATH"))))


def pytest_configure(config):
    """The tests take the library as it was last built; only a start of the server builds it again."""
    from foundation import native
    if native.state() in ('missing', 'changed'):
        config.issue_config_time_warning(UserWarning('The C++ sources were changed after the last build, and these tests ran without '
                                                     'the changes. First: python tools/build_calculation.py --all'), stacklevel=2)
