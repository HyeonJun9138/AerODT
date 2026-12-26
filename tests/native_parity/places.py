"""Where the comparisons find what is not part of the program.

AERODT_REFERENCE       the program as it was in Python; without it the folder reference in the data (make_reference.py writes it)
AERODT_PARITY_DATA     the real operating day, recorded flights, kept answers of the server; without it data/workspace/native_parity
AERODT_WHOLE_PROGRAM   for a copy without flight models and ground: the folder of a program that has them
"""
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DATA = Path(os.environ.get('AERODT_PARITY_DATA') or ROOT / 'data/workspace/native_parity')
REFERENCE = Path(os.environ.get('AERODT_REFERENCE') or DATA / 'reference')
WHOLE = Path(os.environ.get('AERODT_WHOLE_PROGRAM') or ROOT)
