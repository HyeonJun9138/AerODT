#pragma once

// What tells one route from another: texts, numbers and nested keys, compared by value.
//
// The engine makes a key of everything that shapes a route (both ends, pads, stands, corridor, aircraft, load) and derives
// others from it: `RouteKey::Of({key, "psu-bay", slot})`. Equal keys mean the same place in a cache. A key is shared, not
// copied, and knows its hash.

#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

namespace aerodt::engine::simulation {

[[nodiscard]] std::size_t MixedHash(std::size_t seed, std::size_t value);

class RouteKey {
 public:
  using Parts = std::vector<RouteKey>;
  using Value = std::variant<std::monostate, std::int64_t, double, std::string, Parts>;

  RouteKey() = default;  // nothing (None)
  RouteKey(std::string value);
  RouteKey(std::string_view value);
  RouteKey(const char* value);
  RouteKey(std::int64_t value);
  RouteKey(int value);
  RouteKey(double value);
  [[nodiscard]] static RouteKey Of(Parts parts);

  [[nodiscard]] const Value& value() const;
  [[nodiscard]] std::size_t Hash() const { return hash_; }
  // A whole number equals the same real number, as it does in Python.
  friend bool operator==(const RouteKey& a, const RouteKey& b);

 private:
  explicit RouteKey(Value value);
  std::shared_ptr<const Value> value_;
  std::size_t hash_{0};
};

}  // namespace aerodt::engine::simulation

template <>
struct std::hash<aerodt::engine::simulation::RouteKey> {
  std::size_t operator()(const aerodt::engine::simulation::RouteKey& key) const noexcept { return key.Hash(); }
};
