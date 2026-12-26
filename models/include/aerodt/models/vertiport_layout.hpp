#pragma once

// A vertiport's deck as flights are planned from it and aircraft move over it: the pads, the stands, and the taxiways
// between them. A point is metres east and north of the layout's frame; the deck's heading is already in it.
//
// Any part may be missing. Layouts of earlier days, decks drawn by hand and tests have only some of them: a missing list
// is an empty one, and a number that is not there is missed by the calculation that needs it (MissingField with its name),
// not by reading the layout.

#include <cstddef>
#include <optional>
#include <set>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/deck_ground.hpp"
#include "aerodt/models/passenger_boarding.hpp"

namespace aerodt::models {

using LayoutFrame = BoardingDeck::Frame;

// A place of the layout on the earth, to seven decimals as every stored place is.
[[nodiscard]] foundation::geodesy::Geodetic LocalToGlobal(const LayoutFrame& frame, double east_m, double north_m);

// ------------------------------------------------------------------------------------------------------ the pads

enum class PadUse { kTakeoff, kLanding };
enum class PadRole { kNone, kTakeoff, kLanding, kBoth };

struct LayoutFato {
  std::string id;
  PadRole role{PadRole::kNone};
  StoredField<EastNorth> center{"center_m"};
  double radius_m{};  // 0: not known

  [[nodiscard]] bool Serves(PadUse use) const {
    return role == PadRole::kBoth || role == (use == PadUse::kTakeoff ? PadRole::kTakeoff : PadRole::kLanding);
  }
};

// ------------------------------------------------------------------------------------------------- the taxiways

struct LayoutNode {
  std::string id;  // of a stand, of a pad, or of a junction
  StoredField<EastNorth> position{"position_m"};
};

struct LayoutEdge {
  std::string from;
  std::string to;
  double length_m{};
  bool one_way{};  // only from `from` to `to`
};

// A way over the deck: the shortest one, or one that the vertiport's ground control proposed to a flight.
struct TaxiRoute {
  std::vector<std::string> nodes;
  std::vector<foundation::geodesy::Geodetic> points;  // no heights: the deck is the datum of whoever taxis on it
  double distance_m{};
  // Of a proposal; nothing for the shortest way.
  std::optional<std::string> route_id;
  std::optional<int> rank;
  std::optional<double> clear_distance_m;
  std::optional<std::vector<std::string>> blocked_by;
};

class TaxiwayGraph {
 public:
  // How far beside a taxiway an aircraft may stand and still go on along it. The 2 m that taxi corners are trimmed by
  // (ground_motion.hpp) lie inside.
  static constexpr double kMaxJoinM = 2.5;

  struct Way {
    std::size_t to;  // index into Nodes()
    double cost;     // metres
  };
  struct Node {
    std::string id;
    StoredField<EastNorth> position{"position_m"};
    std::vector<Way> ways;  // the taxiways that may be left along, in the order of the layout
  };

  TaxiwayGraph() = default;
  // The last of several nodes with one id counts. An edge to a node that is not there joins nothing.
  TaxiwayGraph(LayoutFrame frame, std::vector<LayoutNode> nodes, std::span<const LayoutEdge> edges);

  // The shortest way from one node to another. Nothing when one of them is not there or no taxiway leads to it.
  [[nodiscard]] std::optional<TaxiRoute> Between(std::string_view start, std::string_view goal) const;

  // The shortest way on from where an aircraft stands: onto a taxiway that passes within `max_join_m`, never a straight
  // shortcut to the goal. Whoever lets the aircraft move must check the path it sweeps.
  // Throws std::invalid_argument, with the text the user is shown, when there is none.
  [[nodiscard]] TaxiRoute From(const foundation::geodesy::Geodetic& position, std::string_view goal,
                               double max_join_m = kMaxJoinM) const;

  [[nodiscard]] const std::vector<Node>& Nodes() const { return nodes_; }  // in the order of their ids
  [[nodiscard]] const std::vector<std::size_t>& Origins() const {
    return origins_;
  }  // the nodes with ways, as the edges first name them

 private:
  [[nodiscard]] std::optional<std::size_t> Find(std::string_view id) const;
  [[nodiscard]] foundation::geodesy::Geodetic PlaceOf(const Node& node) const;
  [[nodiscard]] std::optional<TaxiRoute> Between(std::size_t start, std::size_t goal) const;

  LayoutFrame frame_;
  std::vector<Node> nodes_;
  std::vector<std::size_t> origins_;
};

// ----------------------------------------------------------------------------------------------- the whole deck

struct LayoutCharger {
  std::string id;
  std::optional<std::string> gate;  // the stand it serves
  StoredField<EastNorth> center{"center_m"};
};

// Which of the ground under a deck its platform stands on.
enum class GroundReference { kHighest, kLowest, kMean, kManual };

struct VertiportLayout {
  std::vector<std::string> gates;  // the stands by their ids
  bool lists_gates{};              // an empty list says "no stands", a layout without one says nothing about them
  std::vector<LayoutFato> fatos;
  std::vector<LayoutCharger> chargers;
  double charger_size_m{2.0};  // the side of their cabinets
  TaxiwayGraph taxiways;
  BoardingDeck boarding;
  GroundReference ground_reference{GroundReference::kHighest};
  double frame_altitude_m{};  // the ground as it was set by hand, for kManual
  double platform_height_m{};
  // Between the deck and the hover point over its pads.
  std::optional<double> takeoff_height_m;
  std::optional<double> landing_height_m;
  // For whoever moves aircraft and robots over the deck; only a layout that was read whole has it (WholeLayoutOf).
  DeckGround ground;
  double platform_width_m{100.0};
  double platform_length_m{100.0};

  [[nodiscard]] static VertiportLayout FromRecord(const foundation::records::Json& layout);

  // The stand that is asked for, else the first one; nothing on a deck without stands.
  [[nodiscard]] const std::string* GateFor(const std::optional<std::string>& wanted) const;
  // A pad of this deck that serves `use`; the one asked for when it does. `joined` are the pads that the route network
  // joins in that direction: of a deck whose pads are each wired one way, one leaves and the other arrives, the pad the
  // drawing never lands on must not be handed out, or every flight into such a deck is "not joined" while the deck is.
  [[nodiscard]] const LayoutFato* FatoFor(PadUse use, std::string_view wanted = {},
                                          const std::set<std::string>* joined = nullptr) const;
  [[nodiscard]] const LayoutFato* FindFato(std::string_view id) const;
};

// A vertiport as it is stored: its definition with the layout compiled from it.
struct VertiportRecord {
  std::string id;
  std::optional<std::string> name;
  // Where the definition has heights of its own, they count before the layout's.
  std::optional<double> takeoff_height_m;
  std::optional<double> landing_height_m;
  // Where it lies; nothing when the record does not say, or says 0.
  std::optional<double> latitude_deg;
  std::optional<double> longitude_deg;
  VertiportLayout layout;

  [[nodiscard]] static VertiportRecord FromRecord(const foundation::records::Json& record);
};

}  // namespace aerodt::models
