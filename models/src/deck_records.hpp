#pragma once

// Points and rings of a deck as they stand in its record: a point is a list of two numbers.

#include <array>
#include <cstddef>
#include <optional>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/passenger_boarding.hpp"
#include "aerodt/models/terminal_plan.hpp"

namespace aerodt::models::deck_records {

using foundation::records::Json;
using foundation::records::MissingField;

[[nodiscard]] inline Json Pair(double first, double second) {
  Json::List pair;
  pair.reserve(2);
  pair.emplace_back(first);
  pair.emplace_back(second);
  return pair;
}
[[nodiscard]] inline Json Of(const EastNorth& point) { return Pair(point.east_m, point.north_m); }
[[nodiscard]] inline Json Of(const FloorPoint& point) { return Pair(point[0], point[1]); }

template <typename Points>
[[nodiscard]] Json Each(const Points& points) {
  Json::List list;
  list.reserve(points.size());
  for (const auto& point : points) list.push_back(Of(point));
  return list;
}

inline void Read(EastNorth& point, const Json& stored) { point = {stored.At(0).AsReal(), stored.At(1).AsReal()}; }
inline void Read(FloorPoint& point, const Json& stored) { point = {stored.At(0).AsReal(), stored.At(1).AsReal()}; }

template <typename Point>
void Read(std::vector<Point>& points, const Json& stored) {
  points.clear();
  points.reserve(stored.Size());
  for (const Json& item : stored.AsList()) Read(points.emplace_back(), item);
}

template <typename Point, std::size_t kCount>
void Read(std::array<Point, kCount>& points, const Json& stored) {
  for (std::size_t i = 0; i < kCount; ++i) Read(points[i], stored.At(i));
}

template <typename Value>
[[nodiscard]] Value ValueAt(const Json& record, std::string_view name) {
  Value value;
  Read(value, record.At(name));
  return value;
}

// The items of the list `name`; none when there is no such list.
template <typename Item, typename Reader>
[[nodiscard]] std::vector<Item> ItemsOf(const Json& record, std::string_view name, Reader&& read) {
  std::vector<Item> items;
  const Json* const list = record.Find(name);
  if (!list || !list->Truthy()) return items;
  items.reserve(list->Size());
  for (const Json& stored : list->AsList()) items.push_back(read(stored));
  return items;
}

}  // namespace aerodt::models::deck_records
