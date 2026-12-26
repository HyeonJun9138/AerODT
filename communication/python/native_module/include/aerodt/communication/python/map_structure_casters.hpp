#pragma once

// The structures of a deck (`site.describe()["structures"]`) and the shape of a group of cells, as the perception has them.

#include <pybind11/pybind11.h>

#include <string>
#include <vector>

#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/intelligence/prediction/landing_assist/deck_objects.hpp"

namespace aerodt::communication::python {

[[nodiscard]] inline std::vector<intelligence::prediction::landing_assist::MapStructure> MapStructuresOf(
    const pybind11::handle& records) {
  static const Key kKind("kind"), kX("x"), kY("y"), kYaw("yaw_deg"), kBase("base_z"), kSize("size");
  const auto or_zero = [](const pybind11::object& value) { return value ? Real(value) : 0.0; };
  std::vector<intelligence::prediction::landing_assist::MapStructure> structures;
  for (const pybind11::handle record : records) {
    auto& item = structures.emplace_back();
    const std::vector<double> size = Reals(Field(record, kSize));
    item.is_box = Field(record, kKind).cast<std::string>() == "box";
    if (size.size() < (item.is_box ? 3U : 2U)) throw pybind11::index_error("a structure needs its sizes");
    item.x = Real(Field(record, kX));
    item.y = Real(Field(record, kY));
    item.yaw_deg = or_zero(FieldIf(record, kYaw));
    item.base_z_m = or_zero(FieldIf(record, kBase));
    if (item.is_box) {
      item.length_m = size[0];
      item.width_m = size[1];
      item.height_m = size[2];
    } else {
      item.radius_m = size[0];
      item.height_m = size[1];
    }
  }
  return structures;
}

[[nodiscard]] inline pybind11::dict ToDict(const intelligence::prediction::landing_assist::GroupShape& shape) {
  using namespace pybind11::literals;
  return pybind11::dict("x"_a = shape.x, "y"_a = shape.y, "yaw_deg"_a = shape.yaw_deg, "length_m"_a = shape.length_m,
                        "width_m"_a = shape.width_m, "height_m"_a = shape.height_m, "cells"_a = shape.cells,
                        "remembered"_a = shape.remembered, "near_known_m"_a = shape.near_known_m);
}

}  // namespace aerodt::communication::python
