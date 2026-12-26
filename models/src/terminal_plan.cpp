#include "aerodt/models/terminal_plan.hpp"

#include <algorithm>
#include <cmath>
#include <initializer_list>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::models {
namespace {

using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Radians;
using foundation::numeric::RoundToDigits;
using foundation::numeric::SumOf;

// Retail. The frontage is a shop you walk past, the depth is one that reaches back to the wall without eating the
// concourse.
constexpr double kUnitFrontM = 9.0;
constexpr double kUnitDepthM = 10.0;
constexpr FloorPoint kUnitM{kUnitFrontM, kUnitDepthM};
constexpr FloorPoint kWideUnitM{kUnitFrontM * 1.6, kUnitDepthM};
// How many, as a function of how many gates there are. A 620 m perimeter would take fifty units at a commercial pitch,
// which is a shopping centre with a vertiport attached; this keeps it to a concourse with shops along it.
constexpr std::size_t kUnitsPerGate = 2;
constexpr std::size_t kUnitsMin = 4;
constexpr std::size_t kUnitsMax = 18;
constexpr std::array kUnitKinds{ConcourseUnitKind::kMart,      ConcourseUnitKind::kShop,       ConcourseUnitKind::kCafe,
                                ConcourseUnitKind::kShop,      ConcourseUnitKind::kRestaurant, ConcourseUnitKind::kShop,
                                ConcourseUnitKind::kToilet,    ConcourseUnitKind::kShop,       ConcourseUnitKind::kCafe,
                                ConcourseUnitKind::kRestaurant};

// The way in from the street lobby below: the core you arrive out of, and the hall it opens into, which is the only
// landside room on this floor.
constexpr FloorPoint kEntryCoreM{6.0, 6.0};
constexpr FloorPoint kEntryHallM{34.0, 20.0};

// Screening, across the far side of that hall. One lane per four gates, never fewer than two, because one lane is a
// queue rather than a checkpoint.
constexpr double kLanePitchM = 3.4;
constexpr std::size_t kGatesPerLane = 4;
constexpr std::size_t kLanesMin = 2;

// The seats of a lounge and of a bench.
constexpr double kSeatPitchM = 0.66;
constexpr double kRowPitchM = 2.3;
constexpr double kSeatDepthM = 0.60;
constexpr double kLoungeStandoffM = 1.4;
constexpr double kRowWidthM = static_cast<double>(kLoungeSeats) * kSeatPitchM;

// Concourse seating, on the floor's own grid. The pitch is what leaves a walkable concourse rather than a waiting room,
// and the count is capped so a 23,000 m2 floor does not become three hundred benches.
constexpr double kRestPitchM = 26.0;
constexpr double kRestSpreadM = 15.0;
constexpr std::size_t kRestPerGate = 2;
constexpr std::size_t kRestMin = 2;
constexpr std::size_t kRestMax = 16;

// The departures board, facing back at the hall you arrive in.
constexpr FloorPoint kBoardM{7.2, 2.6};

// Nothing is placed within this of a stair core or of anything already placed.
constexpr double kClearanceM = 1.2;
constexpr double kCoreClearM = 4.0;

// The unit vector of a direction; one without length counts as east.
[[nodiscard]] FloorPoint Unit(double east, double north) {
  const double length = Hypot(east, north);
  return length > 1e-9 ? FloorPoint{east / length, north / length} : FloorPoint{1.0, 0.0};
}

[[nodiscard]] FloorPoint Towards(const FloorPoint& from, const FloorPoint& to) {
  return Unit(to[0] - from[0], to[1] - from[1]);
}

[[nodiscard]] FloorPoint Across(const FloorPoint& along) { return {-along[1], along[0]}; }

[[nodiscard]] FloorPoint Rounded(const FloorPoint& point) { return {RoundToDigits(point[0], 3), RoundToDigits(point[1], 3)}; }

[[nodiscard]] FloorPoint RoundedDirection(double east, double north) {
  return {RoundToDigits(east, 6), RoundToDigits(north, 6)};
}

[[nodiscard]] FloorPoint MiddleOf(std::span<const FloorPoint> points) {
  const auto count = static_cast<double>(points.size());
  return {SumOf(points, [](const FloorPoint& point) { return point[0]; }) / count,
          SumOf(points, [](const FloorPoint& point) { return point[1]; }) / count};
}

// The corner after this one, round the ring.
[[nodiscard]] const FloorPoint& Next(std::span<const FloorPoint> ring, std::size_t index) {
  return ring[index + 1 < ring.size() ? index + 1 : 0];
}

[[nodiscard]] double WallLength(std::span<const FloorPoint> ring, std::size_t index) {
  const FloorPoint& next = Next(ring, index);
  return Hypot(ring[index][0] - next[0], ring[index][1] - next[1]);
}

// How many places a thing in a row of `count` is from the middle of the row.
[[nodiscard]] constexpr double FromMiddle(std::size_t place, std::size_t count) {
  return static_cast<double>(place) - static_cast<double>(count - 1) / 2;
}

// 1 for a ring that runs anticlockwise, -1 for the other way.
[[nodiscard]] double Winding(std::span<const FloorPoint> ring) {
  foundation::numeric::CompensatedSum area;
  for (std::size_t i = 0; i < ring.size(); ++i) {
    const FloorPoint& next = Next(ring, i);
    area.Add(ring[i][0] * next[1] - next[0] * ring[i][1]);
  }
  return area.Value() > 0 ? 1.0 : -1.0;
}

// The direction of a ring's longest wall.
[[nodiscard]] FloorPoint LongestWall(std::span<const FloorPoint> ring) {
  double best = 0.0;
  FloorPoint along{1.0, 0.0};
  for (std::size_t i = 0; i < ring.size(); ++i) {
    const double length = WallLength(ring, i);
    if (length > best) {
      best = length;
      along = Towards(ring[i], Next(ring, i));
    }
  }
  return along;
}

// A two-point run as a ring of that width, for something to walk into.
[[nodiscard]] FloorRectangle Thick(const FloorRun& run, double width_m) {
  const FloorPoint along = Towards(run[0], run[1]);
  const FloorPoint across{-along[1] * width_m / 2, along[0] * width_m / 2};
  return {Rounded({run[0][0] + across[0], run[0][1] + across[1]}), Rounded({run[1][0] + across[0], run[1][1] + across[1]}),
          Rounded({run[1][0] - across[0], run[1][1] - across[1]}), Rounded({run[0][0] - across[0], run[0][1] - across[1]})};
}

// The floor and what stands on it so far.
class FloorSpace {
 public:
  explicit FloorSpace(std::span<const FloorPoint> outline) : outline_(outline) {}

