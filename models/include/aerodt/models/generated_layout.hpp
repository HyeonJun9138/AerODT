#pragma once

// The whole deck of a vertiport as it is compiled from its definition: a platform (round for radial patterns), FATO and gate
// circles with their safety areas, an explicit taxiway graph (nodes and edges) that routing uses, and what stands on it for
// people. The studio's decks, drawn by hand, are the same record.
//
// The arrangements that line stands up along a taxiway put their FATOs off the approach edge of the block; a FATO asked for on
// another side gets a taxiway loop around the whole block to stand off, so departures can leave one end and arrivals meet the
// other, or a FATO can face whatever the site has room for. The arrangements that put the FATOs in the middle keep them there.
//
// Whoever calculates with a deck in C++ takes GenerateLayout(definition) and never sees the record. Flights want
// ForFlights(): vertiport_layout.hpp, with the taxiways as a graph. Any part may be missing: decks drawn by hand, layouts of
// earlier days and tests have only some of them. A missing list is an empty one.
//
// It is pure: no storage, transport or rendering.

#include <cstddef>
#include <optional>
#include <span>
#include <string>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/number.hpp"
#include "aerodt/models/deck_service.hpp"
#include "aerodt/models/terminal_plan.hpp"
#include "aerodt/models/vertiport_definition.hpp"
#include "aerodt/models/vertiport_layout.hpp"

namespace aerodt::models {

// ------------------------------------------------------------------------------------------- the storey below

// The storey under the deck. A vertiport deck is a roof, and the only place a terminal can go on a platform whose whole surface
// is already FATOs, gates and taxiways is beneath it -- which is also how these are built. The deck overhangs that storey, so
// its outline is the platform's own, set in.
inline constexpr double kTerminalStoreyM = 4.6;  // deck slab to floor slab
inline constexpr double kTerminalClearM = 3.4;   // floor to ceiling inside
inline constexpr double kTerminalInsetM = 3.0;   // how far the deck oversails the storey below

// The stair and lift from the floor up to one stand.
struct StoreyCore {
  std::string id;        // "T1"
  std::string boarding;  // "B1"
  std::string gate;
  std::optional<std::string> charger;
  FloorPoint center_m{};
  FloorPoint size_m{};
  double deck_height_m{};
  // Where a person stands after using it, each way.
  FloorPoint landing_m{};
  std::optional<FloorPoint> deck_exit_m;
};

struct TerminalStorey {
  std::vector<FloorPoint> outline_m;
  std::vector<StoreyCore> cores;
  double ground_clearance_m{};
  std::optional<TerminalPlan> plan;

  // `outline_m` has to be there; the rest may be missing.
  [[nodiscard]] static TerminalStorey FromRecord(const foundation::records::Json& record);
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// ------------------------------------------------------------------------------------------------- the deck

struct DeckFrame {
  // As the definition has them.
  foundation::records::Number latitude_deg;
  foundation::records::Number longitude_deg;
  std::optional<foundation::records::Number> altitude_m;
  double heading_deg{};
};

struct DeckPlatform {
  struct Round {
    EastNorth center;
    double radius_m{};
  };

  std::vector<EastNorth> corners;
  double height_m{};
  EastNorth size;
  std::vector<EastNorth> outline;  // of a round deck, or one that was drawn
  std::optional<Round> round;
};

// Where the painted name goes.
struct DeckNameArea {
  EastNorth center;
  double length_m{};
  double height_m{};
  double strip_m{};
};

struct DeckFato {
  std::string id;
  PadRole role{PadRole::kNone};
  EastNorth center;
  std::string side;  // "front", or "center" where the arrangement has no sides
  double radius_m{};
  double tlof_radius_m{};
  double safety_radius_m{};
};

struct DeckGate {
  std::string id;
  EastNorth center;
  double radius_m{};
};

struct DeckCharger {
  std::string id;
  std::string gate;
  EastNorth center;
  double radius_m{};
};

enum class DeckNodeKind { kGate, kFato, kJunction };
struct DeckNode {
  std::string id;
  DeckNodeKind kind{DeckNodeKind::kJunction};
  EastNorth position;
  std::optional<PadRole> role;  // of a FATO of a generated deck
};

struct DeckEdge {
  std::string id;
  std::string from;
  std::string to;
  std::string kind;  // "stand", "approach", "spine"
  double length_m{};
  double width_m{};
  std::vector<EastNorth> points;
  std::optional<std::string> direction;  // of a deck drawn by hand: "both" or "forward"
};

struct DeckBoardingPoint {
  std::string id;
  std::string gate;
  std::optional<std::string> charger;
  EastNorth center;
  EastNorth size;
  double height_m{};
  bool along_x{};
  std::optional<LoungeRoom> lounge;

