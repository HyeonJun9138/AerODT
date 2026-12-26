#include "aerodt/engine/dynamics/vdt/vdt_definition.hpp"

#include <array>
#include <cstddef>
#include <memory>
#include <string>
#include <utility>

#include "aerodt/communication/python/attributes.hpp"
#include "aerodt/communication/python/binding.hpp"
#include "vdt_databases.hpp"

namespace vdt = aerodt::engine::dynamics::vdt;
namespace models = aerodt::models;
using namespace aerodt::communication::python;

namespace {

using Blend = std::pair<double, double>;

[[nodiscard]] vdt::RateAxisBlend BlendFrom(const Blend& given) { return {given.first, given.second}; }

// The tables of the law by its names: "CL", "CL_lrv". Those it has, the clean airframe first for each coefficient.
[[nodiscard]] py::dict TablesOf(const vdt::DeliveredAircraft& aircraft) {
  constexpr std::array<const char*, models::kControlSurfaceCount> kSurfaces{"ail", "lrv", "rrv"};
  constexpr std::array<std::pair<const char*, models::AeroAxis>, models::kAeroAxisCount> kAxes{{
      {"CL", models::AeroAxis::kLift},
      {"CD", models::AeroAxis::kDrag},
      {"CS", models::AeroAxis::kSide},
      {"Cl", models::AeroAxis::kRoll},
      {"Cm", models::AeroAxis::kPitch},
      {"Cn", models::AeroAxis::kYaw},
  }};
  py::dict tables;
  const auto add = [&](const std::string& name, const std::shared_ptr<const models::CoefficientTable>& table) {
    if (table) tables[py::str(name)] = std::const_pointer_cast<models::CoefficientTable>(table);  // Python cannot write to it
  };
  for (const auto& [name, axis] : kAxes) {
    const auto i = static_cast<std::size_t>(axis);
    add(name, aircraft.airframe[i]);
    for (std::size_t k = 0; k < kSurfaces.size(); ++k) add(std::string(name) + "_" + kSurfaces[k], aircraft.surface[k][i]);
  }
  return tables;
}

}  // namespace

AERODT_PYTHON_BINDING(vdt_definition, "models_vdt_kp2", "vdt_plant") {
  module.def("delivered_version", [](const std::string& databases, const std::string& name) {
    return vdt::DeliveredVersion(vdt::PathFrom(databases), name);
  }, py::arg("databases"), py::arg("name"));

  py::class_<vdt::DeliveredAircraft, models::Kp2AircraftModel, std::shared_ptr<vdt::DeliveredAircraft>> aircraft(
      module, "DeliveredAircraft");
  aircraft
      .def(py::init([](const std::string& folder, const std::string& id, bool centre_on_rotors, const Blend& blend) {
             return std::make_shared<vdt::DeliveredAircraft>(vdt::DeliveredAircraft::Read(
                 vdt::PathFrom(folder), vdt::DatabaseIn(folder, id, centre_on_rotors), BlendFrom(blend)));
           }), py::arg("folder"), py::arg("id"), py::arg("centre_on_rotors"), py::arg("incidence_blend_deg"))
      .def(py::init([](const std::string& folder, const vdt::Plant& plant, const Blend& blend) {
             return std::make_shared<vdt::DeliveredAircraft>(
                 vdt::DeliveredAircraft::Read(vdt::PathFrom(folder), plant.Database(), BlendFrom(blend)));
           }), py::arg("folder"), py::arg("plant"), py::arg("incidence_blend_deg"),
           "The aircraft that this plant flies, without reading its database once more.")
      .def("_tables", &TablesOf)
      .def("body_surface_slopes", [](const vdt::DeliveredAircraft& self, const std::array<double, 3>& air,
                                     const aerodt::engine::control::SurfaceSlopes& slopes) {
             return self.Projection().InBodyAxes({air[0], air[1], air[2]}, slopes);
           }, py::arg("air"), py::arg("slopes"), "What the surfaces do about the centre of gravity, in body axes.")
      .def_property_readonly("inertia", [](const vdt::DeliveredAircraft& self) {
             return py::tuple(py::cast(self.inertia_kgm2.values));
           })
      .def_property_readonly("aero_arm", [](const vdt::DeliveredAircraft& self) {
             return py::make_tuple(self.aero_arm_m.x, self.aero_arm_m.y, self.aero_arm_m.z);
           })
      .def_property_readonly("incidence_blend_deg", [](const vdt::DeliveredAircraft& self) {
             return py::make_tuple(self.incidence_blend.low_deg, self.incidence_blend.high_deg);
           })
      .def_property_readonly("surface_limits_deg", [](const vdt::DeliveredAircraft& self) {
             return py::tuple(py::cast(self.surface_limits_deg));
           })
      .def_property_readonly("senses", [](const vdt::DeliveredAircraft& self) {
             return py::tuple(py::cast(self.rotor_senses));
           })
      .def("ct", [](const vdt::DeliveredAircraft& self, double j, double pitch) {
             return self.thrust_coefficient->At(j, pitch);
           }, py::arg("j"), py::arg("pitch") = 0.0)
      .def("cp", [](const vdt::DeliveredAircraft& self, double j, double pitch) {
             return self.power_coefficient->At(j, pitch);
           }, py::arg("j"), py::arg("pitch") = 0.0);
  DefineAttribute(aircraft, "aircraft", &vdt::DeliveredAircraft::database, Access::kRead);
}
