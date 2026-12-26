#pragma once

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::foundation::numeric {

// From one heading to another the short way round: at least -180 degrees and less than 180, to the right above zero.
[[nodiscard]] inline double TurnTo(double from_deg, double to_deg) { return FloorModulo(to_deg - from_deg + 180.0, 360.0) - 180.0; }

}  // namespace aerodt::foundation::numeric
