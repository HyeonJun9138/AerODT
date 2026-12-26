#pragma once

// The passenger floor of a vertiport as it is drawn in the studio: what stands on it, how long each thing takes, and how the
// passengers use it.
//
// The vertiport studio draws a deck (vertiport_design.hpp). This is the floor the passengers of that deck walk through on their
// way to an aircraft and back out of one: the entrance, check-in kiosks, food and drink, shops, ID check, security, the lounge
// and the gates that lead up to the stands. It is drawn the same way (facilities placed one by one in local metres) and it is
// simulated by terminal_flow.hpp.
//
// Coordinates: the floor is a rectangle centred on the origin, x east and y north, and a facility's `heading_deg` is where its
// front looks (0 = north, clockwise). Its size comes from its kind and is the size of the model that is drawn for it, so what
// is drawn is what is walked around.
//
// The defaults for how passengers behave are the assumptions of the vertiport operation study this tool grew from (KSAS 2024
// autumn conference, Table 2): 100 % mobile booking, 10 % use a self check-in kiosk, arrival N(30, 15) minutes before boarding,
// food and drink N(15, 15) minutes, ID check 23.8 s, security 9.8 s, and the flow arrival, food and drink, ID check, security,
// lounge, boarding. Everything else is marked as an assumption where it is defined.

#include <array>
#include <cstddef>
#include <map>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/design_finding.hpp"
#include "aerodt/models/generated_layout.hpp"
#include "aerodt/models/terminal_plan.hpp"

namespace aerodt::models {

inline constexpr std::size_t kMaxFacilities = 400;
inline constexpr double kFloorLimitM = 300.0;  // the longest side of a floor
inline constexpr std::string_view kDefaultTerminalName = "터미널";
inline constexpr double kTerminalWalkMps = 1.15;  // the walking speed of the deck's boarding walks (passenger_boarding.hpp)
// Where people stay a while, each is taken to have the footprint of what stands there plus this much round it, unless a floor
// area is given.
inline constexpr double kRoomAroundM = 2.0;
inline constexpr double kQueueSpacingM = 0.75;

// ------------------------------------------------------------------------------------------- the facilities

enum class FacilityKind {
  kEntrance,
  kExit,
  kKiosk,
  kIdCheck,
  kSecurityLane,
  kCafeCounter,
  kTableSet,
  kShop,
  kRestroom,
  kLoungeSeats,
  kSofa,
  kGate,
  kInfoBoard,
  kQueuePost,
  kPlant,
  kBin,
};
inline constexpr std::size_t kFacilityKinds = 16;

enum class FacilityRole {
  kSource,  // where people come in
  kSink,    // and leave
  kServer,  // a queue and a service
  kDwell,   // people stay a while (seats or standing room)
  kSeats,   // places to sit, counted into the nearest dwell area
  kGate,    // boarding and the way down from the deck
  kDecor,   // nothing but what it looks like
};

// A part of the floor a congestion figure is given for, in the order the departure flow meets them.
enum class TerminalArea { kCheckIn, kFood, kShop, kRestroom, kIdCheck, kSecurity, kLounge, kArrivals };
inline constexpr std::size_t kTerminalAreas = 8;
struct TerminalAreaName {
  std::string_view id;
  std::string_view label;
};
[[nodiscard]] const TerminalAreaName& NameOf(TerminalArea area);

// A length of time or an amount as the study gives it.
struct Spread {
  double mean{};
  double deviation{};
};

// A seat in the facility's own frame, and which way it faces there.
struct FacilitySeat {
  FloorPoint at{};
  double heading_deg{};
};

// What every facility of a kind shares. Its size and its places are those of the facility models
// (models/visual_assets/procedural/terminal_furniture, manifest.json): the floor that is simulated is the floor that is drawn.
// Places are in the facility's own frame: x to the right of its front, z out of its front.
struct FacilitySpec {
  FacilityKind kind{};
  std::string_view id;
  std::string_view label;
  FloorPoint size_m{};  // across the front, front to back
  double height_m{};
  FacilityRole role{FacilityRole::kDecor};
  std::optional<FloorPoint> service;  // where the person it serves stands
  std::optional<FloorPoint> queue;    // which way its queue grows
  std::optional<TerminalArea> area;
  std::optional<Spread> service_s;
  std::optional<bool> staffed;
  std::optional<FloorPoint> through;  // where one comes out on the other side
  std::optional<int> standing;        // how many find standing room
  std::optional<int> servers;         // unless one
  std::optional<FloorPoint> staff;    // where the person who works there stands
  std::span<const FacilitySeat> seats;
};
[[nodiscard]] const std::array<FacilitySpec, kFacilityKinds>& FacilitySpecs();
[[nodiscard]] const FacilitySpec& SpecOf(FacilityKind kind);
[[nodiscard]] const char* NameOf(FacilityRole role);  // "server"

struct Facility {
  std::string id;
  FacilityKind kind{};
  FloorPoint at{};
  double heading_deg{};
  std::optional<Spread> service_s;
  std::optional<int> servers;
  std::optional<int> standing;
  std::optional<std::string> stand;  // of a gate: the stand it leads to

