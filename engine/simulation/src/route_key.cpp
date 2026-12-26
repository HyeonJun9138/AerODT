#include "aerodt/engine/simulation/route_key.hpp"

#include <utility>

namespace aerodt::engine::simulation {

std::size_t MixedHash(std::size_t seed, std::size_t value) {
  return seed ^ (value + 0x9e3779b97f4a7c15ULL + (seed << 6) + (seed >> 2));
}

namespace {

std::size_t HashOf(const RouteKey::Value& value) {
  struct Hasher {
    std::size_t operator()(std::monostate) const { return 0; }
    std::size_t operator()(std::int64_t whole) const { return (*this)(static_cast<double>(whole)); }
    std::size_t operator()(double real) const { return MixedHash(1, std::hash<double>{}(real == 0. ? 0. : real)); }
    std::size_t operator()(const std::string& text) const { return MixedHash(2, std::hash<std::string>{}(text)); }
    std::size_t operator()(const RouteKey::Parts& parts) const {
      std::size_t seed = 3;
      for (const auto& part : parts) seed = MixedHash(seed, part.Hash());
      return seed;
    }
  };
  return std::visit(Hasher{}, value);
}

const RouteKey::Value& Nothing() {
  static const RouteKey::Value nothing;
  return nothing;
}

}  // namespace

RouteKey::RouteKey(Value value) : value_(std::make_shared<const Value>(std::move(value))), hash_(HashOf(*value_)) {}
RouteKey::RouteKey(std::string value) : RouteKey(Value(std::move(value))) {}
RouteKey::RouteKey(std::string_view value) : RouteKey(Value(std::string(value))) {}
RouteKey::RouteKey(const char* value) : RouteKey(Value(std::string(value))) {}
RouteKey::RouteKey(std::int64_t value) : RouteKey(Value(value)) {}
RouteKey::RouteKey(int value) : RouteKey(Value(static_cast<std::int64_t>(value))) {}
RouteKey::RouteKey(double value) : RouteKey(Value(value)) {}
RouteKey RouteKey::Of(Parts parts) { return RouteKey(Value(std::move(parts))); }

const RouteKey::Value& RouteKey::value() const { return value_ ? *value_ : Nothing(); }

bool operator==(const RouteKey& a, const RouteKey& b) {
  if (a.value_ == b.value_) return true;
  if (a.hash_ != b.hash_) return false;
  const auto& left = a.value();
  const auto& right = b.value();
  if (left.index() == right.index()) return left == right;
  const auto real = [](const RouteKey::Value& value) -> const double* { return std::get_if<double>(&value); };
  const auto whole = [](const RouteKey::Value& value) -> const std::int64_t* { return std::get_if<std::int64_t>(&value); };
  if (real(left) && whole(right)) return *real(left) == static_cast<double>(*whole(right));
  if (whole(left) && real(right)) return static_cast<double>(*whole(left)) == *real(right);
  return false;
}

}  // namespace aerodt::engine::simulation
