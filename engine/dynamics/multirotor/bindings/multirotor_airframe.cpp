// The airframe as Python knows it: numpy arrays (read-only, on the memory of the C++ object), the names of the package's own
// Python class. Reading the two documents from disk stays in airframe.py.
#include "aerodt/engine/dynamics/multirotor/multirotor_airframe.hpp"

#include <memory>
#include <optional>
#include <stdexcept>
#include <tuple>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/number_arrays.hpp"

namespace multirotor = aerodt::engine::dynamics::multirotor;
using namespace aerodt::communication::python;
using aerodt::foundation::math::Vector3;
using aerodt::foundation::records::Json;
using multirotor::Airframe;

namespace {

static_assert(sizeof(Vector3) == 3 * sizeof(double));

[[nodiscard]] std::vector<py::ssize_t> RowsOfThree(const std::vector<Vector3>& rows) {
  return {static_cast<py::ssize_t>(rows.size()), 3};
}
[[nodiscard]] const double* First(const std::vector<Vector3>& rows) { return rows.empty() ? nullptr : &rows.front().x; }

[[nodiscard]] NumberArray NewRows(const std::vector<Vector3>& rows) { return NumberArray(RowsOfThree(rows), First(rows)); }

[[nodiscard]] std::vector<Vector3> RowsFrom(const NumberArray& given) {
  if (given.ndim() != 2 || given.shape(1) != 3) throw std::invalid_argument("rows of three coordinates are needed");
  std::vector<Vector3> rows;
  for (py::ssize_t i = 0; i < given.shape(0); ++i) rows.push_back({given.at(i, 0), given.at(i, 1), given.at(i, 2)});
  return rows;
}

// Total mass, centre of gravity and inertia tensor of a breakdown; `extra` is (kg, position).
[[nodiscard]] auto MassPropertiesFace(const Json& breakdown, const NumberArray& hubs,
                                      const std::optional<std::pair<double, NumberArray>>& extra) {
  std::optional<multirotor::MassProperties> more;
  if (extra && extra->first != 0.0) {
    if (extra->second.size() != 3) throw std::invalid_argument("three coordinates are needed");
    const double* at = extra->second.data();
    more = multirotor::MassProperties{extra->first, {at[0], at[1], at[2]}, {}};
  }
  const auto whole = multirotor::MassPropertiesOf(breakdown, RowsFrom(hubs), more);
  return std::tuple(whole.mass_kg, NumberArray(3, &whole.centre_m.x), NumberArray({3, 3}, whole.inertia_kgm2.values.data()));
}

// A property whose array looks at the airframe's own memory.
template <typename View>
[[nodiscard]] auto ArrayOf(View view) {
  return [view](const py::object& self) { return view(self.cast<const Airframe&>(), self); };
}
[[nodiscard]] auto RowsProperty(std::vector<Vector3> multirotor::RotorLayout::* member) {
  return ArrayOf([member](const Airframe& airframe, const py::object& self) {
    return LockedView(RowsOfThree(airframe.layout.*member), First(airframe.layout.*member), self);
  });
}
[[nodiscard]] auto VectorProperty(Vector3 Airframe::* member) {
  return ArrayOf(
      [member](const Airframe& airframe, const py::object& self) { return LockedView({3}, &(airframe.*member).x, self); });
}

}  // namespace

