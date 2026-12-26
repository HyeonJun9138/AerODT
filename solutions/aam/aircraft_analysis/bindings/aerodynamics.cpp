#include "aerodt/solutions/aam/aircraft_analysis/aerodynamics.hpp"

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/electric_design_casters.hpp"

using aerodt::models::electric_lab::ElectricDesign;
using aerodt::solutions::aam::aircraft_analysis::AerodynamicModelOf;

AERODT_PYTHON_BINDING(aerodynamics, "design") {
  module.def("model", [](const ElectricDesign& d, double rho) { return AerodynamicModelOf(d, rho).ToRecord(); },
             py::arg("d"), py::arg("rho"),
             "The formulas for a design beside what AVL has found for it (`aerodynamics` in the design), curves included.");
}
