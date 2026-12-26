#pragma once

// One value for each cell of a grid, between numpy and the calculations: yes or no as numpy's bool, figures as they are.

#include <pybind11/numpy.h>

#include <array>
#include <cstddef>
#include <cstdint>
#include <span>
#include <stdexcept>
#include <string>
#include <vector>

namespace aerodt::communication::python {

template <typename Value>
using CellArray = pybind11::array_t<Value, pybind11::array::c_style | pybind11::array::forcecast>;

// The values of an argument, which have to be `count`.
template <typename Value>
[[nodiscard]] std::span<const Value> CellValues(const CellArray<Value>& values, std::size_t count) {
  if (static_cast<std::size_t>(values.size()) != count) throw std::invalid_argument("one value is needed for each cell");
  return {values.data(), count};
}
[[nodiscard]] inline std::span<const std::uint8_t> CellValues(const CellArray<bool>& values, std::size_t count) {
  static_assert(sizeof(bool) == 1);
  if (static_cast<std::size_t>(values.size()) != count) throw std::invalid_argument("one value is needed for each cell");
  return {reinterpret_cast<const std::uint8_t*>(values.data()), count};
}

template <typename Value>
[[nodiscard]] pybind11::array_t<Value> NewCells(std::span<const Value> values) {
  return pybind11::array_t<Value>(static_cast<pybind11::ssize_t>(values.size()), values.data());
}
template <typename Value>
[[nodiscard]] pybind11::array_t<Value> NewCells(const std::vector<Value>& values) {
  return NewCells(std::span<const Value>(values));
}

// The bytes 0 and 1 as numpy's bool.
[[nodiscard]] inline pybind11::array_t<bool> NewMask(const std::vector<std::uint8_t>& mask) {
  pybind11::array_t<bool> flags(static_cast<pybind11::ssize_t>(mask.size()));
  bool* to = flags.mutable_data();
  for (std::size_t i = 0; i < mask.size(); ++i) to[i] = mask[i] != 0;
  return flags;
}

// Rows of `kWidth` numbers that lie one after the other in memory.
template <std::size_t kWidth, typename Value, typename Row>
[[nodiscard]] pybind11::array_t<Value> NewRows(std::span<const Row> rows) {
  static_assert(sizeof(Row) == kWidth * sizeof(Value));
  return pybind11::array_t<Value>({static_cast<pybind11::ssize_t>(rows.size()), static_cast<pybind11::ssize_t>(kWidth)},
                                  reinterpret_cast<const Value*>(rows.data()));
}

// The rows of an argument of the shape (n, kWidth).
template <std::size_t kWidth, typename Row, typename Value>
[[nodiscard]] std::span<const Row> RowsOf(const CellArray<Value>& values) {
  static_assert(sizeof(Row) == kWidth * sizeof(Value));
  if (values.size() == 0) return {};
  if (values.ndim() != 2 || values.shape(1) != static_cast<pybind11::ssize_t>(kWidth))
    throw std::invalid_argument("the rows need " + std::to_string(kWidth) + " numbers each");
  return {reinterpret_cast<const Row*>(values.data()), static_cast<std::size_t>(values.shape(0))};
}

}  // namespace aerodt::communication::python
