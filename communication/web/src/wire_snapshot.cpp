#include "aerodt/communication/web/wire_snapshot.hpp"

#include <algorithm>
#include <charconv>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <stdexcept>
#include <system_error>
#include <tuple>
#include <type_traits>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::communication::web {
namespace {

namespace contracts = engine::contracts;
using contracts::ListsFields;
using contracts::Number;
using contracts::Numbers;
using contracts::SharedPart;
using contracts::TwinEntity;
using foundation::records::AppendQuotedText;

void Append(std::string& text, bool value) { text += value ? "true" : "false"; }
void Append(std::string& text, std::int64_t value) {
  std::array<char, 24> buffer{};
  text.append(buffer.data(), std::to_chars(buffer.data(), buffer.data() + buffer.size(), value).ptr);
}
void Append(std::string& text, const Number& value) {
  if (value.IsWhole()) {
    Append(text, value.Whole());
  } else {
    AppendReal(text, value.Real());
  }
}
void Append(std::string& text, const std::string& value) { AppendQuotedText(text, value, false); }

// Declared first: the parts of a record are records themselves.
template <typename Value>
void Append(std::string& text, const std::optional<Value>& value);
template <typename Value>
void Append(std::string& text, const SharedPart<Value>& value);
template <std::size_t kCount>
void Append(std::string& text, const Numbers<kCount>& value);
template <typename Value>
void Append(std::string& text, const std::vector<Value>& value);
template <ListsFields Contract>
void Append(std::string& text, const Contract& contract);

// `"name":`, after a comma unless the object has just been opened.
void AppendName(std::string& text, std::string_view name) {
  if (text.back() != '{') text += ',';
  text += '"';
  text += name;
  text += "\":";
}

template <typename Value>
void Append(std::string& text, const std::optional<Value>& value) {
  if (value) {
    Append(text, *value);
  } else {
    text += "null";
  }
}

template <typename Value>
void Append(std::string& text, const SharedPart<Value>& value) {
  if (value) {
    Append(text, *value);
  } else {
    text += "null";
  }
}

template <typename Values, typename Writer>
void AppendList(std::string& text, const Values& values, Writer&& write) {
  text += '[';
  bool first = true;
  for (const auto& value : values) {
    if (!first) text += ',';
    first = false;
    write(value);
  }
  text += ']';
}

template <std::size_t kCount>
void Append(std::string& text, const Numbers<kCount>& value) {
  AppendList(text, value, [&](const Number& number) { Append(text, number); });
}

template <typename Value>
void Append(std::string& text, const std::vector<Value>& value) {
  AppendList(text, value, [&](const Value& item) { Append(text, item); });
}

template <ListsFields Contract>
void Append(std::string& text, const Contract& contract) {
  text += '{';
  contracts::ForEachField<Contract>([&](const auto& field) {
    const auto& value = contract.*(field.member);
    // The filter's own memory (`estimation_state`) stays inside the program.
    if constexpr (!std::is_same_v<decltype(value), const SharedPart<contracts::SensorPosterior>&>) {
      AppendName(text, field.name);
      Append(text, value);
    }
  });
  text += '}';
}

// ---- the compact form ----

void AppendRoundedNumber(std::string& text, const Number& value, int decimals) {
  if (value.IsWhole()) {
    Append(text, value.Whole());
  } else {
    AppendRounded(text, value.Real(), decimals);
  }
}

template <std::size_t kCount>
void AppendRoundedNumber(std::string& text, const Numbers<kCount>& value, int decimals) {
  AppendList(text, value, [&](const Number& number) { AppendRoundedNumber(text, number, decimals); });
}

template <typename Value>
void AppendRoundedNumber(std::string& text, const std::optional<Value>& value, int decimals) {
  if (value) {
    AppendRoundedNumber(text, *value, decimals);
  } else {
    text += "null";
  }
}

// The place of a field in TwinEntity::Fields(). A compact field the entity does not have does not compile.
consteval std::size_t PlaceOf(std::string_view name) {
  std::size_t place = 0;
  std::size_t found = static_cast<std::size_t>(-1);
  std::apply([&](const auto&... field) { ((field.name == name ? void(found = place++) : void(place++)), ...); },
             TwinEntity::Fields());
  return found;
}

template <std::size_t... kText, std::size_t... kNumber>
void AppendCompact(std::string& text, const TwinEntity& entity, std::index_sequence<kText...>,
                   std::index_sequence<kNumber...>) {
  constexpr auto kFields = TwinEntity::Fields();
  text += '{';
  const auto append_text = [&](const auto& field) {
    AppendName(text, field.name);
    Append(text, entity.*(field.member));
  };
  (append_text(std::get<PlaceOf(kCompactText[kText])>(kFields)), ...);
  const auto append_number = [&]<std::size_t kAt>(std::integral_constant<std::size_t, kAt>) {
    constexpr CompactNumber kNumberField = kCompactNumbers[kAt];
    constexpr auto kField = std::get<PlaceOf(kNumberField.name)>(kFields);
    AppendName(text, kField.name);
    if constexpr (kNumberField.decimals == CompactNumber::kAsItIs) {
      Append(text, entity.*(kField.member));
    } else {
      AppendRoundedNumber(text, entity.*(kField.member), kNumberField.decimals);
    }
  };
  (append_number(std::integral_constant<std::size_t, kNumber>{}), ...);
  text += '}';
}

}  // namespace

