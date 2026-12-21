"""
Parameter Store
===============
Typed configuration loader for control gains and limits.

Author: LV Thang Nguyen
Date: 2026-03-12
"""

from __future__ import annotations

import csv
import json
import numbers
import os
from pathlib import Path
import tempfile
from datetime import datetime
from typing import Any


class ParameterStore:
    """Typed parameter container with CSV/JSON loading support."""

    def __init__(self, values: dict[str, Any] | None = None):
        self._values: dict[str, Any] = dict(values or {})

    @classmethod
    def from_dict(cls, values: dict[str, Any]) -> "ParameterStore":
        """Construct a store directly from a dictionary."""
        return cls(values)

    def load(self, path: str) -> None:
        """
        Load parameters from a CSV or JSON file.

        CSV schema:
            name,value,type
        Supported CSV types:
            float, int, bool, str
        """
        file_path = Path(path)
        suffix = file_path.suffix.lower()
        if suffix == ".csv":
            self._load_csv(file_path)
        elif suffix == ".json":
            self._load_json(file_path)
        else:
            raise ValueError(f"Unsupported parameter file extension: {suffix}")

    def get(self, name: str, default: Any = None) -> Any:
        """Return parameter value if present, otherwise the provided default."""
        return self._values.get(name, default)

    def require(self, name: str) -> Any:
        """Return parameter value or raise KeyError if missing."""
        if name not in self._values:
            raise KeyError(f"Required parameter is missing: {name}")
        return self._values[name]

    def as_dict(self) -> dict[str, Any]:
        """Return a shallow copy of the internal parameter map."""
        return dict(self._values)

    def set(self, name: str, value: Any) -> None:
        """Set or overwrite a single parameter value."""
        self._values[str(name)] = value

    def update(self, values: dict[str, Any]) -> None:
        """Bulk update parameter values from a dictionary."""
        self._values.update(values)

    def load_schema(self, path: str) -> None:
        """
        Load baseline defaults from a schema CSV.
        Expected columns: name, default_value, type
        """
        file_path = Path(path)
        with file_path.open("r", newline="", encoding="utf-8") as fp:
            reader = csv.DictReader(fp)
            for row in reader:
                key = str(row["name"]).strip()
                raw_value = str(row["default_value"]).strip()
                raw_type = str(row["type"]).strip().lower()
                if not key:
                    continue
                # Only load into _values if not already present, or act as baseline
                self._values[key] = self._convert_value(raw_value, raw_type)

    def save_csv(self, path: str, schema_path: str | None = None) -> None:
        """
        Save parameters to CSV using atomic replacement.

        Default output schema:
            name,value,type

        If the destination already exists with additional metadata columns,
        those columns are preserved so richer profile formats are not destroyed.
        """
        file_path = Path(path)
        file_path.parent.mkdir(parents=True, exist_ok=True)

        schema_meta = self._load_schema_meta(schema_path) if schema_path else {}
        fieldnames, existing_meta = self._read_existing_metadata(file_path)

        if not fieldnames:
            fieldnames = ["name", "value", "type"]
        if not {"name", "value", "type"}.issubset(set(fieldnames)):
            fieldnames = ["name", "value", "type"]

        timestamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S") if "last_modified" in fieldnames else ""
        rows: list[dict[str, str]] = []
        for name in sorted(self._values.keys()):
            value = self._values[name]
            meta = existing_meta.get(name, {})
            schema_row = schema_meta.get(name, {})
            value_type = str(schema_row.get("type") or meta.get("type") or self._infer_type_name(value))

            row: dict[str, str] = {}
            for column in fieldnames:
                if column == "name":
                    row[column] = str(name)
                elif column == "value":
                    row[column] = self._stringify_value(value, value_type)
                elif column == "type":
                    row[column] = value_type
                elif column == "unit":
                    row[column] = str(meta.get("unit") or schema_row.get("unit") or "-")
                elif column == "last_modified":
                    row[column] = timestamp
                else:
                    row[column] = str(meta.get(column, ""))
            rows.append(row)

        with tempfile.NamedTemporaryFile(
            mode="w",
            newline="",
            encoding="utf-8",
            dir=str(file_path.parent),
            delete=False,
            suffix=".tmp",
        ) as tmp_file:
            writer = csv.DictWriter(tmp_file, fieldnames=fieldnames)
            writer.writeheader()
            writer.writerows(rows)
            tmp_name = tmp_file.name

        os.replace(tmp_name, file_path)

    def _load_csv(self, path: Path) -> None:
        with path.open("r", newline="", encoding="utf-8") as fp:
            reader = csv.DictReader(fp)
            required_cols = {"name", "value", "type"}
            if reader.fieldnames is None or not required_cols.issubset(set(reader.fieldnames)):
                raise ValueError("CSV must include columns: name,value,type")

            for row in reader:
                key = str(row["name"]).strip()
                raw_value = str(row["value"]).strip()
                raw_type = str(row["type"]).strip().lower()
                if not key:
                    continue
                self._values[key] = self._convert_value(raw_value, raw_type)

    def _load_json(self, path: Path) -> None:
        with path.open("r", encoding="utf-8") as fp:
            data = json.load(fp)

        if not isinstance(data, dict):
            raise ValueError("JSON parameter file must contain an object at top level.")
        self._values.update(data)

    @staticmethod
    def _convert_value(raw_value: str, raw_type: str) -> Any:
        if raw_type == "float":
            return float(raw_value)
        if raw_type == "int":
            return int(raw_value)
        if raw_type == "bool":
            lowered = raw_value.strip().lower()
            if lowered in ("true", "1", "yes", "y", "on"):
                return True
            if lowered in ("false", "0", "no", "n", "off"):
                return False
            raise ValueError(f"Invalid bool value: {raw_value}")
        if raw_type == "str":
            return raw_value
        raise ValueError(f"Unsupported CSV value type: {raw_type}")

    @staticmethod
    def _infer_type_name(value: Any) -> str:
        if isinstance(value, bool):
            return "bool"
        if isinstance(value, numbers.Integral):
            return "int"
        if isinstance(value, numbers.Real):
            return "float"
        return "str"

    @staticmethod
    def _stringify_value(value: Any, raw_type: str) -> str:
        if raw_type == "bool":
            return "true" if bool(value) else "false"
        if raw_type == "int":
            return str(int(value))
        if raw_type == "float":
            return format(float(value), ".15g")
        return str(value)

    @staticmethod
    def _load_schema_meta(schema_path: str) -> dict[str, dict[str, str]]:
        schema: dict[str, dict[str, str]] = {}
        file_path = Path(schema_path)
        if not file_path.exists():
            return schema
        with file_path.open("r", newline="", encoding="utf-8") as fp:
            reader = csv.DictReader(fp)
            for row in reader:
                name = str(row.get("name", "")).strip()
                if name:
                    schema[name] = dict(row)
        return schema

    @staticmethod
    def _read_existing_metadata(path: Path) -> tuple[list[str], dict[str, dict[str, str]]]:
        if not path.exists():
            return [], {}
        with path.open("r", newline="", encoding="utf-8") as fp:
            reader = csv.DictReader(fp)
            fieldnames = list(reader.fieldnames or [])
            rows: dict[str, dict[str, str]] = {}
            for row in reader:
                name = str(row.get("name", "")).strip()
                if name:
                    rows[name] = dict(row)
        return fieldnames, rows
