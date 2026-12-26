#pragma once

// One binding file describes one submodule of the extension:
//
//   AERODT_PYTHON_BINDING(arrival_sequence) {
//     module.def("plan", &Plan, py::arg("rows"), py::kw_only(), py::arg("horizon_s") = 60.0);
//   }
//
// The submodule carries the name of the Python module whose calculation it holds. Types it
// takes from or hands to another submodule must be known to Python as well. Name those
// submodules, and loading this one loads them first:
//
//   AERODT_PYTHON_BINDING(scenario_engine, "psu_sequencing", "scenario_energy") { ... }

#include <pybind11/pybind11.h>
#include <pybind11/stl.h>

#include <initializer_list>
#include <string>
#include <vector>

#include "aerodt/communication/python/record_casters.hpp"

namespace aerodt::communication::python {

using DefineBinding = void (*)(pybind11::module_&);
bool RegisterBinding(const char* name, DefineBinding define, std::initializer_list<const char*> after);

}  // namespace aerodt::communication::python

namespace py = pybind11;

#define AERODT_PYTHON_BINDING(name, ...)                                                    \
  static void AerodtDefine_##name(::pybind11::module_& module);                             \
  [[maybe_unused]] static const bool aerodt_registered_##name =                             \
      ::aerodt::communication::python::RegisterBinding(#name, &AerodtDefine_##name, {__VA_ARGS__}); \
  static void AerodtDefine_##name([[maybe_unused]] ::pybind11::module_& module)