  [[nodiscard]] static DeckBoardingPoint FromRecord(const foundation::records::Json& record);
};

struct DeckRail {
  double height_m{kBarrierHeightM};
  double inset_m{kBarrierInsetM};
  double post_pitch_m{kBarrierPostPitchM};
  std::vector<std::vector<EastNorth>> runs;
};

struct DeckBounds {
  EastNorth min;
  EastNorth max;
};

struct GeneratedLayout {
  std::string pattern;  // "row"; "studio" for a deck drawn by hand
  std::string pattern_label;
  std::optional<DeckFrame> frame;
  std::optional<DeckDimensions> dimensions;
  // Between the deck and the hover point over its pads. Not of a drawn deck.
  std::optional<double> takeoff_height_m;
  std::optional<double> landing_height_m;
  std::optional<GroundReference> ground_reference;
  std::optional<DeckPlatform> platform;
  std::optional<DeckNameArea> name_area;
  std::vector<DeckFato> fatos;
  std::vector<DeckGate> gates;
  std::vector<DeckCharger> chargers;
  std::vector<DeckNode> nodes;
  std::vector<DeckEdge> edges;
  std::optional<DeckRail> barrier;
  std::optional<EastNorth> beacon;  // the one lamp whose place is not on something else
  std::vector<DeckBoardingPoint> boarding_points;
  std::optional<TerminalStorey> terminal;
  std::optional<DeckBounds> bounds;
  std::string note;
  std::optional<int> carrier_count;

  // Reads any layout record. An edge without its ends, and a lounge that lacks something, are left out.
  [[nodiscard]] static GeneratedLayout FromRecord(const foundation::records::Json& record);
  // As it is stored, hashed and drawn: the order of the names and the kinds of the numbers are fixed.
  [[nodiscard]] foundation::records::Json ToRecord() const;
  // What flights, passengers and the ground read of it.
  [[nodiscard]] VertiportLayout ForFlights() const;
};

// Compiles a definition into a platform, circles and a taxiway graph. Throws std::invalid_argument for a definition without
// gates in an arrangement that has no deck without them.
[[nodiscard]] GeneratedLayout GenerateLayout(const VertiportDefinition& definition);

// What is lit after dark, and in what colour. A vertiport is lit the way an aerodrome is: the touchdown area's own perimeter in
// green, the taxi routes green down the middle and blue along their edges, and one flashing beacon so the site can be picked
// out from the air. The spacings are the ordinary ones -- a heliport's touchdown perimeter is lit every few metres, a taxiway's
// centreline every dozen or so, its edges further apart -- and are reported so the display places the lamps rather than
// inventing a pattern of its own. Representative figures, not a certified lighting design.
[[nodiscard]] foundation::records::Json DeckLighting(const std::optional<EastNorth>& beacon = std::nullopt);

// The floor below the deck, and the cores that reach it; nothing for a deck too low to have one.
//
// Nothing here is authored: the plan is the deck's own outline set in, and the way down is the structure already standing
// beside every charger. Those are 2.6 x 3.6 m and 2.8 m tall -- a door and a stair, no more; this
// only says where they lead.
//
// `platform_height_m` is how far the deck stands above the ground, not a slab thickness: the real decks are 20-35 m up, which
// is what leaves room for a storey underneath. A deck sitting on the ground has no under-croft and gets no terminal, rather
// than one buried in the earth.
[[nodiscard]] std::optional<TerminalStorey> StoreyUnder(std::span<const EastNorth> corners,
                                                        std::span<const DeckBoardingPoint> boarding_points,
                                                        double platform_height_m, double heading_deg);

// A boarding point where it stands on the deck.
[[nodiscard]] DeckBoardingPoint PlacedBoarding(const BoardingDesign& design, const DeckPlacement& place);

// The JSON text of the list of vertiports as the dashboard serves it: every stored definition, validated again, with its layout
// as the last member. No Python object is made for it.
[[nodiscard]] std::string LayoutsText(std::span<const foundation::records::Json> stored);

}  // namespace aerodt::models
