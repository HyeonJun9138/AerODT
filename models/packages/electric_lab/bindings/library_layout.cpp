// The mesh builders are Python: they read the tables as plain values and hand over the whole design or what a formula needs
// of it.

#include "aerodt/models/electric_lab/library_layout.hpp"

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"

namespace electric = aerodt::models::electric_lab;
namespace python = aerodt::communication::python;
using electric::ElectricDesign;
using electric::LibraryShell;
using python::Field;

namespace {

struct Names {
  python::Key length_m{"length_m"}, width_m{"width_m"}, span_m{"span_m"}, area_m2{"area_m2"}, diameter_m{"diameter_m"};
  python::Key wing_pct{"wing_pct"}, sweep_deg{"sweep_deg"}, dihedral_deg{"dihedral_deg"}, incidence_deg{"incidence_deg"};
  python::Key shell{"shell"};
};
const Names& Name() {
  static const Names names;
  return names;
}

double Number(py::handle design, const python::Key& key) { return python::Real(Field(design, key)); }

[[noreturn]] void Unknown(py::handle shell) {
  const py::object problem = py::handle(PyExc_KeyError)(shell);
  PyErr_SetObject(PyExc_KeyError, problem.ptr());
  throw py::error_already_set();
}

LibraryShell ShellOf(py::handle design) {
  const py::object name = Field(design, Name().shell);
  const auto shell = PyUnicode_Check(name.ptr()) ? electric::ShellNamed(python::Text(name)) : std::nullopt;
  if (!shell) Unknown(name);
  return *shell;
}

// What the booms of a KP-2 are placed by.
void ReadBooms(ElectricDesign& to, py::handle design) {
  to.span_m = Number(design, Name().span_m);
  to.wing_pct = Number(design, Name().wing_pct);
  to.length_m = Number(design, Name().length_m);
  to.sweep_deg = Number(design, Name().sweep_deg);
  to.dihedral_deg = Number(design, Name().dihedral_deg);
}

py::dict RecordOf(const electric::JoinedShell& shell) {
  using namespace py::literals;
  return py::dict("span"_a = shell.span, "length"_a = shell.length, "beam"_a = shell.beam, "height"_a = shell.height,
                  "center"_a = shell.center, "root"_a = shell.root, "belly"_a = shell.belly, "front"_a = shell.front,
                  "rear"_a = shell.rear, "forward_up"_a = shell.forward_up, "aft_up"_a = shell.aft_up, "boom"_a = shell.boom,
                  "shaft"_a = shell.shaft);
}

py::dict RecordOf(const electric::DesignMotor& motor) {
  using namespace py::literals;
  py::dict record("x"_a = motor.x_m, "y"_a = motor.y_m, "z"_a = motor.z_m, "spin"_a = motor.spin, "tilt"_a = motor.tilt,
                  "pusher"_a = motor.pusher);
  if (motor.shaft_x_m) record["shaft_x_m"] = *motor.shaft_x_m;
  record["disk_up_m"] = motor.disk_up_m;
  return record;
}

}  // namespace

AERODT_PYTHON_BINDING(library_layout) {
  py::dict multi, joined, config;
  for (const electric::ShellEntry& entry : electric::LibraryShells()) {
    const py::str name(entry.name.data(), entry.name.size());
    config[name] = py::str(entry.airframe.data(), entry.airframe.size());
    if (const auto* small = electric::MultirotorShellOf(entry.shell)) {
      multi[name] = py::make_tuple(small->body_length, small->beam, small->rotor_station, small->forward_station,
                                   small->mast_height, small->skid_drop);
    } else {
      joined[name] = RecordOf(*electric::JoinedShellOf(entry.shell));
    }
  }
  module.attr("MULTI") = multi;
  module.attr("JOINED") = joined;
  module.attr("CONFIG") = config;

  module.def("boom_fit", [](const py::dict& d, double lateral) {
    ElectricDesign design;
    design.span_m = Number(d, Name().span_m);
    design.diameter_m = Number(d, Name().diameter_m);
    design.area_m2 = Number(d, Name().area_m2);
    design.incidence_deg = Number(d, Name().incidence_deg);
    design.dihedral_deg = Number(d, Name().dihedral_deg);
    const auto [scale, datum] = electric::FitBoom(design, lateral);
    return py::make_tuple(scale, datum);
  }, py::arg("d"), py::arg("lateral"), "The KP-2A cross-section scale and wing datum above the root.");
  module.def("dimensions", [](const py::dict& d) {
    const LibraryShell shell = ShellOf(d);
    ElectricDesign design;
    design.width_m = Number(d, Name().width_m);
    const auto [height, clearance] = electric::DimensionsOf(design, shell);
    return py::make_tuple(height, clearance);
  }, py::arg("d"));
  module.def("boom_offsets", [](const py::dict& d) {
    const auto* shell = electric::JoinedShellOf(ShellOf(d));
    if (!shell) Unknown(Field(d, Name().shell));
    ElectricDesign design;
    ReadBooms(design, d);
    const auto [forward, up] = electric::BoomOffsetOf(design, *shell);
    return py::make_tuple(forward, up);
  }, py::arg("d"), "Retain the motor stations unless the displaced spar leaves its saddle.");
  module.def("stations", [](const py::dict& d, double wing_z) {
    const LibraryShell shell = ShellOf(d);
    ElectricDesign design;
    if (electric::JoinedShellOf(shell)) {
      ReadBooms(design, d);
    } else {
      design.span_m = Number(d, Name().span_m);
      design.width_m = Number(d, Name().width_m);
    }
    py::list motors;
    for (const auto& motor : electric::StationsOf(design, shell, wing_z)) motors.append(RecordOf(motor));
    return motors;
  }, py::arg("d"), py::arg("wing_z"));
}
