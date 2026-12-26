#pragma once

#include <array>
#include <cstdint>

namespace aerodt::foundation::random {

// The normal density is covered by 256 layers of equal area. A draw picks a layer and a 52-bit place in it.
extern const std::array<std::uint64_t, 256> kLayerInside;   // places below this lie under the curve for certain
extern const std::array<double, 256> kLayerWidth;           // a place times this is the drawn value
extern const std::array<double, 256> kLayerDensity;         // the density at the edge of the layer

}  // namespace aerodt::foundation::random
