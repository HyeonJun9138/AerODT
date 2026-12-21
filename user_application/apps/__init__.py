"""Legacy package name for Windows launchers and installed scheduled tasks."""
from pathlib import Path

__path__ = [str(Path(__file__).resolve().parents[2] / "platform" / "server")]