AERODT_PYTHON_BINDING(multirotor_airframe, "rotor") {
  using py::arg;
  module.attr("G") = multirotor::kGravityMps2;
  module.attr("RHO_SEA_LEVEL") = multirotor::kSeaLevelDensityKgm3;
  module.def("mass_properties", &MassPropertiesFace, arg("breakdown"), arg("hubs"), arg("extra") = py::none(),
             R"(Total mass, centre of gravity and inertia tensor about it (aircraft frame, z up) of a mass breakdown.
`extra`: (kg, position) added as a point mass, for a mass other than the breakdown's own.)");
  module.def(
      "rotor_layout",
      [](const Json& rotors) {
        const auto layout = multirotor::RotorLayout::FromRecord(rotors);
        return std::tuple(NewRows(layout.hubs_m), NewRows(layout.axes), NewArray(layout.spin));
      },
      arg("rotors"),
      "Hub positions (aircraft frame), thrust axes (aircraft frame, z up) and turning directions of the rotors.");

  const auto at_sea_level = arg("rho") = multirotor::kSeaLevelDensityKgm3;
  py::class_<Airframe, std::shared_ptr<Airframe>>(module, "Airframe")
      .def(py::init([](Json data, Json profile, std::optional<double> mass_kg) {
             return std::make_shared<Airframe>(Airframe::FromRecord(std::move(data), std::move(profile), mass_kg));
           }),
           arg("data"), arg("profile"), arg("mass_kg") = py::none())
      .def_readonly("id", &Airframe::id)
      .def_readonly("name", &Airframe::name)
      .def_readonly("mass", &Airframe::mass_kg)
      .def_property_readonly("weight", &Airframe::Weight)
      .def_property_readonly("cg_m", VectorProperty(&Airframe::centre_m),
                             "Aircraft frame (z up), from the ground below the rotor array's centre.")
      .def_property_readonly("cg_height_m", &Airframe::CentreHeight, "Height of the centre of gravity above the skid bottoms.")
      .def_property_readonly("inertia", ArrayOf([](const Airframe& airframe, const py::object& self) {
                               return LockedView({3, 3}, airframe.inertia_kgm2.values.data(), self);
                             }),
                             "kg m^2, body frame (forward, right, down), about the centre of gravity.")
      .def_property_readonly("rotor_ids", [](const Airframe& airframe) { return py::tuple(py::cast(airframe.rotor_ids)); })
      .def_property_readonly("rotor_count", &Airframe::RotorCount)
      .def_property_readonly("hubs", RowsProperty(&multirotor::RotorLayout::hubs_m),
                             "Rotor hubs from the centre of gravity, body frame.")
      .def_property_readonly("axes", RowsProperty(&multirotor::RotorLayout::axes), "Unit thrust axes, body frame.")
      .def_property_readonly("spin", ArrayOf([](const Airframe& airframe, const py::object& self) {
                               return LockedView({static_cast<py::ssize_t>(airframe.layout.spin.size())},
                                                 airframe.layout.spin.data(), self);
                             }),
                             "+1 turning about the thrust axis (counter-clockwise from above), -1 the other way.")
      .def_readonly("rotors", &Airframe::rotors)
      .def_readonly("motors", &Airframe::motors)
      .def_property_readonly("contacts", ArrayOf([](const Airframe& airframe, const py::object& self) {
                               return LockedView(RowsOfThree(airframe.contacts_m), First(airframe.contacts_m), self);
                             }),
                             "Skid contact points from the centre of gravity, body frame.")
      .def_property_readonly("drag_area_m2",
                             [](const Airframe& airframe) {
                               return std::tuple(airframe.drag_area_m2.x, airframe.drag_area_m2.y, airframe.drag_area_m2.z);
                             })
      .def_property_readonly("drag_centre", VectorProperty(&Airframe::drag_centre_m), "Body frame, from the centre of gravity.")
      .def_readonly("download_share", &Airframe::download_share)
      .def_readonly("download_fade_mps", &Airframe::download_fade_mps)
      .def_readonly("hotel_load_w", &Airframe::hotel_load_w)
      .def("hover_speed", &Airframe::HoverSpeed, at_sea_level,
           "Rotor speed (rad/s) when all rotors share the weight equally in still air, the airframe's download included.")
      .def("aero_torque_coefficient", &Airframe::AeroTorqueCoefficient, at_sea_level,
           "Rotor torque over speed squared in still air (N m s^2): the torque grows with the square of the speed.")
      .def("bus_voltage", &Airframe::BusVoltage, arg("soc"))
      .def("derived", &Airframe::Derived, at_sea_level,
           "The numbers that follow from the package, rounded as the package keeps them.");
}
