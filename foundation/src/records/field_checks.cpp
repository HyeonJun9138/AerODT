#include "aerodt/foundation/records/field_checks.hpp"

#include <cmath>
#include <stdexcept>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/loose_values.hpp"

namespace aerodt::foundation::records {

double CheckedReal(const Json& given, const std::string& field, double low, double high) {
  if (!given.IsNumber() || !std::isfinite(given.AsReal())) throw std::invalid_argument(field + ": number expected");
  const double value = given.AsReal();
  if (!(low <= value && value <= high))
    throw std::invalid_argument(field + ": must be between " + numeric::GeneralText(low) + " and " +
                                numeric::GeneralText(high));
  return value;
}

std::optional<double> FormReal(const Json& form, std::string_view key, Number low, Number high) {
  const Json* const given = form.Find(key);
  if (!given || given->IsNull() || (given->IsText() && given->AsText().empty())) return std::nullopt;
  const std::optional<double> value = LooseReal(*given);
  if (!value) throw std::invalid_argument(std::string(key) + ": number expected");
  const auto text = [](const Number& bound) {
    return bound.IsWhole() ? std::to_string(bound.Whole()) : numeric::ShortestText(bound.Real());
  };
  if (!std::isfinite(*value) || !(low <= *value && *value <= high))
    throw std::invalid_argument(std::string(key) + ": must be between " + text(low) + " and " + text(high));
  return value;
}

}  // namespace aerodt::foundation::records
