"""The Python program that every calculation is compared with.

    python tests/native_parity/make_reference.py [--before FOLDER]

It is the program from before the calculations moved to C++: the folder that the change of folders left beside this one. It is written to
data/workspace/native_parity/reference, together with its flight models. Pictures, sounds and models, the ground and the pictures of
space are the files of the two programs under a second name (hard links): they take no room and are only read.
"""
import argparse
import os
from pathlib import Path
import shutil

from places import DATA, ROOT, WHOLE

LEFT_OUT = {'.git', '.github', 'node_modules', 'workspace', '__pycache__'}
SECOND_NAME = {'.glb', '.webp', '.png', '.jpg', '.ogg', '.pt'}
MANY = {'ground_tiles', 'ground_trees'}  # 26,000 small pictures that no calculation reads
READ_ONLY = ('terrain', 'models', 'space_assets')  # in data/workspace
BUILT = 'data/workspace/build/aerodt/windows-release/bin'  # its flight models, as they were built then


def second_name(file, name):
    try:
        os.link(file, name)
    except OSError:  # another drive
        shutil.copyfile(file, name)


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--before', type=Path, default=ROOT.with_name(ROOT.name + '_Before'))
    parser.add_argument('--target', type=Path, default=DATA / 'reference')
    given = parser.parse_args()
    if not (given.before / 'engine/simulation/scenario_engine.py').is_file():
        raise SystemExit(f'{given.before} does not hold the program from before the move')
    if given.target.exists():
        raise SystemExit(f'{given.target} is there already; take it away to make it again')
    fresh = given.target.with_name(given.target.name + '.part')
    if fresh.exists():
        shutil.rmtree(fresh)
    copied = 0
    for folder, folders, files in os.walk(given.before):
        folders[:] = [name for name in folders if name not in LEFT_OUT and not os.path.islink(os.path.join(folder, name))
                      and not os.path.isjunction(os.path.join(folder, name))]
        here = fresh / Path(folder).relative_to(given.before)
        here.mkdir(parents=True, exist_ok=True)
        for name in files:
            if os.path.splitext(name)[1].lower() not in SECOND_NAME:
                shutil.copy2(os.path.join(folder, name), here / name)  # with its date: the page shows when a model was made
                copied += 1
            elif not MANY & set(here.parts):
                second_name(os.path.join(folder, name), here / name)
    if (given.before / BUILT).is_dir():
        shutil.copytree(given.before / BUILT, fresh / BUILT, ignore=shutil.ignore_patterns('*.previous_*'))
    data = WHOLE / 'data/workspace'
    for part in READ_ONLY:
        for folder, _, files in os.walk(data / part):
            here = fresh / 'data/workspace' / Path(folder).relative_to(data)
            here.mkdir(parents=True, exist_ok=True)
            for name in files:
                second_name(os.path.join(folder, name), here / name)
    for name in ('vertiports.json', 'routes.json', 'examples/fpl_all.csv'):
        if (data / 'simulation' / name).is_file():
            (fresh / 'data/workspace/simulation' / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(data / 'simulation' / name, fresh / 'data/workspace/simulation' / name)
    os.replace(fresh, given.target)
    print(f'{given.target}: {copied} files')


if __name__ == '__main__':
    main()
