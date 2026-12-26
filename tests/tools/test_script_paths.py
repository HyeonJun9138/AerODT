"""Scripts that nobody starts for months: do their imports and their idea of the repository's root still lead somewhere?

On 21 December 2026 the folders moved, and seven training tools of the drone view kept paths that were one folder too short.
"""
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RELATIVE_IMPORT = re.compile(r"""(?:from\s*|import\s*\(\s*|import\s+)(['"])(\.{1,2}/[^'"?]+)(?:\?[^'"]*)?\1""")
PYTHON_ROOT = re.compile(r'^(?:REPOSITORY_)?ROOT\s*=\s*(?:pathlib\.)?Path\(__file__\)(?:\.resolve\(\)|\.absolute\(\))?\.parents\[(\d+)\]', re.M)
SCRIPT_ROOT = re.compile(r"""\broot\s*=\s*path\.resolve\([^;\n]*?['"]((?:\.\./?)+)['"]\)""")
INSTALLED = 'data/workspace/environment/'  # packages a computer may not have
SERVED_ELSEWHERE = {'platform/web/hosting/install.js'}  # its neighbours come from another folder, the server puts them together
OWN_ROOT = 'tools/export_front_tiltrotor_module/'  # becomes the root of the package it makes


def _sources(*patterns):
    names = subprocess.run(['git', 'ls-files', *patterns], cwd=ROOT, capture_output=True, text=True, encoding='utf-8', check=True).stdout.split('\n')
    for name in names:
        path = ROOT / name
        if name and path.is_file() and 'third_party/' not in name and '/vendor/' not in name and not name.startswith('tests/'):
            yield name, path, path.read_text(encoding='utf-8', errors='replace')


def test_relative_imports_of_scripts_lead_to_a_file():
    lost = []
    for name, path, text in _sources('*.js', '*.mjs'):
        if name in SERVED_ELSEWHERE:
            continue
        for match in RELATIVE_IMPORT.finditer(text):
            target = (path.parent / match[2]).resolve()
            if not target.is_file() and INSTALLED not in target.as_posix():
                lost.append(f'{name}: {match[2]}')
    assert lost == []


def test_what_calls_itself_the_root_is_the_root():
    wrong = []
    for name, path, text in _sources('*.py', '*.mjs', '*.js'):
        if name.startswith(OWN_ROOT):
            continue
        ups = [path.resolve().parents[int(match[1])] for match in PYTHON_ROOT.finditer(text)] if name.endswith('.py') else [
            (path.parent / match[1]).resolve() for match in SCRIPT_ROOT.finditer(text)]
        wrong += [f'{name}: {up}' for up in ups if up != ROOT]
    assert wrong == []
