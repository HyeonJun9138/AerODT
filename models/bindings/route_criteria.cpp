#include "aerodt/models/route_criteria.hpp"

#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"

namespace models = aerodt::models;
using aerodt::foundation::geodesy::Geodetic;

namespace {

using Place = std::pair<double, double>;  // latitude, longitude

[[nodiscard]] Geodetic PlaceFrom(const Place& place) { return {place.first, place.second, 0.0}; }

[[nodiscard]] std::vector<Geodetic> WayFrom(const std::vector<Place>& places) {
  std::vector<Geodetic> way;
  way.reserve(places.size());
  for (const Place& place : places) way.push_back(PlaceFrom(place));
  return way;
}

[[nodiscard]] std::vector<Place> PlacesOf(const std::vector<Geodetic>& way) {
  std::vector<Place> places;
  places.reserve(way.size());
  for (const Geodetic& place : way) places.emplace_back(place.latitude_deg, place.longitude_deg);
  return places;
}

[[nodiscard]] py::list ProblemsOf(const std::vector<Place>& places) {
  py::list found;
  for (const models::RouteProblem& problem : models::RouteProblems(WayFrom(places))) {
    py::dict record;
    record["rule"] = models::NameOf(problem.rule);
    record["place"] = problem.place;
    record["value"] = problem.value;
    record["limit"] = problem.limit;
    found.append(std::move(record));
  }
  return found;
}

[[nodiscard]] std::vector<Place> CurveOf(const Place& before, const Place& corner, const Place& after, double reach_before_m,
                                         double reach_after_m) {
  return PlacesOf(models::CurveAround(PlaceFrom(before), PlaceFrom(corner), PlaceFrom(after), reach_before_m, reach_after_m));
}

[[nodiscard]] std::vector<std::vector<Place>> CurvesOf(const std::vector<Place>& places) {
  std::vector<std::vector<Place>> curves;
  for (const std::vector<Geodetic>& curve : models::CurvesAlong(WayFrom(places))) curves.push_back(PlacesOf(curve));
  return curves;
}

[[nodiscard]] py::list TurnsOf(const std::vector<Place>& places) {
  py::list turns;
  for (const models::RouteTurn& turn : models::TurnsAlong(WayFrom(places))) {
    turns.append(py::make_tuple(turn.turn_deg, turn.saves_m, turn.is_corner));
  }
  return turns;
}

}  // namespace

AERODT_PYTHON_BINDING(route_criteria) {
  module.attr("CLIMB_END_M") = models::kClimbEndM;
  module.attr("CORNER_DEG") = models::kCornerDeg;
  module.attr("CRUISE_END_M") = models::kCruiseEndM;
  module.attr("SHARPEST_TURN_DEG") = models::kSharpestTurnDeg;
  module.attr("SHORTEST_REST_M") = models::kShortestRestM;
  module.attr("TURN_RADIUS_M") = models::kTurnRadiusM;
  module.def("curve_reach_m", &models::CurveReachM, py::arg("turn_deg"));
  module.def("problems", &ProblemsOf, py::arg("places"));
  module.def("curve_saves_m", &models::CurveSavesM, py::arg("turn_deg"));
  module.def("curves_along", &CurvesOf, py::arg("places"));
  module.def("turns_along", &TurnsOf, py::arg("places"), "Of every place: degrees, metres saved by its curve, a corner without one.");
  module.def("curve_around", &CurveOf, py::arg("before"), py::arg("corner"), py::arg("after"), py::arg("reach_before_m") = 0.0,
             py::arg("reach_after_m") = 0.0);
}
