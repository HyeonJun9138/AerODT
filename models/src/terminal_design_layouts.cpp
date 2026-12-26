// The floors the program lays out itself: a small one of its own size, and the one that fits the storey of a deck.

#include <algorithm>
#include <cmath>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/models/terminal_design.hpp"

namespace aerodt::models {

using foundation::numeric::Degrees;
using foundation::numeric::Distance;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Radians;
using foundation::numeric::RoundToDigits;
using foundation::numeric::Sum;
using foundation::numeric::SumOf;
using foundation::records::Json;

namespace {

constexpr std::size_t kGatesPerLane = 4;  // as the map's fit-out: one screening lane per four gates, never fewer than two
constexpr double kStairS = 20.0;          // assumption: the stair or lift from the floor up to the deck
constexpr double kWallGapM = 0.05;

[[nodiscard]] TerminalDesign Floor(const Json& name, double width, double depth, const std::vector<Facility>& items,
                                   const std::vector<std::string>& stands, Json passengers = Json::Object()) {
  Json::List records;
  records.reserve(items.size());
  for (const Facility& item : items) records.push_back(item.ToRecord());
  return TerminalDesign::Validated(Json::Object({{"name", name},
                                                 {"floor", Json::Object({{"width_m", width}, {"depth_m", depth}})},
                                                 {"facilities", std::move(records)},
                                                 {"passengers", std::move(passengers)}}),
                                   stands);
}

[[nodiscard]] FloorPoint UnitVector(const FloorPoint& vector) {
  const double length = Hypot(vector[0], vector[1]);
  return length > 1e-9 ? FloorPoint{vector[0] / length, vector[1] / length} : FloorPoint{0.0, 1.0};
}

[[nodiscard]] FloorPoint Reversed(const FloorPoint& vector) { return {-vector[0], -vector[1]}; }

// How far to move something that does not fit: along its front, and ahead of it.
struct Nudge {
  double along{};
  double ahead{};
};
using Nudges = std::vector<Nudge>;
[[nodiscard]] Nudges NudgesOf(std::initializer_list<double> ahead, std::initializer_list<double> along) {
  Nudges nudges;
  for (const double b : ahead)
    for (const double a : along) nudges.push_back({a, b});
  return nudges;
}

// The floor under a deck as it fills: everything takes the first place that is clear, so the order is part of the answer.
class StoreyFloor {
 public:
  explicit StoreyFloor(const std::vector<FloorPoint>& outline) {
    FloorPoint low = outline.at(0);
    FloorPoint high = low;
    for (const FloorPoint& point : outline) {
      for (std::size_t axis = 0; axis < 2; ++axis) {
        low[axis] = MinOf(low[axis], point[axis]);
        high[axis] = MaxOf(high[axis], point[axis]);
      }
    }
    middle_ = {(low[0] + high[0]) / 2, (low[1] + high[1]) / 2};
    width_m = MinOf(kFloorLimitM, MaxOf(12.0, RoundToDigits(high[0] - low[0], 2)));
    depth_m = MinOf(kFloorLimitM, MaxOf(10.0, RoundToDigits(high[1] - low[1], 2)));
  }

  // A point of the deck's own metres on this floor, whose origin is its middle.
  [[nodiscard]] FloorPoint Local(const FloorPoint& point) const { return {point[0] - middle_[0], point[1] - middle_[1]}; }

  // Puts one facility at `point` facing `facing`, or at the first nudge that is clear.
  bool Place(FacilityKind kind, const char* prefix, const FloorPoint& point, const FloorPoint& facing,
             std::span<const Nudge> nudges, const std::optional<std::string>& stand = std::nullopt) {
    Facility candidate;
    candidate.kind = kind;
    candidate.stand = stand;
    candidate.heading_deg = RoundToDigits(FloorModulo(Degrees(std::atan2(facing[0], facing[1])), 360.0), 1);
    const FloorPoint across{facing[1], -facing[0]};
    for (const auto& [along, ahead] : nudges) {
      const double x = point[0] + across[0] * along + facing[0] * ahead;
      const double y = point[1] + across[1] * along + facing[1] * ahead;
      candidate.at = {RoundToDigits(x, 2), RoundToDigits(y, 2)};
      const FloorRectangle shape = candidate.Footprint();
      if (!Fits(shape)) continue;
      candidate.id = prefix + std::to_string(++numbers_[prefix]);
      items.push_back(std::move(candidate));
      shapes_.push_back(shape);
      return true;
    }
    return false;
  }

  double width_m{};
  double depth_m{};
  std::vector<Facility> items;

