"""Which buttons stood on a screen of the tour and were never pressed by it?

    python tools/web_visualization/all_screens/gaps.py runs/screen_tour/old

Reads results.json (every control that was visible at the end of a step) and pressed.json (what each scene pressed) of one program.
A name is counted once, wherever it stands; digits are put together, so that 27 rows of a list are one line.
"""
import collections
import json
from pathlib import Path
import re
import sys


def same(name):
    return re.sub(r'\d+([.,:]\d+)*', '#', name).strip().lower()


def main():
    folder = Path(sys.argv[1])
    seen = collections.defaultdict(set)
    for step, result in json.loads((folder / 'results.json').read_text(encoding='utf-8')).items():
        for line in result.get('screen', []):
            found = re.match(r'\[(?:button|tab|link|summary)\] (.*?)(?: \((?:pressed|selected|expanded|checked)\))*$', line)
            if found and '(off)' not in line:
                seen[same(found[1])[:32]].add(step)
    pressed = {same(name.replace('\n', ''))[:32] for names in json.loads((folder / 'pressed.json').read_text(encoding='utf-8')).values() for name in names}
    left = {name: steps for name, steps in seen.items() if name and name not in pressed}
    print(f'{len(seen)} buttons seen, {len(seen) - len(left)} pressed')
    for name, steps in sorted(left.items(), key=lambda item: (min(item[1]), item[0])):
        print(f'{min(steps):26} {name}' + (f'   (in {len(steps)} steps)' if len(steps) > 1 else ''))


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    main()
