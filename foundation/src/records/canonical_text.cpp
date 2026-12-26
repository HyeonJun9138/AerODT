#include "aerodt/foundation/records/canonical_text.hpp"

#include <algorithm>
#include <array>
#include <charconv>
#include <cmath>
#include <span>
#include <vector>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::foundation::records {
namespace {

void AppendReal(std::string& text, double value) {
  if (std::isfinite(value)) {
    numeric::AppendShortestText(text, value);
  } else {
    text += std::isnan(value) ? "NaN" : value < 0.0 ? "-Infinity" : "Infinity";
  }
}

void AppendRecord(std::string& text, const std::vector<Json::Member>& members) {
  std::array<const Json::Member*, 32> few{};  // enough for every row but the largest
  std::vector<const Json::Member*> many;
  if (members.size() > few.size()) many.resize(members.size());
  const auto order = many.empty() ? std::span(few).first(members.size()) : std::span(many);
  std::transform(members.begin(), members.end(), order.begin(), [](const Json::Member& member) { return &member; });
  std::sort(order.begin(), order.end(), [](const Json::Member* a, const Json::Member* b) { return a->first < b->first; });
  char before = '{';
  for (const Json::Member* member : order) {
    text += before;
    before = ',';
    AppendQuotedText(text, member->first, false);
    text += ':';
    AppendCanonicalText(text, member->second);
  }
  if (order.empty()) text += '{';
  text += '}';
}

}  // namespace

void AppendCanonicalText(std::string& text, const Json& value) {
  switch (value.kind()) {
    case Json::Kind::kNull: text += "null"; return;
    case Json::Kind::kBool: text += value.AsBool() ? "true" : "false"; return;
    case Json::Kind::kInteger: {
      std::array<char, 24> digits{};
      text.append(digits.data(), std::to_chars(digits.data(), digits.data() + digits.size(), value.AsInteger()).ptr);
      return;
    }
    case Json::Kind::kReal: AppendReal(text, value.AsReal()); return;
    case Json::Kind::kText: AppendQuotedText(text, value.AsText(), false); return;
    case Json::Kind::kList: {
      const Json::List& items = value.AsList();
      text += '[';
      for (std::size_t i = 0; i < items.size(); ++i) {
        if (i) text += ',';
        AppendCanonicalText(text, items[i]);
      }
      text += ']';
      return;
    }
    case Json::Kind::kRecord: AppendRecord(text, value.AsRecord().Members()); return;
  }
}

std::string CanonicalText(const Json& value) {
  std::string text;
  AppendCanonicalText(text, value);
  return text;
}

}  // namespace aerodt::foundation::records
