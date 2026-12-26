#pragma once

// What the checks of the vertiport studio find in a deck or a passenger floor.

#include <string>
#include <vector>

#include "aerodt/foundation/records/json.hpp"

namespace aerodt::models {

// An error means that what was drawn cannot be operated, so the analysis refuses it.
struct DesignFinding {
  bool is_error{};
  const char* code{};
  std::string message;  // for the designer, in Korean
  std::vector<std::string> ids;

  // {level: "error" or "warning", code, message, ids}
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

}  // namespace aerodt::models
