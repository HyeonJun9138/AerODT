"""
Module Base Class
=================
Defines the `Module` base class from which all physical
components inherit shared state tracking and configuration parsing.

Author: LV Thang Nguyen
Date: 2026-03-04
"""

import csv
from typing import Dict, Any


class Module:
    """Base class providing Blackboard state and Database config for components."""

    def __init__(self) -> None:
        """Initialize the standard config database and blackboard dictionary."""
        self.db: Dict[str, Any] = {}
        self.vars: Dict[str, Any] = {}

    def load_db(self, filename: str) -> None:
        """Load component parameters from CSV into self.db.

        Args:
            filename: Absolute or relative path to the parameter CSV.
        """
        with open(filename, 'r', encoding='utf-8-sig') as f:
            reader = csv.reader(f)
            next(reader)  # Skip header
            for row in reader:
                if len(row) < 2:
                    continue
                key = row[0].strip()
                val = row[1].strip()
                try:
                    self.db[key] = float(val)
                except ValueError:
                    self.db[key] = val

    def reset(self) -> None:
        """Reset the blackboard state."""
        self.vars = {}