 private:
  [[nodiscard]] bool Fits(const FloorRectangle& shape) const {
    for (const auto& [x, y] : shape)
      if (!(std::abs(x) <= width_m / 2 - kWallGapM && std::abs(y) <= depth_m / 2 - kWallGapM)) return false;
    return std::none_of(shapes_.begin(), shapes_.end(),
                        [&](const FloorRectangle& other) { return FacilitiesOverlap(shape, other); });
  }

  FloorPoint middle_{};
  std::vector<FloorRectangle> shapes_;
  std::map<std::string, int> numbers_;  // how many of each prefix there are
};

template <typename Seats>
[[nodiscard]] FloorPoint MiddleOf(const Seats& seats) {
  const auto count = static_cast<double>(seats.size());
  return {SumOf(seats, [](const FloorPoint& seat) { return seat[0]; }) / count,
          SumOf(seats, [](const FloorPoint& seat) { return seat[1]; }) / count};
}

// The way in: the hall at the street core, its doors, check-in, ID and the screening lanes across its inner edge.
void FitEntry(StoreyFloor& floor, const EntryHall& hall, std::size_t stands, const Nudges& nudges) {
  const FloorPoint centre = floor.Local(hall.center_m);
  const auto [hall_w, hall_d] = hall.size_m;
  const FloorPoint inward = UnitVector(hall.facing_m);
  const FloorPoint outward = Reversed(inward);
  const FloorPoint along{-inward[1], inward[0]};
  const auto at = [&](double u, double v) {
    return FloorPoint{centre[0] + along[0] * u + inward[0] * v, centre[1] + along[1] * u + inward[1] * v};
  };
  const double door = -hall_d / 2 + 6.7;
  floor.Place(FacilityKind::kEntrance, "IN", at(-2.4, door), inward, nudges);
  floor.Place(FacilityKind::kExit, "OUT", at(2.6, door), inward, nudges);
  for (int k = 0; k < 3; ++k)
    floor.Place(FacilityKind::kKiosk, "K", at(-hall_w / 2 + 1.6 + 1.3 * k, door + 3.2), inward, nudges);
  const std::size_t lanes = std::max<std::size_t>(2, (stands + kGatesPerLane - 1) / kGatesPerLane);
  for (std::size_t k = 0; k < lanes; ++k) {
    constexpr double kPitch = 3.4;
    const double u = (static_cast<double>(k) - (static_cast<double>(lanes) - 1) / 2) * kPitch;
    floor.Place(FacilityKind::kSecurityLane, "SEC", at(u, hall_d / 2 - 2.6), outward, nudges);
    floor.Place(FacilityKind::kIdCheck, "ID", at(u, hall_d / 2 - 8.2), outward, nudges);
  }
  floor.Place(FacilityKind::kPlant, "P", at(-hall_w / 2 + 1.0, -hall_d / 2 + 1.0), inward, nudges);
  floor.Place(FacilityKind::kPlant, "P", at(hall_w / 2 - 1.0, -hall_d / 2 + 1.0), inward, nudges);
}

// A stand's gate at its own core, between the stair and the lounge seats that face it.
void FitGate(StoreyFloor& floor, const StoreyCore& core, const GateLounge* lounge, const Nudges& nudges) {
  static constexpr std::array<Nudge, 3> kAhead{{{0.0, 0.0}, {0.0, 0.6}, {0.0, 1.2}}};
  const FloorPoint here = floor.Local(core.center_m);
  const FloorPoint goal = lounge ? floor.Local(lounge->center_m) : FloorPoint{0.0, 0.0};
  const FloorPoint toward = UnitVector({goal[0] - here[0], goal[1] - here[1]});
  const double reach = Hypot(core.size_m[0], core.size_m[1]) / 2 + 0.75;
  for (const int turn : {0, 30, -30, 60, -60, 90, -90, 180}) {
    const double angle = Radians(turn);
    const FloorPoint facing{toward[0] * std::cos(angle) - toward[1] * std::sin(angle),
                            toward[0] * std::sin(angle) + toward[1] * std::cos(angle)};
    if (floor.Place(FacilityKind::kGate, "GATE", {here[0] + facing[0] * reach, here[1] + facing[1] * reach}, facing, kAhead,
                    core.gate))
      break;
  }
  if (!lounge) return;
  for (const LoungeSeatRow& row : lounge->rows)
    floor.Place(FacilityKind::kLoungeSeats, "LS", floor.Local(MiddleOf(row.seats_m)), UnitVector(row.facing_m),
                std::span(nudges).first(6));
}

// A shop, food and drink or the toilets where the fit-out set them against the walls.
void FitUnit(StoreyFloor& floor, const ConcourseUnit& unit, const Nudges& nudges) {
  const FloorPoint centre = floor.Local(unit.center_m);
  const FloorPoint facing = UnitVector(unit.facing_m);
  if (unit.kind == ConcourseUnitKind::kShop || unit.kind == ConcourseUnitKind::kMart) {
    floor.Place(FacilityKind::kShop, "SHOP", centre, facing, nudges);
    return;
  }
  if (unit.kind == ConcourseUnitKind::kToilet) {
    floor.Place(FacilityKind::kRestroom, "WC", centre, facing, nudges);
    return;
  }
  const double back = unit.size_m[1] / 2 - 1.1;
  floor.Place(FacilityKind::kCafeCounter, "CAFE", {centre[0] - facing[0] * back, centre[1] - facing[1] * back}, facing, nudges);
  const FloorPoint across{facing[1], -facing[0]};
  const int tables = unit.kind == ConcourseUnitKind::kRestaurant ? 4 : 2;
  for (int k = 0; k < tables; ++k) {
    const double u = (k % 2 - 0.5) * 3.2;
    const double v = 0.6 + (k / 2) * 2.4;
    floor.Place(FacilityKind::kTableSet, "T",
                {centre[0] + across[0] * u + facing[0] * v, centre[1] + across[1] * u + facing[1] * v}, facing,
                std::span(nudges).first(6));
  }
}

// A floor whose fit-out left something out still gets what a terminal cannot run without, in its middle.
void FitWhatIsMissing(StoreyFloor& floor, const std::vector<std::string>& stands) {
  struct Needed {
    FacilityKind kind;
    const char* prefix;
    FloorPoint facing;
  };
  static const Nudges kNudges = NudgesOf({0.0, 3.0, -3.0, 6.0}, {0.0, 3.0, -3.0, 6.0, -6.0, 9.0, -9.0});
  static const Nudges kGateNudges = NudgesOf({0.6, 2.4, 4.2, 6.0}, {0.0, 3.4, -3.4, 6.8, -6.8, 10.2, -10.2, 13.6, -13.6});
  const double half_d = floor.depth_m / 2;
  for (const auto& [kind, prefix, facing] : {Needed{FacilityKind::kEntrance, "IN", {0.0, 1.0}},
                                             {FacilityKind::kIdCheck, "ID", {0.0, -1.0}},
                                             {FacilityKind::kSecurityLane, "SEC", {0.0, -1.0}}}) {
    if (std::none_of(floor.items.begin(), floor.items.end(), [&](const Facility& item) { return item.kind == kind; }))
      floor.Place(kind, prefix, {0.0, -half_d / 2}, facing, kNudges);
  }
  std::vector<std::string> served;
  for (const Facility& item : floor.items)
    if (item.stand) served.push_back(*item.stand);
  for (const std::string& stand : stands)
    if (std::find(served.begin(), served.end(), stand) == served.end())
      floor.Place(FacilityKind::kGate, "GATE", {0.0, half_d / 2}, {0.0, -1.0}, kGateNudges, stand);
}

}  // namespace

TerminalDesign FitTerminal(const TerminalStorey& storey, const std::vector<std::string>& stands, const Json& name,
                           const std::map<std::string, FloorPoint>& stand_points) {
  static const Nudges kNudges = NudgesOf({0.0, 0.8, -0.8, 1.6, 2.4}, {0.0, 1.2, -1.2, 2.4, -2.4, 3.6, -3.6});
  StoreyFloor floor(storey.outline_m);
  const TerminalPlan* const plan = storey.plan ? &*storey.plan : nullptr;
  if (plan) FitEntry(floor, plan->entry, stands.size(), kNudges);
  if (plan && plan->board)
    floor.Place(FacilityKind::kInfoBoard, "FIDS", floor.Local(plan->board->center_m), UnitVector(plan->board->facing_m),
                kNudges);
  std::vector<double> walks;
  for (const StoreyCore& core : storey.cores) {
    if (std::find(stands.begin(), stands.end(), core.gate) == stands.end()) continue;
    const GateLounge* lounge = nullptr;
    if (plan)
      for (const GateLounge& other : plan->lounges)
        if (other.core == core.id) lounge = &other;
    FitGate(floor, core, lounge, kNudges);
    if (const auto stand = stand_points.find(core.gate); stand != stand_points.end() && core.deck_exit_m)
      walks.push_back(Distance(stand->second, *core.deck_exit_m));
  }
  if (plan) {
    for (const ConcourseUnit& unit : plan->units) FitUnit(floor, unit, kNudges);
    for (const ConcourseBench& bench : plan->rest)
      for (const LoungeSeatRow& row : bench.rows)
        floor.Place(FacilityKind::kLoungeSeats, "RS", floor.Local(MiddleOf(row.seats_m)), UnitVector(row.facing_m),
                    std::span(kNudges).first(3));
  }
  FitWhatIsMissing(floor, stands);
  Json passengers = Json::Object();
  if (!walks.empty()) {
    const double walk_s = kStairS + Sum(walks) / static_cast<double>(walks.size()) / kTerminalWalkMps;
    passengers.Set("deck_walk_s", RoundToDigits(MinOf(900.0, walk_s), 1));
  }
  return Floor(name, floor.width_m, floor.depth_m, floor.items, stands, std::move(passengers));
}

TerminalDesign TerminalFor(std::vector<std::string> stands, const Json& name) {
  if (stands.empty()) stands.emplace_back("G1");
  const auto gates = static_cast<int>(stands.size());
  const double width = MaxOf(48.0, 26.0 + 6.5 * gates);
  constexpr double kDepth = 30.0;
  const double w = width / 2;
  const double d = kDepth / 2;
  std::vector<Facility> items;
  const auto add = [&](FacilityKind kind, std::string id, double x, double y, double heading = 0.0) -> Facility& {
    Facility item;
    item.id = std::move(id);
    item.kind = kind;
    item.at = {RoundToDigits(x, 2), RoundToDigits(y, 2)};
    item.heading_deg = heading;
    return items.emplace_back(std::move(item));
  };
  // Landside: the way in and check-in.
  add(FacilityKind::kEntrance, "IN1", -w + 6.0, -d + 0.3);
  add(FacilityKind::kInfoBoard, "FIDS1", -w + 13.0, -d + 4.0, 270.0);
  for (int k = 0; k < 3; ++k) add(FacilityKind::kKiosk, "K" + std::to_string(k + 1), -w + 2.0 + 1.3 * k, -d + 6.5);
  add(FacilityKind::kPlant, "P1", -w + 1.2, -d + 1.2);
  // Food and drink, and a shop, along the north wall of the landside.
  add(FacilityKind::kCafeCounter, "CAFE1", -w + 4.0, d - 1.2, 180.0);
  int table = 0;
  for (const double y : {d - 5.5, d - 8.5})
    for (const double x : {-w + 2.5, -w + 5.5, -w + 8.5}) add(FacilityKind::kTableSet, "T" + std::to_string(++table), x, y);
  add(FacilityKind::kShop, "SHOP1", -w + 13.0, d - 2.0, 180.0);
  add(FacilityKind::kRestroom, "WC1", -w + 19.0, d - 2.5, 180.0);
  add(FacilityKind::kBin, "BIN1", -w + 10.5, d - 4.0);
  // Screening: one ID desk and one security lane, as the study's baseline, with a queue lane in front.
  const double middle = -w + 22.0;
  add(FacilityKind::kIdCheck, "ID1", middle, -d + 6.0, 270.0);
  add(FacilityKind::kSecurityLane, "SEC1", middle + 5.0, -d + 6.0, 270.0);
  for (int k = 0; k < 3; ++k) add(FacilityKind::kQueuePost, "Q" + std::to_string(k + 1), middle + 2.4 + 1.4 * k, -d + 4.6);
  add(FacilityKind::kPlant, "P2", middle + 2.5, -d + 11.0);
  // Airside: the lounge and a gate for each stand along the east and north walls.
  const double lounge_x = middle + 11.0;
  const int rows = std::max(2, (gates + 1) / 2 + 1);
  for (int r = 0; r < rows; ++r) {
    const double x = lounge_x + 4.0 * (r % 3);
    add(FacilityKind::kLoungeSeats, "LS" + std::to_string(2 * r + 1), x, -d + 9.0 + 4.0 * (r / 3));
    add(FacilityKind::kLoungeSeats, "LS" + std::to_string(2 * r + 2), x, -d + 11.0 + 4.0 * (r / 3), 180.0);
  }
  add(FacilityKind::kSofa, "SOFA1", lounge_x + 1.0, d - 9.0, 90.0);
  add(FacilityKind::kInfoBoard, "FIDS2", lounge_x + 6.0, d - 9.5, 180.0);
  const double span = (w - 2.0) - (lounge_x - 2.0);
  for (int k = 0; k < gates; ++k)
    add(FacilityKind::kGate, "GATE" + std::to_string(k + 1), lounge_x - 2.0 + span * (k + 0.5) / gates, d - 0.6, 180.0).stand =
        stands[static_cast<std::size_t>(k)];
  // Arrivals: from the gates down the east side to the exit on the south wall.
  add(FacilityKind::kExit, "OUT1", w - 4.0, -d + 0.3);
  add(FacilityKind::kPlant, "P3", w - 1.2, -d + 1.2);
  return Floor(name, width, kDepth, items, stands);
}

}  // namespace aerodt::models
