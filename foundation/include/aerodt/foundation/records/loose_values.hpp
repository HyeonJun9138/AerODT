#pragma once

// Values from outside that nobody promised the kind of: a number written as text, a switch where a number belongs.
//
// The reference reads such a value with float(value), and what that accepts is wider than JSON: "12.5", " 1e3 ", "1_000", ".5",
// "-inf" in any case, digits of every script; true is 1 and false is 0. A reader that refuses in its own words asks here first.

#include <optional>
#include <string>
#include <string_view>

#include "aerodt/foundation/records/json.hpp"

namespace aerodt::foundation::records {

// Nothing where `float()` raises ValueError or TypeError. A number too large for a double is infinite, one too small is
// zero.
[[nodiscard]] std::optional<double> RealFromText(std::string_view text);
[[nodiscard]] std::optional<double> LooseReal(const Json& value);

// The value as a text, where a name belongs: a text as it is, 5 as "5", true as "True", a list as "[1, 'a']"
// (Python's str(value)).
[[nodiscard]] std::string LooseText(const Json& value);
// `str(record.get(name) or "")`: empty for a member that is missing, null, false, zero or empty.
[[nodiscard]] std::string LooseTextOf(const Json& record, std::string_view name);

}  // namespace aerodt::foundation::records