  void Take(const FloorRectangle& corners) { taken_.emplace_back(corners); }

  // Whether a rectangle fits here: on the floor, and clear of everything placed.
  [[nodiscard]] bool Fits(const FloorRectangle& corners, double gap_m = kClearanceM) const {
    if (!std::all_of(corners.begin(), corners.end(),
                     [this](const FloorPoint& corner) { return RingContains(outline_, corner); }))
      return false;
    const FloorFootprint wanted(corners);
    return std::none_of(taken_.begin(), taken_.end(), [&](const FloorFootprint& other) { return wanted.Meets(other, gap_m); });
  }

 private:
  std::span<const FloorPoint> outline_;
  std::vector<FloorFootprint> taken_;
};

struct Entrance {
  FloorPoint out{};   // from the building to the street
  FloorPoint wall{};  // the middle of the wall the doors are in
};

// The wall the street doors are in, as the base storey below already reads it.
//
// `vertiport_base.entranceOf` puts them in the middle of the design frame's south side, turned with the building. Taking
// the same side here means the way up arrives above the way in, rather than at the back of the building.
[[nodiscard]] Entrance EntranceOf(std::span<const FloorPoint> ring, double heading_deg) {
  const double angle = Radians(heading_deg);
  // Adding nothing makes a zero of a negative zero: a building turned nowhere faces (0, -1), not (-0, -1).
  const FloorPoint out{-std::sin(angle) + 0.0, -std::cos(angle) + 0.0};
  std::vector<double> reach;
  reach.reserve(ring.size());
  for (const FloorPoint& point : ring) reach.push_back(point[0] * out[0] + point[1] * out[1]);
  const double far = *std::max_element(reach.begin(), reach.end());
  std::vector<FloorPoint> front;
  for (std::size_t i = 0; i < ring.size(); ++i) {
    if (reach[i] >= far - 0.5) front.push_back(ring[i]);
  }
  const FloorPoint middle = MiddleOf(front);
  const double inside = far - (middle[0] * out[0] + middle[1] * out[1]);
  return {out, {middle[0] + out[0] * inside, middle[1] + out[1] * inside}};
}

// The hall you arrive in, and the core you arrive out of.
[[nodiscard]] std::optional<EntryHall> PlaceEntry(std::span<const FloorPoint> ring, const FloorSpace& space,
                                                  double heading_deg) {
  const auto [out, wall] = EntranceOf(ring, heading_deg);
  const FloorPoint inward{-out[0], -out[1]};
  const FloorPoint along{-out[1], out[0]};
  // Slid back from the wall, and along it, until the whole hall is on the floor and clear of the stairs. Both are
  // needed. The corners of a turned floor cut in, so a hall centred on the wall midpoint can have a corner outside it;
  // and the cores are scattered across the whole floor, so at the real 여의도 a stair stands twelve metres from the
  // middle of the front wall and every position straight back from it is taken.
  for (const FloorPoint& size : {kEntryHallM, FloorPoint{kEntryHallM[0] * 0.7, kEntryHallM[1] * 0.8}}) {
    for (const double slide : {0.0, 14.0, -14.0, 28.0, -28.0, 44.0, -44.0, 62.0, -62.0}) {
      for (const double step : {1.0, 4.0, 9.0, 16.0, 26.0}) {
        const double back = size[1] / 2 + step;
        const FloorPoint center{wall[0] + inward[0] * back + along[0] * slide, wall[1] + inward[1] * back + along[1] * slide};
        const FloorRectangle outline = FloorRectangleAt(center, along, size);
        if (!space.Fits(outline, 0.0)) continue;
        EntryHall hall;
        hall.center_m = Rounded(center);
        hall.outline_m = outline;
        hall.size_m = Rounded(size);
        const double to_core = hall.size_m[1] / 2 - kEntryCoreM[1] / 2 - 0.4;
        const FloorPoint core{hall.center_m[0] + out[0] * to_core, hall.center_m[1] + out[1] * to_core};
        hall.core_m = Rounded(core);
        hall.core_outline_m = FloorRectangleAt(core, along, kEntryCoreM);
        hall.facing_m = RoundedDirection(inward[0], inward[1]);
        return hall;
      }
    }
  }
  return std::nullopt;
}

// The screening lanes across the inner edge of the entry hall.
[[nodiscard]] HallScreening PlaceScreening(const EntryHall& hall, std::size_t gates) {
  const FloorPoint& inward = hall.facing_m;
  const FloorPoint along = Across(inward);
  const std::size_t lanes = std::max(kLanesMin, (gates + kGatesPerLane - 1) / kGatesPerLane);
  const double ahead = hall.size_m[1] / 2 - kScreeningLaneM[1] / 2 - 0.6;
  const FloorPoint seat{hall.center_m[0] + inward[0] * ahead, hall.center_m[1] + inward[1] * ahead};
  const auto on_line = [&](double offset) { return FloorPoint{seat[0] + along[0] * offset, seat[1] + along[1] * offset}; };
  HallScreening screening;
  for (std::size_t index = 0; index < lanes; ++index) {
    const FloorPoint middle = on_line(FromMiddle(index, lanes) * kLanePitchM);
    screening.lanes.push_back({"S" + std::to_string(index + 1), Rounded(middle),
                               FloorRectangleAt(middle, inward, {kScreeningLaneM[1], kScreeningLaneM[0]})});
  }
  // The wall the lanes are cut into: from the hall's edge to the first lane, between the lanes, and out to the other
  // edge. Nobody walks round a checkpoint that only exists where the machines are.
  const double half = hall.size_m[0] / 2;
  double start = -half;
  const auto wall_until = [&](double end) {
    if (!(end - start < 0.2)) screening.runs_m.push_back({Rounded(on_line(start)), Rounded(on_line(end))});
  };
  for (const ScreeningLane& lane : screening.lanes) {
    const double offset = (lane.center_m[0] - seat[0]) * along[0] + (lane.center_m[1] - seat[1]) * along[1];
    wall_until(offset - kScreeningLaneM[0] / 2);
    start = offset + kScreeningLaneM[0] / 2;
  }
  wall_until(half);
  screening.line_m = {Rounded(on_line(-half)), Rounded(on_line(half))};
  return screening;
}

// A row of seats side by side about its middle, everyone looking the same way.
[[nodiscard]] LoungeSeatRow SeatRowAt(const FloorPoint& middle, const FloorPoint& along, const FloorPoint& facing) {
  LoungeSeatRow row;
  row.outline_m = FloorRectangleAt(middle, along, {kRowWidthM, kSeatDepthM});
  for (std::size_t seat = 0; seat < kLoungeSeats; ++seat) {
    const double aside = FromMiddle(seat, kLoungeSeats) * kSeatPitchM;
    row.seats_m[seat] = Rounded({middle[0] + along[0] * aside, middle[1] + along[1] * aside});
  }
  row.facing_m = RoundedDirection(facing[0], facing[1]);
  return row;
}

struct LoungePlace {
  FloorPoint center{};
  FloorRectangle outline{};
  FloorPoint toward{};  // from the stair to the seats
  FloorPoint along{};
};

// Facing the middle of the floor first, so a passenger sits looking at the stair they will be called to. Where the cores
// cluster -- and at 여의도 two of them are twelve metres apart -- the near side is taken, so the lounge goes round its own
// core rather than not existing.
[[nodiscard]] std::optional<LoungePlace> FindLoungePlace(const FloorSpace& space, const TerminalCore& core,
                                                         const FloorPoint& middle) {
  constexpr double kDepthM = static_cast<double>(kLoungeRows - 1) * kRowPitchM + kSeatDepthM;
  const FloorPoint inland = Towards(core.center_m, middle);
  const double half = Hypot(core.size_m[0], core.size_m[1]) / 2;
  for (const double turn : {0.0, 45.0, -45.0, 90.0, -90.0, 135.0, -135.0, 180.0}) {
    const double angle = Radians(turn);
    const FloorPoint toward{inland[0] * std::cos(angle) - inland[1] * std::sin(angle),
                            inland[0] * std::sin(angle) + inland[1] * std::cos(angle)};
    const FloorPoint along = Across(toward);
    for (const double step : {0.0, 1.0, 2.0}) {
      const double back = half + kLoungeStandoffM + kDepthM / 2 + step * (kDepthM + 1.0);
      const FloorPoint center{core.center_m[0] + toward[0] * back, core.center_m[1] + toward[1] * back};
      const FloorRectangle outline = FloorRectangleAt(center, along, {kRowWidthM, kDepthM});
      if (space.Fits(outline)) return LoungePlace{center, outline, toward, along};
    }
  }
  return std::nullopt;
}

// The name of what belongs to a core: its own, with another letter in front ("T7" has the lounge "L7").
[[nodiscard]] std::string LoungeOf(const std::string& core) {
  std::size_t first = core.empty() ? 0 : 1;
  while (first < core.size() && (static_cast<unsigned char>(core[first]) & 0xC0) == 0x80) ++first;  // a letter of several bytes
  return "L" + core.substr(first);
}

// A block of seats at each core, facing the way up to its gate.
[[nodiscard]] std::vector<GateLounge> PlaceLounges(FloorSpace& space, std::span<const TerminalCore> cores,
                                                   const FloorPoint& middle) {
  std::vector<GateLounge> lounges;
  for (const TerminalCore& core : cores) {
    const std::optional<LoungePlace> place = FindLoungePlace(space, core, middle);
    if (!place) continue;
    const auto& [center, outline, toward, along] = *place;
    GateLounge lounge;
    for (std::size_t row = 0; row < kLoungeRows; ++row) {
      const double offset = FromMiddle(row, kLoungeRows) * kRowPitchM;
      const FloorPoint bench{center[0] + toward[0] * offset, center[1] + toward[1] * offset};
      // Everyone on a bench faces the stair, not each other.
      lounge.rows[row] = SeatRowAt(bench, along, {-toward[0], -toward[1]});
    }
    space.Take(outline);
    lounge.id = LoungeOf(core.id);
    lounge.gate = core.gate;
    lounge.core = core.id;
    lounge.center_m = Rounded(center);
    lounge.outline_m = outline;
    lounges.push_back(std::move(lounge));
  }
  return lounges;
}

// A floor's walls, one after the other.
class Perimeter {
 public:
  explicit Perimeter(std::span<const FloorPoint> ring) : ring_(ring), turn_(Winding(ring)) {
    lengths_.reserve(ring.size());
    for (std::size_t i = 0; i < ring.size(); ++i) lengths_.push_back(WallLength(ring, i));
    length_m_ = foundation::numeric::Sum(lengths_);
  }
  [[nodiscard]] double Length() const { return length_m_; }