void AppendReal(std::string& text, double value) {
  if (!std::isfinite(value)) {
    throw std::invalid_argument("Out of range float values are not JSON compliant: " +
                                foundation::numeric::ShortestText(value));
  }
  foundation::numeric::AppendShortestText(text, value);
}

void AppendRounded(std::string& text, double value, int decimals) {
  // With at most 15 digits the rounded decimal text is also the shortest text of the rounded number, and the text of a
  // number from a thousandth up has no exponent: write it as it comes, without the zeros at its end.
  if (std::isfinite(value) && std::fabs(value) >= 1e-3) {
    std::array<char, 32> buffer{};
    const auto [end, code] =
        std::to_chars(buffer.data(), buffer.data() + buffer.size(), value, std::chars_format::fixed, decimals);
    const std::ptrdiff_t digits = end - buffer.data() - (value < 0 ? 2 : 1);  // without the point and the sign
    if (code == std::errc{} && digits <= 15) {
      const char* last = end;
      while (last[-1] == '0' && last[-2] != '.') --last;
      text.append(buffer.data(), static_cast<std::size_t>(last - buffer.data()));
      return;
    }
  }
  AppendReal(text, std::isfinite(value) ? foundation::numeric::RoundToDigits(value, decimals) : value);
}

std::string EncodeEntities(std::span<const TwinEntity> entities, std::span<const std::string> compact_kinds) {
  std::string text;
  text.reserve(2 + entities.size() * 1500);
  AppendList(text, entities, [&](const TwinEntity& entity) {
    if (std::find(compact_kinds.begin(), compact_kinds.end(), entity.kind) != compact_kinds.end()) {
      AppendCompact(text, entity, std::make_index_sequence<kCompactText.size()>{},
                    std::make_index_sequence<kCompactNumbers.size()>{});
    } else {
      Append(text, entity);
    }
  });
  return text;
}

std::string EncodeSnapshot(const contracts::Snapshot& snapshot, const StreamOptions& options) {
  return EncodeSnapshot(snapshot, EncodeEntities(snapshot.entities, options.compact_kinds), options);
}

std::string EncodeSnapshot(const contracts::Snapshot& snapshot, std::string_view entities, const StreamOptions& options) {
  std::string text;
  text.reserve(entities.size() + 1024);
  text += '{';
  contracts::ForEachField<contracts::Snapshot>([&](const auto& field) {
    const auto& value = snapshot.*(field.member);
    AppendName(text, field.name);
    if constexpr (std::is_same_v<decltype(value), const std::vector<TwinEntity>&>) {
      text += entities;
    } else {
      Append(text, value);
    }
  });
  AppendName(text, "capabilities");
  Append(text, options.capabilities);
  if (options.clock_rate) {
    AppendName(text, "clock_rate");
    Append(text, *options.clock_rate);
  }
  if (!options.detail.IsNull()) {
    AppendName(text, "detail");
    text += options.detail.Dump({.ascii_only = false, .compact = true, .allow_nan = false});
  }
  text += '}';
  return text;
}

}  // namespace aerodt::communication::web
