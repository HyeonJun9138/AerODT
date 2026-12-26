#pragma once

// Numbers that somebody sent for a named field: taken when they are what the field asks for, refused with the words the person
// is shown otherwise. Both throw std::invalid_argument with "field: reason".

#include <optional>
#include <string>
#include <string_view>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/number.hpp"

namespace aerodt::foundation::records {

// A number of a program: no text, no switch, no NaN. The bounds are shown short: "20 and 5000", "0.01 and 1000".
[[nodiscard]] double CheckedReal(const Json& given, const std::string& field, double low, double high);

// The number under `key` of a form, which may have been typed as a text. Nothing when it was left out or left empty. The bounds
// are shown as they are kept: a whole number as "90", another as "5000.0".
[[nodiscard]] std::optional<double> FormReal(const Json& form, std::string_view key, Number low, Number high);

}  // namespace aerodt::foundation::records