  struct Spot {
    FloorPoint at{};
    FloorPoint along{};
    FloorPoint inward{};
  };
  // Where `walked` metres round the perimeter is, and which way the wall runs.
  [[nodiscard]] Spot After(double walked) const {
    double offset = FloorModulo(walked, length_m_);
    std::size_t edge = 0;
    while (edge + 1 < lengths_.size() && offset > lengths_[edge]) offset -= lengths_[edge++];
    const FloorPoint along = Towards(ring_[edge], Next(ring_, edge));
    return {
        {ring_[edge][0] + along[0] * offset, ring_[edge][1] + along[1] * offset}, along, {-along[1] * turn_, along[0] * turn_}};
  }

 private:
  std::span<const FloorPoint> ring_;
  double turn_;
  std::vector<double> lengths_;
  double length_m_{};
};

[[nodiscard]] const char* SignOf(ConcourseUnitKind kind) {
  switch (kind) {
    case ConcourseUnitKind::kMart: return "마트";
    case ConcourseUnitKind::kShop: return "상점";
    case ConcourseUnitKind::kCafe: return "카페";
    case ConcourseUnitKind::kRestaurant: return "식당";
    case ConcourseUnitKind::kToilet: return "화장실";
  }
  return "";
}

struct UnitPlace {
  FloorPoint center{};
  FloorRectangle outline{};
  FloorPoint inward{};
  FloorPoint size{};
};

[[nodiscard]] std::optional<UnitPlace> FindUnitPlace(const FloorSpace& space, const Perimeter& perimeter,
                                                     ConcourseUnitKind kind, double walked) {
  // A restaurant and a mart are rooms, not kiosks -- but a smaller one is still a restaurant, and a port with no place to
  // eat because the big footprint never fitted is worse than a modest one that did.
  const bool room = kind == ConcourseUnitKind::kMart || kind == ConcourseUnitKind::kRestaurant;
  for (const FloorPoint& size : {kWideUnitM, kUnitM}) {
    if (size == kWideUnitM && !room) continue;
    // Slide along the wall before giving up. A unit lands on a corner of a turned floor, or on the clear zone round a
    // stair, often enough that refusing it there loses a third of the concourse.
    for (const double slide : {0.0, 5.0, -5.0, 11.0, -11.0, 18.0, -18.0, 26.0, -26.0}) {
      const auto [wall, along, inward] = perimeter.After(walked + slide);
      for (const double depth : {size[1] / 2 + 0.3, size[1] / 2 + 2.2, size[1] / 2 + 5.5}) {
        const FloorPoint center{wall[0] + inward[0] * depth, wall[1] + inward[1] * depth};
        const FloorRectangle outline = FloorRectangleAt(center, along, size);
        if (space.Fits(outline)) return UnitPlace{center, outline, inward, size};
      }
    }
  }
  return std::nullopt;
}

// Shops, places to eat and the toilets, set back against the walls.
//
// Spaced evenly round the perimeter by walked distance rather than crammed along it: what makes a concourse read is
// passing a shop every so often, and a wall of frontage would leave no wall.
[[nodiscard]] std::vector<ConcourseUnit> PlaceUnits(std::span<const FloorPoint> ring, FloorSpace& space, std::size_t count) {
  const Perimeter perimeter(ring);
  std::vector<ConcourseUnit> units;
  if (!(perimeter.Length() > 0)) return units;
  for (std::size_t index = 0; index < count; ++index) {
    const ConcourseUnitKind kind = kUnitKinds[index % kUnitKinds.size()];
    const double walked = perimeter.Length() * (static_cast<double>(index) + 0.5) / static_cast<double>(count);
    const std::optional<UnitPlace> place = FindUnitPlace(space, perimeter, kind, walked);
    if (!place) continue;
    space.Take(place->outline);
    const std::string number = std::to_string(units.size() + 1);
    units.push_back({"U" + number, kind, std::string(SignOf(kind)) + " " + number, Rounded(place->center), place->outline,
                     Rounded(place->size), RoundedDirection(-place->inward[0], -place->inward[1])});
  }
  return units;
}

// Somewhere to sit that is not a gate lounge.
//
// A 23,000 m2 floor with eight small lounges round its edge is 180 m of nothing down the middle. These are the benches in
// the concourse itself, laid on the floor's own grid and placed only where there is already room -- so they fill the space
// that is left rather than deciding what is where.
[[nodiscard]] std::vector<ConcourseBench> PlaceBenches(std::span<const FloorPoint> ring, FloorSpace& space,
                                                       const FloorPoint& along, const FloorPoint& middle, std::size_t limit) {
  const FloorPoint across = Across(along);
  double reach = (ring[0][0] - middle[0]) * along[0] + (ring[0][1] - middle[1]) * along[1];
  for (const FloorPoint& point : ring)
    reach = MaxOf(reach, (point[0] - middle[0]) * along[0] + (point[1] - middle[1]) * along[1]);
  // From the middle outwards, a step each way in turn, until one is past the end of the floor.
  std::vector<double> steps{0.0};
  for (double step = 0.0; step < reach;) {
    step += kRestPitchM;
    steps.push_back(step);
    steps.push_back(-step);
  }
  std::vector<ConcourseBench> benches;
  for (const double down : steps) {
    for (const double side : {0.0, kRestSpreadM, -kRestSpreadM}) {
      if (benches.size() >= limit) return benches;
      const FloorPoint seat{middle[0] + along[0] * down + across[0] * side, middle[1] + along[1] * down + across[1] * side};
      // Back to back, because a bench people sit on from one side only is half a bench and twice the floor.
      const FloorRectangle pair = FloorRectangleAt(seat, along, {kRowWidthM, kSeatDepthM * 2 + 0.12});
      if (!space.Fits(pair, kClearanceM * 2)) continue;
      space.Take(pair);
      ConcourseBench bench;
      for (std::size_t back = 0; back < bench.rows.size(); ++back) {
        const FloorPoint facing = back == 0 ? across : FloorPoint{-across[0], -across[1]};
        const FloorPoint row{seat[0] + facing[0] * (kSeatDepthM + 0.06) / 2, seat[1] + facing[1] * (kSeatDepthM + 0.06) / 2};
        bench.rows[back] = SeatRowAt(row, along, facing);
      }
      bench.id = "R" + std::to_string(benches.size() + 1);
      bench.center_m = Rounded(seat);
      bench.outline_m = pair;
      benches.push_back(std::move(bench));
    }
  }
  return benches;
}

// The departures board, hung where somebody clearing screening looks up.
[[nodiscard]] std::optional<BoardPlace> PlaceBoard(const EntryHall& hall, FloorSpace& space) {
  const FloorPoint& inward = hall.facing_m;
  const double depth = hall.size_m[1];
  for (const double ahead : {depth / 2 + 7.0, depth / 2 + 12.0, depth / 2 + 18.0}) {
    const FloorPoint seat{hall.center_m[0] + inward[0] * ahead, hall.center_m[1] + inward[1] * ahead};
    const FloorRectangle outline = FloorRectangleAt(seat, Across(inward), {kBoardM[0], 0.5});
    if (!space.Fits(outline)) continue;
    space.Take(outline);
    // It reads back towards the way in, which is where a passenger is standing when they need it.
    return BoardPlace{Rounded(seat), outline, kBoardM, RoundedDirection(-inward[0], -inward[1])};
  }
  return std::nullopt;
}

[[nodiscard]] FloorRectangle ShaftOf(const TerminalCore& core, const FloorPoint& along, double margin_m) {
  const double side = MaxOf(core.size_m[0], core.size_m[1]) + margin_m;
  return FloorRectangleAt(core.center_m, along, {side, side});
}

}  // namespace

