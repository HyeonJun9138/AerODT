#pragma once

// How the parts of a drawn network are read: each reader names the field that is wrong.

#include <optional>
#include <string>
#include <unordered_set>
#include <utility>

#include "aerodt/foundation/records/field_checks.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/text/refusal.hpp"
#include "aerodt/foundation/text/unicode_text.hpp"

namespace aerodt::models::route_design_fields {

using foundation::records::Json;
using Names = std::unordered_set<std::string>;

inline constexpr std::size_t kIdLimit = 40;
inline constexpr std::size_t kNameLimit = 80;

[[noreturn]] inline void Refuse(std::string reason) { throw foundation::text::Refusal(std::move(reason)); }

[[nodiscard]] inline bool IsGiven(const Json* value) { return value && !value->IsNull(); }

[[nodiscard]] inline double RealOf(const Json* given, const std::string& field, double low, double high,
                                   std::optional<double> otherwise = std::nullopt) {
  if (IsGiven(given)) return foundation::records::CheckedReal(*given, field, low, high);
  if (!otherwise) Refuse(field + ": required");
  return *otherwise;
}

[[nodiscard]] inline std::string TextOf(const Json* given, const std::string& field, std::size_t limit,
                                        std::optional<std::string> otherwise = std::nullopt) {
  if (!IsGiven(given) && otherwise) return *std::move(otherwise);
  if (given && given->IsText()) {
    const std::string_view text = foundation::text::Stripped(given->AsText());
    if (!text.empty() && foundation::text::CharacterCount(text) <= limit) return std::string(text);
  }
  Refuse(field + ": 1-" + std::to_string(limit) + " characters expected");
}

[[nodiscard]] inline std::string IdentifierOf(const Json* given, const std::string& field, Names& seen) {
  const bool fits = given && given->IsText() && !given->AsText().empty() &&
                    foundation::text::CharacterCount(given->AsText()) <= kIdLimit &&
                    given->AsText().find(':') == std::string::npos &&
                    foundation::text::Stripped(given->AsText()).size() == given->AsText().size();
  if (!fits) Refuse(field + ": 1-40 characters without ':' expected");
  if (!seen.insert(given->AsText()).second) Refuse(field + ": '" + given->AsText() + "' is used twice");
  return given->AsText();
}

// The list of objects under `key`; nothing at all is an empty one.
[[nodiscard]] inline const Json::List& ItemsOf(const Json& raw, const char* key, const std::string& field, std::size_t limit) {
  static const Json::List kNone;
  const Json* const given = raw.Find(key);
  if (!IsGiven(given)) return kNone;
  bool objects = given->IsList();
  if (objects)
    for (const Json& item : given->AsList()) objects = objects && item.IsRecord();
  if (!objects) Refuse(field + ": list of objects expected");
  if (given->Size() > limit) Refuse(field + ": at most " + std::to_string(limit) + " items");
  return given->AsList();
}

}  // namespace aerodt::models::route_design_fields
