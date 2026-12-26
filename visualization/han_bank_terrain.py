"""Han shore conditioning for display tiles; the original DEM stays as it is. Calculated in C++: src/han_bank_terrain.cpp."""
from foundation.native import load

_native = load('han_bank_terrain')
HanBankTerrain = _native.HanBankTerrain
bank_profile = _native.bank_profile
