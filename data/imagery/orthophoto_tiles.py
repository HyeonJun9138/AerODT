"""Read-only access to an orthophoto tile package (MBTiles 1.3, WebP, Web Mercator XYZ).

ADR 20261119_orthophoto_imagery. The package is made by project_support/tools/import_orthophoto.py
from downloaded orthophoto sheets; this only reads it. Tiles are stored with TMS rows, as the
MBTiles format says, and asked for here with XYZ rows, as the map asks for them.
"""
from __future__ import annotations

import json
import sqlite3
import threading
from pathlib import Path

SCHEMA = 1


class OrthophotoTiles:
    def __init__(self, path):
        path = Path(path)
        if not path.is_file():
            raise FileNotFoundError(path)
        try:
            self._db = sqlite3.connect(f'{path.resolve().as_uri()}?mode=ro', uri=True, check_same_thread=False)
            rows = dict(self._db.execute('SELECT name, value FROM metadata'))
        except sqlite3.Error as error:
            raise RuntimeError('Orthophoto package unreadable') from error
        self._lock = threading.Lock()
        try:
            own = json.loads(rows['aerodt'])
            if own.get('schema_version') != SCHEMA or rows.get('format') != 'webp':
                raise ValueError('Unknown orthophoto package')
            west, south, east, north = (float(value) for value in rows['bounds'].split(','))
            minimum, maximum = int(rows['minzoom']), int(rows['maxzoom'])
            version, credit, sheets = str(own['version']), str(own['credit']), list(own['sheets'])
        except (KeyError, TypeError) as error:
            self._db.close()
            raise ValueError('Orthophoto package metadata incomplete') from error
        except ValueError:
            self._db.close()
            raise
        if not (-180 <= west < east <= 180 and -85.06 <= south < north <= 85.06 and 0 <= minimum <= maximum <= 22):
            self._db.close()
            raise ValueError('Orthophoto package metadata out of range')
        self.minimum_level, self.maximum_level = minimum, maximum
        self._metadata = {'schema_version': SCHEMA, 'enabled': True, 'format': 'webp', 'tiling': 'web_mercator_xyz',
                          'bounds': {'west': west, 'south': south, 'east': east, 'north': north},
                          'minimum_level': minimum, 'maximum_level': maximum, 'credit': credit,
                          'version': version, 'sheets': len(sheets)}

    def metadata(self):
        return {**self._metadata, 'bounds': dict(self._metadata['bounds'])}

    def tile(self, level, x, y):
        """Stored WebP bytes, or None where no sheet reaches (or at a level the package lacks)."""
        if not (0 <= level <= 30 and 0 <= x < 2 ** level and 0 <= y < 2 ** level):
            raise ValueError('Tile out of range')
        if not self.minimum_level <= level <= self.maximum_level:
            return None
        try:
            with self._lock:
                found = self._db.execute(
                    'SELECT tile_data FROM tiles WHERE zoom_level = ? AND tile_column = ? AND tile_row = ?',
                    (level, x, 2 ** level - 1 - y)).fetchone()
        except sqlite3.Error as error:
            raise RuntimeError('Orthophoto package unreadable') from error
        return bytes(found[0]) if found else None

    def close(self):
        with self._lock:
            self._db.close()
