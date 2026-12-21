"""AeroDT GUI entry point: python main.py (Ctrl+C to stop)."""
import os
from pathlib import Path
import subprocess
import sys


def main():
    root = Path(__file__).resolve().parent
    # Keep platform as a Python source root without shadowing the stdlib module.
    env = os.environ.copy()
    env["PYTHONPATH"] = os.pathsep.join(filter(None, (str(root / "platform"), env.get("PYTHONPATH"))))
    if sys.argv[1:2] == ["-m"]:
        # Scheduled training and CLI tools use the caller's own interpreter.
        return subprocess.call([sys.executable, *sys.argv[1:]], cwd=root, env=env)
    python = root / 'data/workspace/environment/web_venv/Scripts/python.exe'
    if not python.is_file():
        python = root / 'data/workspace/environment/web_venv/bin/python'
    if not python.is_file():
        print('GUI Python environment is missing. See platform/server/web_dashboard/README.md.')
        return 1
    try:
        arguments = sys.argv[1:]
        if '--restart' not in arguments and '--reuse' not in arguments:
            arguments = ['--restart', *arguments]
        return subprocess.call([str(python), '-m', 'server.web_dashboard.launcher',
                                '--local-login', *arguments], cwd=root, env=env)
    except KeyboardInterrupt:
        return 130


if __name__ == '__main__':
    raise SystemExit(main())
