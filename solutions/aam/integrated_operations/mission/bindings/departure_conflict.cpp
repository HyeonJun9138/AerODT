// Whether a departure would meet somebody who is in the air already, for Python: a part of `traffic_awareness`.
#include "aerodt/solutions/aam/mission/departure_conflict.hpp"

#include <array>
#include <optional>
#include <string_view>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/geodesy_casters.hpp"
#include "aerodt/communication/python/pilot_casters.hpp"

namespace mission = aerodt::solutions::aam::mission;
using namespace aerodt::communication::python;
using aerodt::engine::contracts::Geodetic;

namespace {

using Line = std::vector<Geodetic>;

// [(seconds, (latitude, longitude, altitude)), ...]
[[nodiscard]] std::vector<mission::TimedPoint> TimedPathOf(const py::handle& given) {
  std::vector<mission::TimedPoint> path;
  for (const py::handle point : given) {
    const Items parts(point);
    path.push_back({Real(parts[0]), parts[1].cast<Geodetic>()});
  }
  return path;
}

// The two level parts are what counts; without them there is no velocity.
[[nodiscard]] std::optional<std::array<double, 3>> VelocityOf(const py::handle& given) {
  if (given.is_none()) return std::nullopt;
  const std::vector<double> parts = Reals(given);
  if (parts.size() < 2) return std::nullopt;
  return std::array{parts[0], parts[1], 0.0};
}

[[nodiscard]] std::optional<std::string_view> DepartureConflict(const py::handle& own, const py::handle& other, double horizontal,
                                                                double vertical, double spacing, bool shared_entry,
                                                                double merge_margin, const std::optional<Geodetic>& climb_exit,
                                                                bool same_origin, const std::optional<double>& touchdown_gap,
                                                                double cruise_speed, bool climbing) {
  const auto risk = mission::RiskBetween(TimedPathOf(own), TimedPathOf(other),
                                         {.horizontal_m = horizontal,
                                          .vertical_m = vertical,
                                          .spacing_s = spacing,
                                          .shared_entry = shared_entry,
                                          .merge_margin_s = merge_margin,
                                          .climb_exit = climb_exit,
                                          .same_origin = same_origin,
                                          .touchdown_gap_s = touchdown_gap,
                                          .cruise_speed_mps = cruise_speed,
                                          .climbing = climbing});
  return risk ? std::optional(mission::NameOf(*risk)) : std::nullopt;
}

}  // namespace

AERODT_PYTHON_BINDING(departure_conflict) {
  module.def(
      "climb_gap_at_bay",
      [](const py::handle& outbound, const Line& approach, const py::handle& velocity, const py::handle& policy) {
        return mission::HasGapAtBay(TimedPathOf(outbound), approach, VelocityOf(velocity), PilotPolicyOf(policy));
      },
      py::arg("outbound"), py::arg("approach"), py::arg("velocity"), py::arg("policy"));
  module.def(
      "approach_reaches_climb",
      [](const Line& climb, const Line& approach, const std::optional<double>& heading, double speed, double horizontal,
         double vertical, double horizon) {
        return mission::ApproachReachesClimb(climb, approach, heading, speed, horizontal, vertical, horizon);
      },
      py::arg("climb"), py::arg("approach"), py::arg("heading"), py::arg("speed"), py::arg("horizontal"), py::arg("vertical"),
      py::arg("horizon"));
  module.def(
      "climb_intersects_approach",
      [](const Line& climb, const Line& approach, double horizontal, double vertical) {
        return mission::ApproachCrossesClimb(climb, approach, horizontal, vertical);
      },
      py::arg("climb"), py::arg("approach"), py::arg("horizontal"), py::arg("vertical"));
  module.def("departure_conflict", &DepartureConflict, py::arg("own"), py::arg("other"), py::kw_only(), py::arg("horizontal"),
             py::arg("vertical"), py::arg("spacing"), py::arg("shared_entry") = false, py::arg("merge_margin") = 0.0,
             py::arg("climb_exit") = py::none(), py::arg("same_origin") = false, py::arg("touchdown_gap") = py::none(),
             py::arg("cruise_speed") = 0.0, py::arg("climbing") = false,
             "The reason why a departure waits for another aircraft, or None. Paths as route_eta.entry_path gives them.");
}
