// The fit-out of a terminal floor as the record that is stored with a deck and drawn by the browser.

#include <algorithm>
#include <array>
#include <cstddef>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/terminal_plan.hpp"

namespace aerodt::models {
namespace {

using foundation::records::Json;

[[nodiscard]] Json Of(const FloorPoint& point) {
  Json::List pair;
  pair.reserve(2);
  pair.emplace_back(point[0]);
  pair.emplace_back(point[1]);
  return pair;
}

template <std::size_t kCorners>
[[nodiscard]] Json Of(const std::array<FloorPoint, kCorners>& points) {
  Json::List list;
  list.reserve(kCorners);
  for (const FloorPoint& point : points) list.push_back(Of(point));
  return list;
}

// Everything on the floor as a record of its own, keys in the order they are stored in.
[[nodiscard]] Json Of(const EntryHall& hall) {
  Json::Record record;
  record.Append("center_m", Of(hall.center_m));
  record.Append("outline_m", Of(hall.outline_m));
  record.Append("size_m", Of(hall.size_m));
  record.Append("core_m", Of(hall.core_m));
  record.Append("core_outline_m", Of(hall.core_outline_m));
  record.Append("facing_m", Of(hall.facing_m));
  return record;
}

[[nodiscard]] Json Of(const ScreeningLane& lane) {
  Json::Record record;
  record.Append("id", lane.id);
  record.Append("center_m", Of(lane.center_m));
  record.Append("outline_m", Of(lane.outline_m));
  return record;
}

[[nodiscard]] Json Of(const LoungeSeatRow& row) {
  Json::Record record;
  record.Append("outline_m", Of(row.outline_m));
  record.Append("seats_m", Of(row.seats_m));
  record.Append("facing_m", Of(row.facing_m));
  return record;
}

[[nodiscard]] Json Of(const ConcourseUnit& unit) {
  Json::Record record;
  record.Append("id", unit.id);
  record.Append("kind", NameOf(unit.kind));
  record.Append("name", unit.name);
  record.Append("center_m", Of(unit.center_m));
  record.Append("outline_m", Of(unit.outline_m));
  record.Append("size_m", Of(unit.size_m));
  record.Append("facing_m", Of(unit.facing_m));
  return record;
}

[[nodiscard]] Json Of(const BoardPlace& board) {
  Json::Record record;
  record.Append("center_m", Of(board.center_m));
  record.Append("outline_m", Of(board.outline_m));
  record.Append("size_m", Of(board.size_m));
  record.Append("facing_m", Of(board.facing_m));
  return record;
}

[[nodiscard]] Json Of(const GateLounge& lounge);
[[nodiscard]] Json Of(const ConcourseBench& bench);

template <typename Things>
[[nodiscard]] Json Each(const Things& things) {
  Json::List records;
  records.reserve(things.size());
  for (const auto& thing : things) records.push_back(Of(thing));
  return records;
}

[[nodiscard]] Json Of(const GateLounge& lounge) {
  Json::Record record;
  record.Append("id", lounge.id);
  record.Append("gate", lounge.gate);
  record.Append("core", lounge.core);
  record.Append("center_m", Of(lounge.center_m));
  record.Append("outline_m", Of(lounge.outline_m));
  record.Append("rows", Each(lounge.rows));
  record.Append("seats", GateLounge::kSeats);
  return record;
}

[[nodiscard]] Json Of(const ConcourseBench& bench) {
  Json::Record record;
  record.Append("id", bench.id);
  record.Append("center_m", Of(bench.center_m));
  record.Append("outline_m", Of(bench.outline_m));
  record.Append("rows", Each(bench.rows));
  record.Append("seats", ConcourseBench::kSeats);
  return record;
}

[[nodiscard]] Json Of(const HallScreening& security) {
  Json::Record record;
  record.Append("lanes", Each(security.lanes));
  record.Append("runs_m", Each(security.runs_m));
  record.Append("line_m", Of(security.line_m));
  return record;
}

[[nodiscard]] FloorPoint PointFrom(const Json& point) { return {point.At(0).AsReal(), point.At(1).AsReal()}; }

// Named before the lists of them, which are read by these.
void Read(LoungeSeatRow& row, const Json& stored);
void Read(ScreeningLane& lane, const Json& stored);
void Read(GateLounge& lounge, const Json& stored);
void Read(ConcourseUnit& unit, const Json& stored);
void Read(ConcourseBench& bench, const Json& stored);

void Read(FloorPoint& point, const Json& stored) { point = PointFrom(stored); }
template <typename Item, std::size_t kCount>
void Read(std::array<Item, kCount>& items, const Json& stored) {
  for (std::size_t i = 0; i < kCount; ++i) Read(items[i], stored.At(i));
}
template <typename Item>
void Read(std::vector<Item>& items, const Json& stored) {
  items.reserve(stored.Size());
  for (const Json& item : stored.AsList()) Read(items.emplace_back(), item);
}

void Read(LoungeSeatRow& row, const Json& stored) {
  Read(row.outline_m, stored.At("outline_m"));
  Read(row.seats_m, stored.At("seats_m"));
  Read(row.facing_m, stored.At("facing_m"));
}

void Read(ScreeningLane& lane, const Json& stored) {
  lane.id = stored.At("id").AsText();
  Read(lane.center_m, stored.At("center_m"));
  Read(lane.outline_m, stored.At("outline_m"));
}

void Read(GateLounge& lounge, const Json& stored) {
  lounge.id = stored.At("id").AsText();
  lounge.gate = stored.At("gate").AsText();
  lounge.core = stored.At("core").AsText();
  Read(lounge.center_m, stored.At("center_m"));
  Read(lounge.outline_m, stored.At("outline_m"));
  Read(lounge.rows, stored.At("rows"));
}

void Read(ConcourseUnit& unit, const Json& stored) {
  unit.id = stored.At("id").AsText();
  const std::string& name = stored.At("kind").AsText();
  const auto kind = std::find_if(kConcourseUnitKinds.begin(), kConcourseUnitKinds.end(),
                                 [&](ConcourseUnitKind known) { return NameOf(known) == name; });
  if (kind == kConcourseUnitKinds.end())
    throw foundation::records::RecordError("kind: '" + name + "' is no unit of a concourse");
  unit.kind = *kind;
  unit.name = stored.At("name").AsText();
  Read(unit.center_m, stored.At("center_m"));
  Read(unit.outline_m, stored.At("outline_m"));
  Read(unit.size_m, stored.At("size_m"));
  Read(unit.facing_m, stored.At("facing_m"));
}

void Read(ConcourseBench& bench, const Json& stored) {
  bench.id = stored.At("id").AsText();
  Read(bench.center_m, stored.At("center_m"));
  Read(bench.outline_m, stored.At("outline_m"));
  Read(bench.rows, stored.At("rows"));
}

void Read(BoardPlace& board, const Json& stored) {
  Read(board.center_m, stored.At("center_m"));
  Read(board.outline_m, stored.At("outline_m"));
  Read(board.size_m, stored.At("size_m"));
  Read(board.facing_m, stored.At("facing_m"));
}

void Read(EntryHall& hall, const Json& stored) {
  Read(hall.center_m, stored.At("center_m"));
  Read(hall.outline_m, stored.At("outline_m"));
  Read(hall.size_m, stored.At("size_m"));
  Read(hall.core_m, stored.At("core_m"));
  Read(hall.core_outline_m, stored.At("core_outline_m"));
  Read(hall.facing_m, stored.At("facing_m"));
}

}  // namespace

TerminalCore TerminalCore::FromRecord(const Json& record) {
  TerminalCore core;
  core.center_m = PointFrom(record.At("center_m"));
  core.size_m = PointFrom(record.At("size_m"));
  core.id = record.At("id").AsText();
  core.gate = record.At("gate").AsText();
  return core;
}

TerminalPlan TerminalPlan::FromRecord(const Json& record) {
  TerminalPlan plan;
  Read(plan.entry, record.At("entry"));
  const Json& security = record.At("security");
  Read(plan.security.lanes, security.At("lanes"));
  Read(plan.security.runs_m, security.At("runs_m"));
  Read(plan.security.line_m, security.At("line_m"));
  Read(plan.lounges, record.At("lounges"));
  Read(plan.units, record.At("units"));
  if (const Json& board = record.At("board"); !board.IsNull()) Read(plan.board.emplace(), board);
  Read(plan.rest, record.At("rest"));
  Read(plan.blocks_m, record.At("blocks_m"));
  plan.cores_reserved = static_cast<std::size_t>(record.At("cores_reserved").AsInteger());
  return plan;
}

const char* NameOf(ConcourseUnitKind kind) {
  switch (kind) {
    case ConcourseUnitKind::kMart: return "mart";
    case ConcourseUnitKind::kShop: return "shop";
    case ConcourseUnitKind::kCafe: return "cafe";
    case ConcourseUnitKind::kRestaurant: return "restaurant";
    case ConcourseUnitKind::kToilet: return "toilet";
  }
  return "";
}

Json TerminalPlan::ToRecord() const {
  Json::Record record;
  record.Append("entry", Of(entry));
  record.Append("security", Of(security));
  record.Append("lounges", Each(lounges));
  record.Append("units", Each(units));
  record.Append("board", board ? Of(*board) : Json());
  record.Append("rest", Each(rest));
  record.Append("blocks_m", Each(blocks_m));
  record.Append("cores_reserved", cores_reserved);
  record.Append("note", "Derived terminal fit-out; representative, not a surveyed design.");
  return record;
}

}  // namespace aerodt::models
