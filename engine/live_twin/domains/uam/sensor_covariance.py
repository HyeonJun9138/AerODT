"""Small independent N/E/D position-velocity covariance updates; no hidden state.

Calculated in C++: src/sensor_covariance.cpp.
"""
from foundation.native import load

_native = load('sensor_covariance')
axes_at = _native.axes_at
project = _native.project
expand = _native.expand
predict = _native.predict
correct = _native.correct
