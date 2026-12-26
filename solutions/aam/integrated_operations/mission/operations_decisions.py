"""Read-only FATO and decision rollups from recorded facts, never forecast slots. Calculated in C++: src/operations_decisions.cpp.

The report has them as 'fatos' and 'decisions'; here they are for rows of flights on their own.
"""
from foundation.native import load

summarize = load('operations_decisions').summarize