  [[nodiscard]] const FacilitySpec& Spec() const { return SpecOf(kind); }
  // A place in the facility's own frame on the floor.
  [[nodiscard]] FloorPoint OnFloor(const FloorPoint& local) const;
  [[nodiscard]] FloorRectangle Footprint() const;
  // Where the person it serves stands. Throws std::invalid_argument for a kind that serves nobody.
  [[nodiscard]] FloorPoint ServicePoint() const;
  // Where the index-th person waiting for it stands (0 is the one being served next).
  [[nodiscard]] FloorPoint QueueSlot(std::size_t index, double spacing_m = kQueueSpacingM) const;

  [[nodiscard]] static Facility FromRecord(const foundation::records::Json& record);
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// ------------------------------------------------------------------------------------------------ the floor

// Whether food and shops come before the screening (the study's flow) or after it (an airport's).
enum class ScreeningOrder { kAfterAmenities, kBeforeAmenities };

struct PassengerHabits {
  Spread arrive_before_min{30.0, 15.0};  // study: N(30, 15) min before boarding
  double kiosk_share{0.10};              // study
  double fnb_share{1.0};                 // the study's flow sends everyone through food and drink...
  Spread fnb_min{15.0, 15.0};            // ...for N(15, 15) min (a draw at or below zero is a pass-by)
  double shop_share{0.25};               // assumption, as the next four
  Spread shop_min{8.0, 5.0};
  double restroom_share{0.20};
  Spread restroom_min{4.0, 2.0};
  double arrival_restroom_share{0.10};  // arriving passengers on their way out
  double boarding_call_min{10.0};       // assumption: the gate calls a flight this long before it boards
  ScreeningOrder screening{ScreeningOrder::kAfterAmenities};
  double walk_mps{kTerminalWalkMps};
  double deck_walk_s{60.0};  // assumption: from the gate's lift to the stand, on the deck
};

// All assumptions, in won.
struct TerminalEconomics {
  double fnb_spend{9000.0};
  double shop_buy_share{0.6};
  double shop_spend{18000.0};
  double staff_per_hour{25000.0};
  double kiosk_per_hour{1500.0};
  double satisfied_wait_min{3.0};  // a queue shorter than this costs no satisfaction
};

struct CongestionMeasure {
  std::array<double, 3> weights{0.1, 0.5, 0.4};  // study, Fig. 2: users, waiting time, occupancy
  double very_congested{0.7};                    // study
  double space_per_person_m2{4.7};               // what the study's Tables 3 and 4 imply (21.3 people at 0.82 of 120 m2)
  double bin_s{60.0};
};

struct TerminalDesign {
  std::string name{kDefaultTerminalName};
  double width_m{48.0};
  double depth_m{30.0};
  std::vector<Facility> facilities;
  PassengerHabits passengers;
  TerminalEconomics economics;
  CongestionMeasure congestion;

  // What somebody drew, with its defaults filled in. `stands` are the deck's stand ids a gate may serve; without them any may
  // be named. Throws std::invalid_argument("field: reason").
  [[nodiscard]] static TerminalDesign Validated(const foundation::records::Json& raw,
                                                const std::optional<std::vector<std::string>>& stands = std::nullopt);
  // A terminal that was validated before.
  [[nodiscard]] static TerminalDesign FromRecord(const foundation::records::Json& record);
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// Whether two footprints overlap; touching is not counted.
[[nodiscard]] bool FacilitiesOverlap(const FloorRectangle& a, const FloorRectangle& b);

// What a designer should look at.
[[nodiscard]] std::vector<DesignFinding> CheckTerminal(const TerminalDesign& terminal,
                                                       std::span<const std::string> stands = {});

// A small, complete terminal for a deck with these stands, laid out along the study's flow from the entrance (south-west)
// through check-in, food and drink, ID check and security to the lounge and gates (east), with the arrivals walk back to an
// exit on the south side.
[[nodiscard]] TerminalDesign TerminalFor(
    std::vector<std::string> stands, const foundation::records::Json& name = foundation::records::Json(kDefaultTerminalName));

// The passenger floor of a deck's terminal storey, whose floor is the storey's own rectangle.
//
// TerminalFor lays out a small floor of its own size. A deck already says what its terminal is: the storey under it is the
// deck's outline set in, with a stair core at every stand, and its fit-out (terminal_plan.hpp) puts the entry hall and
// screening at the way in, a lounge at each core, shops, food and toilets along the walls and benches in the concourse. This
// turns that fit-out into facilities, so the passengers that are simulated walk the floor the 3D draws under the deck, at its
// size and in its shape.
//
// `stands` are the deck's stand ids; every one gets a gate at its own core, so a passenger is called to the stair under the
// aircraft they board. `stand_points` (on the deck, by stand) sets how long the walk from the top of that stair to the aircraft
// is. Anything the fit-out could not place is left out rather than forced onto something else.
[[nodiscard]] TerminalDesign FitTerminal(
    const TerminalStorey& storey, const std::vector<std::string>& stands,
    const foundation::records::Json& name = foundation::records::Json(kDefaultTerminalName),
    const std::map<std::string, FloorPoint>& stand_points = {});

// What the studio can offer: the kinds of facility, the areas, the defaults.
[[nodiscard]] foundation::records::Json TerminalOptions();

}  // namespace aerodt::models
