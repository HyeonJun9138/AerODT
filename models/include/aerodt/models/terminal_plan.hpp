#pragma once

// What is on the terminal floor: the way in, screening, lounges, shops, board.
//
// The storey itself is derived with the vertiport's layout -- the deck's own outline set in, with the head house
// beside each charger as the way up. This is the fit-out of that floor, and it is derived the same way: from the
// outline, the cores that are already there, and the heading the building is turned to. No dimension of a vertiport
// is decided here.
//
// The plan follows from one fact about the geometry. The gates are spread across the deck, so the cores that reach
// them are spread across the floor -- at 여의도 they run from (-75, 31) to (39, -58) through the middle of a
// 182 x 128 m floor. A screening line drawn across the floor would therefore leave some gates on the landside of it,
// which is wrong. So screening is at the **way in**: you come up from the street lobby into an entry hall, go through
// the lanes there, and everything beyond is airside -- gates, shops, restaurants and all. That is also how a real
// terminal is arranged once its retail sits after security.
//
// Everything is given as explicit corner rings in local metres. A rectangle and a rotation is two things to get wrong
// and one of them is invisible; four corners are what gets drawn, what gets walked into, and what gets tested.

#include <array>
#include <cstddef>
#include <optional>
#include <span>
#include <string>
#include <vector>

#include "aerodt/foundation/records/json.hpp"

namespace aerodt::models {

// A place on the floor, or a direction or a size on it: east, north; metres in the deck's own frame.
using FloorPoint = std::array<double, 2>;
using FloorRectangle = std::array<FloorPoint, 4>;
using FloorRun = std::array<FloorPoint, 2>;

// A gate lounge. The aircraft seats four to six, so a lounge is small and that is honest to the vehicle rather than a
// terminal-sized hall nobody fills.
inline constexpr std::size_t kLoungeRows = 2;
inline constexpr std::size_t kLoungeSeats = 5;
// One screening lane: across it, along it.
inline constexpr FloorPoint kScreeningLaneM{1.7, 6.5};

// The stair and lift between the floor and one stand: what the fit-out has to know of it.
struct TerminalCore {
  std::string id;    // "T1"
  std::string gate;  // the stand it leads to
  FloorPoint center_m{};
  FloorPoint size_m{};

  [[nodiscard]] static TerminalCore FromRecord(const foundation::records::Json& record);
};

// The hall you arrive in, and the core you arrive out of.
struct EntryHall {
  FloorPoint center_m{};
  FloorRectangle outline_m{};
  FloorPoint size_m{};
  FloorPoint core_m{};
  FloorRectangle core_outline_m{};
  FloorPoint facing_m{};  // which way a person faces walking out of the hall into the terminal
};

struct ScreeningLane {
  std::string id;
  FloorPoint center_m{};
  FloorRectangle outline_m{};
};

// The screening across the inner edge of the entry hall.
struct HallScreening {
  std::vector<ScreeningLane> lanes;
  std::vector<FloorRun> runs_m;  // the wall the lanes are cut into, without the lanes
  FloorRun line_m{};             // from one edge of the hall to the other
};

struct LoungeSeatRow {
  FloorRectangle outline_m{};
  std::array<FloorPoint, kLoungeSeats> seats_m{};
  FloorPoint facing_m{};
};

struct GateLounge {
  static constexpr std::size_t kSeats = kLoungeRows * kLoungeSeats;

  std::string id;
  std::string gate;
  std::string core;
  FloorPoint center_m{};
  FloorRectangle outline_m{};
  std::array<LoungeSeatRow, kLoungeRows> rows{};
};

enum class ConcourseUnitKind { kMart, kShop, kCafe, kRestaurant, kToilet };
[[nodiscard]] const char* NameOf(ConcourseUnitKind kind);  // "mart"
inline constexpr std::array<ConcourseUnitKind, 5> kConcourseUnitKinds{
    ConcourseUnitKind::kMart, ConcourseUnitKind::kShop, ConcourseUnitKind::kCafe, ConcourseUnitKind::kRestaurant,
    ConcourseUnitKind::kToilet};

// A shop, a place to eat or the toilets, against a wall.
struct ConcourseUnit {
  std::string id;
  ConcourseUnitKind kind{ConcourseUnitKind::kShop};
  std::string name;  // as its sign reads: "상점 2"
  FloorPoint center_m{};
  FloorRectangle outline_m{};
  FloorPoint size_m{};
  FloorPoint facing_m{};  // the face people walk up to
};

// Where the departures board hangs.
struct BoardPlace {
  FloorPoint center_m{};
  FloorRectangle outline_m{};
  FloorPoint size_m{};
  FloorPoint facing_m{};
};

// Two rows of seats back to back in the concourse.
struct ConcourseBench {
  static constexpr std::size_t kSeats = kLoungeSeats * 2;

  std::string id;
  FloorPoint center_m{};
  FloorRectangle outline_m{};
  std::array<LoungeSeatRow, 2> rows{};
};

struct TerminalPlan {
  EntryHall entry;
  HallScreening security;
  std::vector<GateLounge> lounges;
  std::vector<ConcourseUnit> units;
  std::optional<BoardPlace> board;
  std::vector<ConcourseBench> rest;
  // Every ring on the floor a person cannot walk through. The cores are not here: they are the way between floors, and
  // a walker has to be able to step into one. The screening wall is, with the lanes left out of it, so the way through
  // is the way through.
  std::vector<FloorRectangle> blocks_m;
  std::size_t cores_reserved{};

  // As a layout was stored with it. A part that is missing throws MissingField.
  [[nodiscard]] static TerminalPlan FromRecord(const foundation::records::Json& record);
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// The fit-out of one terminal floor, or nothing when there is no room for one. Each thing takes the first place that
// fits, so the order things are tried in is part of the answer.
[[nodiscard]] std::optional<TerminalPlan> PlanTerminal(std::span<const FloorPoint> outline_m,
                                                       std::span<const TerminalCore> cores, double heading_deg);

// The geometry of the placement, for whoever checks or continues a floor.

// Whether a point lies in a ring, by crossing count.
[[nodiscard]] bool RingContains(std::span<const FloorPoint> ring, const FloorPoint& point);
// Four corners of a rectangle, to the millimetre: `size_m` is along and across.
[[nodiscard]] FloorRectangle FloorRectangleAt(const FloorPoint& center, const FloorPoint& along, const FloorPoint& size_m);

// A rectangle with its separating axes worked out once: a floor holds dozens, and each is asked again for every place
// that is tried.
class FloorFootprint {
 public:
  explicit FloorFootprint(const FloorRectangle& corners);
  // Whether the two meet, by separating axis, with a gap allowance.
  [[nodiscard]] bool Meets(const FloorFootprint& other, double gap_m = 0.0) const;

 private:
  struct Side {
    FloorPoint axis{};
    double low{};
    double high{};
  };
  [[nodiscard]] static Side Reach(const FloorPoint& axis, const FloorRectangle& corners);
  [[nodiscard]] bool SeparatedFrom(const FloorFootprint& other, double gap_m) const;

  FloorRectangle corners_;
  std::array<Side, 4> sides_{};
};

}  // namespace aerodt::models
