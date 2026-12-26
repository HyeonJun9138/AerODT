#pragma once

// The wind field of a flight as a binding is handed it: one written in C++ as it is, or a Python object made into one, which
// answers `field(time_s)` and may answer `field.at_height(time_s, agl_m)`. The binding names "velocity_runtime" among the
// submodules it needs. Everything here needs Python's lock; the field itself takes it whenever it is asked.

#include <pybind11/pybind11.h>

#include <memory>

#include "aerodt/engine/contracts/wind_field.hpp"

namespace aerodt::communication::python {

// Nothing for None.
[[nodiscard]] std::shared_ptr<const engine::contracts::WindField> WindFieldFrom(const pybind11::object& field);
// The object it was made from.
[[nodiscard]] pybind11::object ObjectOf(const std::shared_ptr<const engine::contracts::WindField>& field);
// For the garbage collector: the Python references a field made by WindFieldFrom owns, none for one written in C++.
int VisitWind(const engine::contracts::WindField* field, visitproc visit, void* arg);

}  // namespace aerodt::communication::python
