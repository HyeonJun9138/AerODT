#pragma once

// Rows of numbers between numpy and the calculations: one value for each rotor, a vector, a matrix.
//
//   double Total(const NumberArray& values) { return PairwiseSum(Numbers(values)); }   // an array, a list or a number
//   return NewArray(speeds);                                                           // an array of its own
//   return LockedView({3, 3}, inertia.data(), owner);                                  // the memory of a C++ object, read-only

#include <pybind11/numpy.h>

#include <cstddef>
#include <span>
#include <utility>
#include <vector>

namespace aerodt::communication::python {

// What `np.asarray(value, float)` makes of an argument: copied only when it is something else already.
using NumberArray = pybind11::array_t<double, pybind11::array::c_style | pybind11::array::forcecast>;

[[nodiscard]] inline std::span<const double> Numbers(const NumberArray& values) {
  return {values.data(), static_cast<std::size_t>(values.size())};
}

[[nodiscard]] inline NumberArray NewArray(std::span<const double> values) {
  return NumberArray(static_cast<pybind11::ssize_t>(values.size()), values.data());
}

// The same array, to be read only: writing into it is an error in Python. For an answer that is a copy of something Python
// used to hold itself, where writing would silently change nothing.
template <typename Array>
[[nodiscard]] Array Locked(Array values) {
  pybind11::detail::array_proxy(values.ptr())->flags &= ~pybind11::detail::npy_api::NPY_ARRAY_WRITEABLE_;
  return values;
}

// A read-only array on the memory of `owner`, a Python object that then lives at least as long as the array.
[[nodiscard]] inline NumberArray LockedView(std::vector<pybind11::ssize_t> shape, const double* values,
                                            pybind11::handle owner) {
  return Locked(NumberArray(std::move(shape), values, owner));
}

}  // namespace aerodt::communication::python
