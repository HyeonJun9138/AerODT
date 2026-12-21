"""
Multicopter Control Allocator
=============================
Maps virtual thrust/torques to multi-rotor motor throttles for hover mode.

Author: LV Thang Nguyen
Date: 2026-03-12
"""

from __future__ import annotations

import csv
import math
from pathlib import Path

import numpy as np

from kafc.parameter import ParameterStore


class ControlAllocatorMC:
    """Unit Allocation Matrix (U) implementation using a pseudo-inverse mixer."""

    def __init__(self, params: ParameterStore, matrix_path: str | None = None):
        """
        Initialize the Control Allocator.
        Loads the Unit Allocation Matrix (U) from an explicit path or a path specified 
        in parameters, otherwise falls back to a standardized Quad-X configuration.
        """
        self.params = params

        # Scaling parameters (now decoupled from physical model parameters)
        self.throttle_min = float(self.params.get("MC_THROTTLE_MIN", 0.0))

        # 1. Determine matrix source (Priority: matrix_path > ParameterStore > Fallback)
        actual_path = matrix_path or self.params.get("MC_UNIT_ALLOCATION_MATRIX_PATH")
        
        if actual_path:
            self.U = self._load_unit_matrix(actual_path)
        else:
            # Fallback to hardcoded Quad-X
            self.U = self._build_default_unit_matrix()

        # 2. Compute Pseudo-Inverse for [Fz, L, M, N] -> [throttle_i] mapping
        self.U_inv = np.linalg.pinv(self.U)

        self.saturated_low = False
        self.saturated_high = False

    def _load_unit_matrix(self, path_str: str) -> np.ndarray:
        """Load the Unit Allocation Matrix (U) from a CSV file."""
        path = Path(path_str)
        if not path.exists():
            # Try to resolve relative to project root if absolute fails
            path = Path(__file__).resolve().parents[3] / path_str
            
        if not path.exists():
            print(f"Warning: Unit Allocation Matrix file not found at {path}. Falling back to default.")
            return self._build_default_unit_matrix()

        try:
            with path.open("r", newline="", encoding="utf-8") as f:
                reader = csv.reader(f)
                header = next(reader) # axis, motor1, motor2...
                
                matrix_data = []
                for row in reader:
                    # Expecting: Label, val1, val2, val3, val4...
                    # We only care about the values (columns 1 onwards)
                    matrix_data.append([float(val) for val in row[1:]])
                
                return np.array(matrix_data, dtype=float)
        except Exception as e:
            print(f"Error loading Unit Allocation Matrix from {path}: {e}. Falling back to default.")
            return self._build_default_unit_matrix()

    @staticmethod
    def _build_default_unit_matrix() -> np.ndarray:
        """
        Build geometry-based Quad-X allocation matrix using simple 1/-1 weights.
        
        Weights logic:
          - Fz: All motors positive.
          - Roll (L): Left motors positive, Right motors negative.
          - Pitch (M): Front motors positive, Rear motors negative.
          - Yaw (N): CCW motors positive torque (CW reaction), CW motors negative.
        """
        return np.array(
            [
                [1.0, 1.0, 1.0, 1.0],  # Fz
                [-1.0, 1.0, 1.0, -1.0],  # L (Roll)
                [1.0, -1.0, 1.0, -1.0],  # M (Pitch)
                [1.0, 1.0, -1.0, -1.0],  # N (Yaw)
            ],
            dtype=float,
        )

    def allocate(self, fz_des: float, torques_b: np.ndarray) -> dict[str, float]:
        """
        Allocate virtual command [Fz, L, M, N] to motor throttles.
        Treats the collective thrust and torques as normalized demands.
        """
        torques_b = np.asarray(torques_b, dtype=float).reshape(-1)
        if torques_b.shape[0] != 3:
            raise ValueError("torques_b must be a vector with 3 elements [L, M, N].")

        v_des = np.array([float(fz_des), torques_b[0], torques_b[1], torques_b[2]], dtype=float)

        # Map virtual demands to motor throttle components using the pseudo-inverse
        throttle = self.U_inv @ v_des

        self.saturated_low = bool(np.any(throttle < 0.0))
        self.saturated_high = bool(np.any(throttle > 1.0))

        # Apply final constraints
        throttle = np.clip(throttle, self.throttle_min, 1.0)

        # Construct results dictionary dynamically based on matrix width
        n_rotors = self.U.shape[1]
        results = {}
        for i in range(n_rotors):
            results[f"throttle{i+1}"] = float(throttle[i])
        
        # Ensure fixed-wing surfaces are included as zero for hover mode
        results.update({"lrv": 0.0, "rrv": 0.0, "ail": 0.0})
        
        return results

    def get_status(self) -> dict[str, bool]:
        """Expose latest allocator saturation flags."""
        return {
            "saturated_low": self.saturated_low,
            "saturated_high": self.saturated_high,
        }
