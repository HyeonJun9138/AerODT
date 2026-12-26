#pragma once

// The rotors Python means when it stops some: any numbers it can count with.

#include <pybind11/pybind11.h>

#include <cstddef>
#include <vector>

namespace aerodt::engine::dynamics::multirotor {

// `int(rotor)` for each of them. One the aircraft does not have ends the list as -1, however large the number is: the plant
// refuses it, whatever comes after it.
[[nodiscard]] inline std::vector<int> RotorNumbers(const pybind11::iterable& rotors, std::size_t rotor_count) {
  namespace py = pybind11;
  std::vector<int> numbers;
  for (const auto rotor : rotors) {
    int beyond = 0;
    const long number = PyLong_AsLongAndOverflow(py::int_(py::reinterpret_borrow<py::object>(rotor)).ptr(), &beyond);
    const bool there = beyond == 0 && number >= 0 && number < static_cast<long>(rotor_count);
    numbers.push_back(there ? static_cast<int>(number) : -1);
    if (!there) break;
  }
  return numbers;
}

}  // namespace aerodt::engine::dynamics::multirotor
