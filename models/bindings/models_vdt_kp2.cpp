#include "aerodt/models/models_vdt_kp2.hpp"

#include <array>
#include <map>
#include <memory>
#include <string>
#include <tuple>
#include <utility>
#include <vector>

#include "aerodt/communication/python/attributes.hpp"
#include "aerodt/communication/python/binding.hpp"

namespace models = aerodt::models;
using aerodt::communication::python::Access;
using aerodt::communication::python::DefineAttribute;
using aerodt::foundation::math::Vector3;
using models::BlendTable;
using models::CoefficientTable;
using models::Kp2AircraftModel;

namespace {

using Point = std::tuple<double, double, double>;

[[nodiscard]] Vector3 VectorOf(const Point& point) { return {std::get<0>(point), std::get<1>(point), std::get<2>(point)}; }
[[nodiscard]] std::vector<Vector3> VectorsOf(const std::vector<Point>& points) {
  std::vector<Vector3> vectors;
  vectors.reserve(points.size());
  for (const Point& point : points) vectors.push_back(VectorOf(point));
  return vectors;
}

[[nodiscard]] std::shared_ptr<Kp2AircraftModel> Aircraft(
    double mass, double area, double span, double chord, const Point& centre_of_gravity, const std::vector<Point>& hubs,
    std::vector<int> senses, const std::vector<Point>& wheels, double gear_friction,
    const std::array<double, models::kControlSurfaceCount>& surface_limits_deg,
    const std::map<std::string, std::shared_ptr<CoefficientTable>>& tables, int blades, double diameter, double gear,
    double prop_inertia, double blade_min, double blade_max, std::shared_ptr<CoefficientTable> ct,
    std::shared_ptr<CoefficientTable> cp, double motor_rpm_limit, double capacity_ah) {
  auto model = std::make_shared<Kp2AircraftModel>();
  model->mass_kg = mass;
  model->wing_area_m2 = area;
  model->span_m = span;
  model->chord_m = chord;
  model->rotor_senses = std::move(senses);
  model->gear_friction = gear_friction;
  model->surface_limits_deg = surface_limits_deg;
  for (const auto& [name, table] : tables) model->SetTable(name, table);
  model->blades = blades;
  model->rotor_diameter_m = diameter;
  model->gear_ratio = gear;
  model->propeller_inertia_kgm2 = prop_inertia;
  model->blade_min_deg = blade_min;
  model->blade_max_deg = blade_max;
  model->thrust_coefficient = std::move(ct);
  model->power_coefficient = std::move(cp);
  model->motor_rpm_limit = motor_rpm_limit;
  model->battery_capacity_ah = capacity_ah;
  model->Complete(
      {.centre_of_gravity = VectorOf(centre_of_gravity), .rotor_hubs = VectorsOf(hubs), .wheels = VectorsOf(wheels)});
  return model;
}

}  // namespace

AERODT_PYTHON_BINDING(models_vdt_kp2) {
  module.def("bracket", [](const std::vector<double>& grid, double value) {
    const auto interval = models::Bracket(grid, value);
    return std::tuple(interval.first, interval.fraction);
  }, py::arg("grid"), py::arg("value"));

  py::class_<CoefficientTable, std::shared_ptr<CoefficientTable>>(module, "CoefficientTable")
      .def("__call__", &CoefficientTable::At, py::arg("row"), py::arg("col") = 0.0);
  py::class_<BlendTable, CoefficientTable, std::shared_ptr<BlendTable>>(module, "BlendTable")
      .def(py::init<const std::vector<std::vector<double>>&>(), py::arg("rows"))
      .def_property_readonly("grid", &BlendTable::Rows)
      .def_property_readonly("cols", &BlendTable::Columns)
      .def_property_readonly("values", [](const BlendTable& table) {
        std::vector<std::vector<double>> values;
        for (std::size_t row = 0; row < table.Rows().size(); ++row) {
          const auto of_row = table.ValuesOf(row);
          values.emplace_back(of_row.begin(), of_row.end());
        }
        return values;
      });

  py::class_<Kp2AircraftModel, std::shared_ptr<Kp2AircraftModel>> aircraft(module, "Kp2AircraftModel");
  aircraft
      .def(py::init(&Aircraft), py::kw_only(), py::arg("mass"), py::arg("area"), py::arg("span"), py::arg("chord"),
           py::arg("centre_of_gravity"), py::arg("hubs"), py::arg("senses"), py::arg("wheels"), py::arg("gear_friction"),
           py::arg("surface_limits_deg"), py::arg("tables"), py::arg("blades"), py::arg("diameter"), py::arg("gear"),
           py::arg("prop_inertia"), py::arg("blade_min"), py::arg("blade_max"), py::arg("ct"), py::arg("cp"),
           py::arg("motor_rpm_limit"), py::arg("capacity_ah"))
      .def("rotor_arms", [](const Kp2AircraftModel& model) {
        std::vector<Point> arms;
        arms.reserve(model.rotor_arms_m.size());
        for (const Vector3& arm : model.rotor_arms_m) arms.emplace_back(arm.x, arm.y, arm.z);
        return arms;
      })
      .def("surface_slopes", &Kp2AircraftModel::SurfaceSlopes);
  // The electric drive reads these many times in a control step for as long as it is Python.
  const auto number = [&](const char* name, auto Kp2AircraftModel::* member) {
    DefineAttribute(aircraft, name, member, Access::kRead);
  };
  number("mass", &Kp2AircraftModel::mass_kg);
  number("area", &Kp2AircraftModel::wing_area_m2);
  number("span", &Kp2AircraftModel::span_m);
  number("chord", &Kp2AircraftModel::chord_m);
  number("clearance", &Kp2AircraftModel::clearance_m);
  number("gear_friction", &Kp2AircraftModel::gear_friction);
  number("blades", &Kp2AircraftModel::blades);
  number("diameter", &Kp2AircraftModel::rotor_diameter_m);
  number("gear", &Kp2AircraftModel::gear_ratio);
  number("prop_inertia", &Kp2AircraftModel::propeller_inertia_kgm2);
  number("blade_min", &Kp2AircraftModel::blade_min_deg);
  number("blade_max", &Kp2AircraftModel::blade_max_deg);
  number("hover_rps", &Kp2AircraftModel::hover_rps);
  number("motor_rpm_limit", &Kp2AircraftModel::motor_rpm_limit);
  number("capacity_ah", &Kp2AircraftModel::battery_capacity_ah);
}
