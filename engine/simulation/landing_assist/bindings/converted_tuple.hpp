#pragma once

#include <cstddef>
#include <utility>

#include "aerodt/communication/python/binding.hpp"

namespace aerodt::engine::simulation::landing_assist {

// A Python tuple of what `convert` makes of each item.
template <typename Items, typename Convert>
[[nodiscard]] py::tuple TupleOf(const Items& items, Convert&& convert) {
  py::tuple converted(items.size());
  for (std::size_t i = 0; i < items.size(); ++i) converted[i] = convert(items[i]);
  return converted;
}

}  // namespace aerodt::engine::simulation::landing_assist
