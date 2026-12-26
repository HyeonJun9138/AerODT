#include "aerodt/models/scheduled_route.hpp"

#include <cstddef>
#include <string>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/geodesy_casters.hpp"
#include "aerodt/communication/python/python_record.hpp"
#include "aerodt/communication/python/route_network_face.hpp"

namespace models = aerodt::models;
namespace python = aerodt::communication::python;
using aerodt::foundation::geodesy::Geodetic;

namespace {

[[nodiscard]] std::vector<std::string> NamesFrom(py::handle names) {
  std::vector<std::string> list;
  for (const py::handle name : names) list.emplace_back(python::Text(name));
  return list;
}

[[nodiscard]] py::dict Resolve(py::handle network, py::handle names, const std::string& start, const std::string& goal,
                               py::handle provisional_names) {
  const models::ResolvedAirPath path =
      models::ResolveRoute(*python::NetworkOf(network), NamesFrom(names), start, goal, NamesFrom(provisional_names));
  return python::ResolvedPathRecord(path, network);
}

[[nodiscard]] py::object RightCruise(const py::object& points, double offset_m) {
  if (py::len(points) < 2 || offset_m <= 0) return py::list(points);  // the caller's own places
  return py::cast(models::RightCruise(points.cast<std::vector<Geodetic>>(), offset_m));
}

}  // namespace

AERODT_PYTHON_BINDING(scheduled_route) {
  module.attr("RIGHT_OFFSET_M") = models::kRightOffsetM;
  module.attr("MERGE_LENGTH_M") = models::kMergeLengthM;

  module.def("resolve", &Resolve, py::arg("network"), py::arg("names"), py::arg("start_id"), py::arg("end_id"),
             py::arg("provisional_names") = py::tuple());
  module.def("right_cruise", &RightCruise, py::arg("points"), py::arg("offset_m") = models::kRightOffsetM);
}
