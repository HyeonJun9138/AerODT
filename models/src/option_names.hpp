#pragma once
// The ids of the options a design may choose from, for a refusal: "row, column, double".

#include <string>

namespace aerodt::models {

template <typename Options>
[[nodiscard]] std::string NamesOf(const Options& options) {
  std::string names;
  for (const auto& option : options) {
    if (!names.empty()) names += ", ";
    names += option.id;
  }
  return names;
}

}  // namespace aerodt::models
