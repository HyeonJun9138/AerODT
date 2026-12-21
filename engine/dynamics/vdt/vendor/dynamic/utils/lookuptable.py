"""
Lookup Table Utility
====================
Provides 1D and 2D interpolation engines for component performance tables.

Author: LV Thang Nguyen
Date: 2026-03-04
"""

import csv
from typing import List, Optional
import numpy as np


class LookupTable:
    """Combined lookup table class that handles both 1D and 2D interpolation.

    Supports two table formats, automatically detected from the CSV structure:
        - **1D table**: Two-column CSV (x, value) — uses ``np.interp``.
        - **2D table**: Matrix-format CSV (first row = y-axis, first col = x-axis)
          — uses manual bilinear interpolation.
    """

    def __init__(self) -> None:
        """Initialize an empty LookupTable."""
        self.table_type: Optional[str] = None  # 'table1D' or 'table2D'
        self.x_list: List[float] = []
        self.y_list: List[float] = []   # Only used for 2D table
        self.values: list = []           # 1D: list[float], 2D: list[list[float]]

    @property
    def x_axis(self) -> List[float]:
        """Return the x-axis values."""
        return self.x_list

    @property
    def y_axis(self) -> List[float]:
        """Return the y-axis values."""
        return self.y_list

    def set_data(self, x_data, y_data) -> None:
        """Set 1D lookup data directly (compatible with old TableLookup)."""
        self.table_type = 'table1D'
        self.x_list = list(x_data)
        self.values = list(y_data)

    def load_csv(self, filename: str) -> None:
        """Load table data from a CSV file.

        Auto-detects the table type based on the number of columns in the header:
            - 2 columns → 1D table
            - N > 2 columns → 2D table (first row = y-axis values)

        Args:
            filename: Path to the CSV file.
        """
        with open(filename, 'r', encoding='utf-8-sig') as csvfile:
            reader = csv.reader(csvfile)
            first_row = next(reader)

            self.x_list = []
            self.y_list = []
            self.values = []

            if len(first_row) == 2:
                # --- 1D Table ---
                self.table_type = 'table1D'
                for row in reader:
                    if len(row) != 2:
                        continue
                    self.x_list.append(float(row[0]))
                    self.values.append(float(row[1]))

            else:
                # --- 2D Table ---
                # First row: y-axis values (pitch angles, etc.), skip the label cell
                self.table_type = 'table2D'
                self.y_list = [float(v) for v in first_row[1:]]

                for row in reader:
                    if len(row) != len(first_row):
                        continue
                    self.x_list.append(float(row[0]))
                    self.values.append([float(v) for v in row[1:]])

    def get_value(self, x: float, y: Optional[float] = None) -> float:
        """Get an interpolated value from the table.

        Args:
            x: The primary axis value (e.g., advance ratio J).
            y: The secondary axis value for 2D tables (e.g., pitch angle).
               Defaults to 0 if not provided.

        Returns:
            Scalar interpolated value.
        """
        if self.table_type == 'table1D':
            return float(np.interp(x, self.x_list, self.values))

        if self.table_type == 'table2D':
            # --- 2D bilinear interpolation ---
            if y is None:
                y = 0.0

            # Clamp x and y to axis bounds to prevent unphysical extrapolation
            x = max(self.x_list[0], min(x, self.x_list[-1]))
            y = max(self.y_list[0], min(y, self.y_list[-1]))

            # Find bounding indices
            x_idx = int(np.searchsorted(self.x_list, x))
            x_idx = max(1, min(x_idx, len(self.x_list) - 1))

            y_idx = int(np.searchsorted(self.y_list, y))
            y_idx = max(1, min(y_idx, len(self.y_list) - 1))

            # Surrounding grid points
            x0, x1 = self.x_list[x_idx - 1], self.x_list[x_idx]
            y0, y1 = self.y_list[y_idx - 1], self.y_list[y_idx]

            # Four corner values
            f00 = self.values[x_idx - 1][y_idx - 1]
            f01 = self.values[x_idx - 1][y_idx]
            f10 = self.values[x_idx][y_idx - 1]
            f11 = self.values[x_idx][y_idx]

            # Bilinear interpolation weights
            # Safe division: intervals are assumed non-zero
            t = (x - x0) / (x1 - x0) if (x1 - x0) != 0 else 0.0
            u = (y - y0) / (y1 - y0) if (y1 - y0) != 0 else 0.0

            return float((1 - t) * (1 - u) * f00
                         + t * (1 - u) * f10
                         + (1 - t) * u * f01
                         + t * u * f11)
        
        return 0.0  # Fallback if not loaded
