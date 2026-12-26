#include "aerodt/foundation/records/loose_values.hpp"

#include <algorithm>
#include <charconv>
#include <cstddef>
#include <cstdint>
#include <limits>
#include <string>
#include <system_error>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/text/unicode_text.hpp"

namespace aerodt::foundation::records {
namespace {

[[nodiscard]] bool IsDigit(char letter) { return letter >= '0' && letter <= '9'; }

[[nodiscard]] bool SameWord(std::string_view text, std::string_view lower) {
  return text.size() == lower.size() && std::equal(text.begin(), text.end(), lower.begin(), [](char a, char b) {
           return (a >= 'A' && a <= 'Z' ? static_cast<char>(a - 'A' + 'a') : a) == b;
         });
}

// A number without its sign: digits with at most one point among them, then perhaps an exponent.
[[nodiscard]] std::optional<double> Magnitude(std::string_view text) {
  std::size_t at = 0;
  const auto digits = [&] {
    const std::size_t from = at;
    while (at < text.size() && IsDigit(text[at])) ++at;
    return text.substr(from, at - from);
  };
  const std::string_view whole = digits();
  std::string_view fraction;
  if (at < text.size() && text[at] == '.') {
    ++at;
    fraction = digits();
  }
  if (whole.empty() && fraction.empty()) return std::nullopt;
  bool negative_exponent = false;
  std::int64_t exponent = 0;
  if (at < text.size() && (text[at] == 'e' || text[at] == 'E')) {
    ++at;
    if (at < text.size() && (text[at] == '+' || text[at] == '-')) negative_exponent = text[at++] == '-';
    const std::string_view power = digits();
    if (power.empty()) return std::nullopt;
    for (const char digit : power) exponent = std::min<std::int64_t>(exponent * 10 + (digit - '0'), 1'000'000'000'000);
  }
  if (at != text.size()) return std::nullopt;
  double value = 0.0;
  const auto [end, code] = std::from_chars(text.data(), text.data() + text.size(), value);
  (void)end;
  if (code != std::errc::result_out_of_range) return value;
  // Out of range on which side: where the first digit that counts stands before or behind the point.
  const std::size_t leading = std::min(whole.find_first_not_of('0'), whole.size());
  const std::int64_t place = leading < whole.size() ? static_cast<std::int64_t>(whole.size() - leading)
                                                    : -static_cast<std::int64_t>(std::min(fraction.find_first_not_of('0'), fraction.size()));
  return place + (negative_exponent ? -exponent : exponent) > 0 ? std::numeric_limits<double>::infinity() : 0.0;
}

}  // namespace

std::optional<double> RealFromText(std::string_view text) {
  const auto number = foundation::text::NumberText(text);
  if (!number || number->empty()) return std::nullopt;
  std::string_view plain = *number;
  const bool negative = plain.front() == '-';
  if (negative || plain.front() == '+') plain.remove_prefix(1);
  std::optional<double> value;
  if (SameWord(plain, "inf") || SameWord(plain, "infinity")) {
    value = std::numeric_limits<double>::infinity();
  } else if (SameWord(plain, "nan")) {
    value = std::numeric_limits<double>::quiet_NaN();
  } else {
    value = Magnitude(plain);
  }
  if (value && negative) value = -*value;
  return value;
}

std::optional<double> LooseReal(const Json& value) {
  if (value.IsText()) return RealFromText(value.AsText());
  if (value.IsNumber() || value.IsBool()) return value.AsReal();
  return std::nullopt;
}

std::string LooseText(const Json& value) {
  // Inside a list or a record a text stands in quotes.
  const auto inside = [](const Json& item) { return item.IsText() ? text::Quoted(item.AsText()) : LooseText(item); };
  switch (value.kind()) {
    case Json::Kind::kNull: return "None";
    case Json::Kind::kBool: return value.AsBool() ? "True" : "False";
    case Json::Kind::kInteger: return std::to_string(value.AsInteger());
    case Json::Kind::kReal: return numeric::ShortestText(value.AsReal());
    case Json::Kind::kText: return value.AsText();
    case Json::Kind::kList: {
      std::string text = "[";
      for (const Json& item : value.AsList()) text += (text.size() > 1 ? ", " : "") + inside(item);
      return text + "]";
    }
    case Json::Kind::kRecord: {
      std::string text = "{";
      for (const auto& [name, item] : value.AsRecord().Members())
        text += (text.size() > 1 ? ", " : "") + text::Quoted(name) + ": " + inside(item);
      return text + "}";
    }
  }
  return {};
}

std::string LooseTextOf(const Json& record, std::string_view name) {
  const Json* const value = record.Find(name);
  return value && value->Truthy() ? LooseText(*value) : std::string();
}

}  // namespace aerodt::foundation::records
