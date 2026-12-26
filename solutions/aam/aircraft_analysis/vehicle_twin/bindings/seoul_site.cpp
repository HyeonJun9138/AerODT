#include "aerodt/solutions/aam/aircraft_analysis/seoul_site.hpp"

#include "aerodt/communication/python/binding.hpp"

namespace analysis = aerodt::solutions::aam::aircraft_analysis;
using aerodt::foundation::records::Json;

AERODT_PYTHON_BINDING(seoul_site) {
  module.attr("CEILING_M") = analysis::kCeilingM;
  module.attr("FINAL_TURN_ACCEL_MPS2") = analysis::kFinalTurnAccelMps2;
  // Of the site only the corners are converted: it holds the vertiports' whole layouts.
  module.def("route_waypoints", [](const py::object& site, double altitude_m, double airspeed_mps, double lateral_accel_mps2,
                                   std::optional<double> final_speed_mps) {
    std::vector<analysis::RouteCorner> corners;
    for (const py::handle corner : py::object(site["route"]["corners"]))
      corners.push_back(analysis::RouteCorner::FromRecord(aerodt::communication::python::ToJson(corner)));
    std::vector<Json> records;
    for (const auto& point : analysis::RouteWaypoints(corners, altitude_m, airspeed_mps, lateral_accel_mps2, final_speed_mps))
      records.push_back(point.ToRecord());
    return records;
  }, py::arg("site"), py::arg("altitude_m"), py::arg("airspeed_mps"),
     py::arg("lateral_accel_mps2") = analysis::kRouteTurnAccelMps2, py::arg("final_speed_mps") = py::none());
}
