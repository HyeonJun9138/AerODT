#include "aerodt/models/electric_lab/design.hpp"

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/electric_design_casters.hpp"

namespace electric = aerodt::models::electric_lab;
namespace python = aerodt::communication::python;
using aerodt::foundation::records::Json;
using electric::DesignFamily;

namespace {

template <std::size_t N>
py::tuple TextsOf(const std::array<std::string_view, N>& names) {
  py::tuple all(N);
  for (std::size_t i = 0; i < N; ++i) all[i] = py::str(names[i].data(), names[i].size());
  return all;
}

}  // namespace

AERODT_PYTHON_BINDING(design) {
  module.attr("G") = electric::kGravityMps2;
  module.attr("RHO") = electric::kSeaLevelDensity;
  py::dict parts;
  parts["body_style"] = TextsOf(electric::kBodyStyles);
  parts["blade_set"] = TextsOf(electric::kBladeSets);
  module.attr("VISUAL_PARTS") = parts;

  py::class_<DesignFamily>(module, "DesignFamily", "The rules of family.json, for this and every other native calculation.")
      .def(py::init<const Json&>(), py::arg("record"))
      .def("checked", [](const DesignFamily& family, const py::dict& drawn) {
        return family.Checked(python::ReadDrawnDesign(drawn));
      }, py::arg("drawn"), "The design with its numbers, shell, parts and wing checked. ValueError says what is wrong.");

  module.def("air_density", &electric::AirDensity, py::arg("altitude_m") = 0, py::arg("temperature_c") = 15);
  module.def("geometry", [](const py::dict& d) { return electric::GeometryOf(python::ReadDesign(d, false)).ToRecord(); },
             py::arg("d"));
  module.def("coefficients", [](const py::dict& d, const Json& g) {
    return electric::CoefficientsOf(python::ReadDesign(d, false), electric::DesignGeometry::FromRecord(g)).ToRecord();
  }, py::arg("d"), py::arg("g"));
  module.def("power_limits", [](const py::dict& d, const py::object&, double rho) {
    return electric::PowerLimitsOf(python::ReadDesign(d, false), rho).ToRecord();
  }, py::arg("d"), py::arg("g"), py::arg("rho"));
  module.def("report", [](const py::dict& d, double rho) {
    return electric::ReportOf(python::ReadDesign(d, false), rho).ToRecord();
  }, py::arg("d"), py::arg("rho") = electric::kSeaLevelDensity);
}