bool RingContains(std::span<const FloorPoint> ring, const FloorPoint& point) {
  const auto [x, y] = point;
  bool inside = false;
  for (std::size_t i = 0; i < ring.size(); ++i) {
    const auto [xi, yi] = ring[i];
    const auto [xj, yj] = ring[i == 0 ? ring.size() - 1 : i - 1];
    if ((yi > y) != (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

FloorRectangle FloorRectangleAt(const FloorPoint& center, const FloorPoint& along, const FloorPoint& size_m) {
  const FloorPoint across = Across(along);
  const FloorPoint half{size_m[0] / 2, size_m[1] / 2};
  const auto corner = [&](double sx, double sy) {
    return Rounded({center[0] + along[0] * sx * half[0] + across[0] * sy * half[1],
                    center[1] + along[1] * sx * half[0] + across[1] * sy * half[1]});
  };
  return {corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)};
}

FloorFootprint::FloorFootprint(const FloorRectangle& corners) : corners_(corners) {
  for (std::size_t i = 0; i < corners.size(); ++i) {
    const FloorPoint& here = corners[i];
    const FloorPoint& next = corners[(i + 1) % corners.size()];
    sides_[i] = Reach(Unit(-(next[1] - here[1]), next[0] - here[0]), corners);
  }
}

FloorFootprint::Side FloorFootprint::Reach(const FloorPoint& axis, const FloorRectangle& corners) {
  Side side{axis, axis[0] * corners[0][0] + axis[1] * corners[0][1], 0.0};
  side.high = side.low;
  for (std::size_t i = 1; i < corners.size(); ++i) {
    const double at = axis[0] * corners[i][0] + axis[1] * corners[i][1];
    side.low = MinOf(side.low, at);
    side.high = MaxOf(side.high, at);
  }
  return side;
}

bool FloorFootprint::SeparatedFrom(const FloorFootprint& other, double gap_m) const {
  return std::any_of(sides_.begin(), sides_.end(), [&](const Side& own) {
    const Side theirs = Reach(own.axis, other.corners_);
    return own.high + gap_m <= theirs.low || theirs.high + gap_m <= own.low;
  });
}

bool FloorFootprint::Meets(const FloorFootprint& other, double gap_m) const {
  return !SeparatedFrom(other, gap_m) && !other.SeparatedFrom(*this, gap_m);
}

std::optional<TerminalPlan> PlanTerminal(std::span<const FloorPoint> outline_m, std::span<const TerminalCore> cores,
                                         double heading_deg) {
  if (outline_m.size() < 3) return std::nullopt;
  const FloorPoint middle = MiddleOf(outline_m);
  const FloorPoint along = LongestWall(outline_m);
  // The cores are already standing, and they are kept clear of twice over. A shop is held well back, because the space
  // round a stair is where people queue; a lounge is not, because it belongs against the stair it serves -- holding it
  // back by the same margin is what made every gate lounge impossible, each one refused by its own core.
  FloorSpace beside_stairs(outline_m);
  FloorSpace clear_of_stairs(outline_m);
  for (const TerminalCore& core : cores) {
    beside_stairs.Take(ShaftOf(core, along, 0.8));
    clear_of_stairs.Take(ShaftOf(core, along, kCoreClearM));
  }
  const std::optional<EntryHall> hall = PlaceEntry(outline_m, clear_of_stairs, heading_deg);
  if (!hall) return std::nullopt;

  TerminalPlan plan;
  plan.entry = *hall;
  plan.security = PlaceScreening(*hall, cores.size());
  // Lounges first and against their own stairs; everything else then fits round what is already there, which is the
  // order a terminal is planned in.
  beside_stairs.Take(hall->outline_m);
  plan.lounges = PlaceLounges(beside_stairs, cores, middle);
  clear_of_stairs.Take(hall->outline_m);
  for (const GateLounge& lounge : plan.lounges) clear_of_stairs.Take(lounge.outline_m);
  plan.board = PlaceBoard(*hall, clear_of_stairs);
  plan.units = PlaceUnits(outline_m, clear_of_stairs, std::clamp(cores.size() * kUnitsPerGate, kUnitsMin, kUnitsMax));
  plan.rest =
      PlaceBenches(outline_m, clear_of_stairs, along, middle, std::clamp(cores.size() * kRestPerGate, kRestMin, kRestMax));
  plan.cores_reserved = cores.size();

  for (const ConcourseUnit& unit : plan.units) plan.blocks_m.push_back(unit.outline_m);
  for (const GateLounge& lounge : plan.lounges) {
    for (const LoungeSeatRow& row : lounge.rows) plan.blocks_m.push_back(row.outline_m);
  }
  for (const ConcourseBench& bench : plan.rest) {
    for (const LoungeSeatRow& row : bench.rows) plan.blocks_m.push_back(row.outline_m);
  }
  for (const FloorRun& run : plan.security.runs_m) plan.blocks_m.push_back(Thick(run, 0.34));
  plan.blocks_m.push_back(hall->core_outline_m);
  if (plan.board) plan.blocks_m.push_back(plan.board->outline_m);
  return plan;
}

}  // namespace aerodt::models
