#pragma once

// A place on the deck of a vertiport: metres north and east of the port's own centre.

#include <compare>

namespace aerodt::foundation::geodesy {

struct GroundPoint {
  double north_m{};
  double east_m{};

  friend auto operator<=>(const GroundPoint&, const GroundPoint&) = default;
};

}  // namespace aerodt::foundation::geodesy
