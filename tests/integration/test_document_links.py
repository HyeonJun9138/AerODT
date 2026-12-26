"""Every relative link in the documents leads to a file, and every link to a heading finds that heading."""

from functools import lru_cache
import os
from pathlib import Path
import re
from urllib.parse import unquote

import pytest

ROOT = Path(__file__).resolve().parents[2]
# Folders that hold no documents of this repository: outside code, packages and what a run leaves behind.
SKIPPED = {'.git', 'node_modules', 'third_party', '__pycache__', '.pytest_cache'}
# Folders of one computer that are not in the repository (.gitignore): run data, the journal, deliveries dropped by hand.
LOCAL = ('data/workspace', 'data/development_log', '임시폴더', 'Temp')
# The records of decisions and of the move speak of files as they were on their day.
RECORDS = (ROOT / 'docs/adr', ROOT / 'docs/migration')
# The closing bracket is enough: a picture inside a link has two of them.
LINK = re.compile(r'\]\((<[^>]*>|[^)\s]+)[^)]*\)|^\[[^\]]+\]:\s*(\S+)', re.MULTILINE)
FENCE = re.compile(r'^(```|~~~).*?^\1', re.MULTILINE | re.DOTALL)
CODE = re.compile(r'`[^`\n]*`')

# A bundle of tools/export_solution.py holds some of the documents only.
pytestmark = pytest.mark.skipif((ROOT / 'bundle.json').is_file(), reason='this is a part of the repository')


def documents():
    for folder, names, files in os.walk(ROOT):
        here = Path(folder)
        names[:] = [name for name in names if name not in SKIPPED and here / name not in RECORDS
                    and (here / name).relative_to(ROOT).as_posix() not in LOCAL]
        yield from (here / name for name in files if name.lower().endswith('.md'))


def headings(text):
    """The anchors a reader's page makes out of the headings."""
    anchors, seen = set(), {}
    for title in re.findall(r'^#+\s+(.*?)\s*#*$', FENCE.sub('', text), re.MULTILINE):
        title = re.sub(r'\[([^\]]*)\]\([^)]*\)', r'\1', title)
        anchor = re.sub(r'[^\w\- ]', '', title.lower()).strip().replace(' ', '-')
        count = seen.get(anchor, 0)
        seen[anchor] = count + 1
        anchors.add(f'{anchor}-{count}' if count else anchor)
    return anchors


@lru_cache(maxsize=None)
def names_in(folder):
    return frozenset(os.listdir(folder)) if folder.is_dir() else frozenset()


def is_there(target):
    """Whether the path exists with these very letters: Windows forgives README.md for readme.md, Linux does not."""
    steps = [target, *target.parents]
    return all(step.name in names_in(step.parent) for step in steps[:steps.index(ROOT)])


def fault(document, link):
    """What is wrong with a link of this document, or None."""
    if re.match(r'[a-zA-Z][a-zA-Z0-9+.-]*:', link):
        return None
    path, _, anchor = link.partition('#')
    target = document if not path else Path(os.path.normpath(document.parent / unquote(path)))
    if not target.is_relative_to(ROOT):
        return 'leads out of the repository'
    inside = target.relative_to(ROOT).as_posix()
    if f'{inside}/'.startswith(('data/workspace/logs/', 'data/development_log/')):
        return 'leads to a record that only one computer has: write the path as text'
    if not is_there(target):
        # Prepared material (pictures, terrain, models) is not part of a fresh clone.
        return None if inside.startswith('data/workspace/') else 'leads nowhere'
    if anchor and target.suffix.lower() == '.md':
        if unquote(anchor) not in headings(target.read_text(encoding='utf-8')):
            return 'names a heading that is not there'
    return None


def test_the_links_of_the_documents_lead_somewhere():
    faults, followed = [], 0
    for document in documents():
        text = CODE.sub('', FENCE.sub('', document.read_text(encoding='utf-8')))
        for match in LINK.finditer(text):
            link = (match[1] or match[2]).strip('<>')
            followed += 1
            wrong = fault(document, link)
            if wrong:
                faults.append(f'{document.relative_to(ROOT).as_posix()}: {link} {wrong}')
    assert followed > 100, 'the documents were not found'
    assert not faults, '\n'.join(faults)


def test_a_broken_link_is_told_from_material_that_is_prepared_later():
    readme = ROOT / 'README.md'
    assert fault(readme, 'https://example.org/page') is None
    assert fault(readme, 'docs/architecture/layout.md') is None
    assert fault(readme, 'data/workspace/material_of_another_computer/manifest.json') is None
    assert fault(readme, 'docs/no_such_page.md') == 'leads nowhere'
    assert fault(readme, '#no-such-heading') == 'names a heading that is not there'
    assert fault(readme, '../elsewhere.md') == 'leads out of the repository'
    assert fault(readme, 'Docs/architecture/layout.md') == 'leads nowhere', 'the letter case counts'
    assert LINK.findall('[![a picture](one.png)](two.md)') == [('one.png', ''), ('two.md', '')]
    for record in ('data/workspace/logs/runs/a_run/REPORT.md', 'data/development_log/CURRENT.md'):
        assert 'write the path as text' in fault(readme, record)
