"""Past received UAM measurements, continuity and bounded input history.

Kept in C++ (data/ingestion/src/uam_sensor_records.cpp). A record that is read is a copy: changing it changes nothing here.
"""
from foundation.native import load

UamSensorRecords = load('uam_sensor_records').UamSensorRecords
