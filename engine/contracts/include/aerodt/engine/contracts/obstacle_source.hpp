#pragma once

// Buildings, as the simulation asks for them: how high the highest roof close to a place is.
//
// Where the heights come from stays behind this class, so the engine needs nothing of `models`. A calculation takes a
// `const ObstacleSource*`; none at all is normal, buildings are optional. Every question may be asked by several threads
// at once.

#include <optional>

namespace aerodt::engine::contracts {

class ObstacleSource {
 public:
  virtual ~ObstacleSource() = default;

  // Metres above the ground of the highest roof within this radius, 0 where nothing stands. No answer when a part of that
  // ground has not been surveyed: a building may stand there.
  [[nodiscard]] virtual std::optional<double> TopAgl(double latitude_deg, double longitude_deg, double radius_m) const = 0;

  // Whether a flight over ground without an answer is refused. Otherwise it is flown as if nothing stood there.
  [[nodiscard]] virtual bool RequireCoverage() const { return false; }

  // An answer comes from a Python object, so it needs Python's lock.
  [[nodiscard]] virtual bool IsPython() const { return false; }
};

}  // namespace aerodt::engine::contracts
