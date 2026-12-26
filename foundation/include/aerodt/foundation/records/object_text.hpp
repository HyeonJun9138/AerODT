#pragma once

// A JSON object written member by member, straight as text.
//
// A cockpit sends its state to the browser and into the log twenty times a second. Its structs write themselves with this,
// without a tree of values in between; what stays the same from one message to the next is kept as finished text.
//
//   return ObjectText().Add("time_s", time_s).Add("label", label).AddText("walk", walk.text).Finish();
//
// The text is that of Json::Dump({.ascii_only = false, .compact = true}), which Python writes as
// json.dumps(record, ensure_ascii=False, separators=(",", ":")).

#include <concepts>
#include <cstddef>
#include <string>
#include <string_view>
#include <type_traits>
#include <utility>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/number.hpp"

namespace aerodt::foundation::records {

// "0.5", "1e-05", "NaN", "-Infinity".
void AppendRealText(std::string& text, double value);

// A number keeps its kind, an empty optional is null, and anything else that can be walked through is a list.
template <typename Value>
void AppendValueText(std::string& text, const Value& value) {
  if constexpr (std::is_same_v<Value, bool>) {
    text += value ? "true" : "false";
  } else if constexpr (std::is_integral_v<Value>) {
    text += std::to_string(value);
  } else if constexpr (std::is_floating_point_v<Value>) {
    AppendRealText(text, value);
  } else if constexpr (std::is_same_v<Value, Number>) {
    if (value.IsWhole()) {
      AppendValueText(text, value.Whole());
    } else {
      AppendRealText(text, value.Real());
    }
  } else if constexpr (std::is_same_v<Value, Json>) {
    text += value.Dump({.ascii_only = false, .compact = true});
  } else if constexpr (std::convertible_to<const Value&, std::string_view>) {
    AppendQuotedText(text, value, false);
  } else if constexpr (requires { value.has_value(); }) {
    if (value) {
      AppendValueText(text, *value);
    } else {
      text += "null";
    }
  } else {
    text += '[';
    bool first = true;
    for (const auto& item : value) {
      if (!first) text += ',';
      first = false;
      AppendValueText(text, item);
    }
    text += ']';
  }
}

class ObjectText {
 public:
  template <typename Value>
  ObjectText& Add(std::string_view name, const Value& value) {
    Name(name);
    AppendValueText(text_, value);
    return *this;
  }
  // A value that is JSON already.
  ObjectText& AddText(std::string_view name, std::string_view json) {
    Name(name);
    text_ += json;
    return *this;
  }
  // The object. Nothing can be added afterwards.
  [[nodiscard]] std::string Finish() {
    text_ += '}';
    return std::move(text_);
  }

 private:
  void Name(std::string_view name) {
    if (text_.size() > 1) text_ += ',';
    AppendQuotedText(text_, name, false);
    text_ += ':';
  }

  std::string text_{"{"};
};

}  // namespace aerodt::foundation::records
