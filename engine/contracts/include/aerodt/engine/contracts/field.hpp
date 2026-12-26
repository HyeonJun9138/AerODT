#pragma once

// How a contract lists its fields.
//
// A contract (live.hpp, prediction.hpp, actuator_observation.hpp, sensor_estimation.hpp) is a plain struct with the
// fields of the Python dataclass of the same name. Its `Fields()` names every member once, in the order of the
// dataclass. The JSON text of the live stream, the conversion from and to Python, and the test that both languages have
// the same fields all walk that one list, so a new field is written in two places: the dataclass and the struct.

#include <memory>
#include <optional>
#include <string_view>
#include <tuple>
#include <utility>

#include "aerodt/foundation/records/number.hpp"

namespace aerodt::engine::contracts {

using foundation::records::Number;
using foundation::records::Numbers;

template <typename Contract, typename Value>
struct Field {
  std::string_view name;
  Value Contract::*member;
};
template <typename Contract, typename Value>
Field(const char*, Value Contract::*) -> Field<Contract, Value>;

template <typename Type>
concept ListsFields = requires { Type::Fields(); };

// Calls `visit(field)` for every field of the contract, in order.
template <ListsFields Contract, typename Visitor>
constexpr void ForEachField(Visitor&& visit) {
  std::apply([&visit](const auto&... field) { (visit(field), ...); }, Contract::Fields());
}

// A part of a record that can be missing, used like std::optional. The records of the twin are copied at every step
// while most of their parts stay what they were, and the sky holds many thousand satellites that have none of them:
// copies share the part, which nobody can change.
template <typename Value>
class SharedPart {
 public:
  SharedPart() = default;
  SharedPart(std::nullopt_t) {}
  SharedPart(Value value) : value_(std::make_shared<const Value>(std::move(value))) {}

  [[nodiscard]] bool has_value() const { return value_ != nullptr; }
  explicit operator bool() const { return has_value(); }
  const Value& operator*() const { return *value_; }
  const Value* operator->() const { return value_.get(); }

  friend bool operator==(const SharedPart& a, const SharedPart& b) {
    return a.value_ == b.value_ || (a.value_ && b.value_ && *a.value_ == *b.value_);
  }

 private:
  std::shared_ptr<const Value> value_;
};

}  // namespace aerodt::engine::contracts
