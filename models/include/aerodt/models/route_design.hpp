#pragma once

// A route network drawn in the route studio: vertiports, waypoints and links, and the ways through it.
//
// Waypoints and links keep the shape of the stored route network (route_network_definition.hpp): a link is C (leaves a FATO),
// F (cruise corridor, flown both ways) or G (arrives at a FATO), and a FATO end is written `fato:<vertiport>:<fato>`. A study
// adds the vertiports themselves, reduced to what a network needs: a position, how many stands and FATOs, and the bearings
// arrivals come from and departures leave on. So a network made here can be handed to the existing planner, and the stored
// network can be opened here.
//
//   const StudyNetwork network = StudyNetwork::Validated(record);
//   const RouteGraph graph(network);
//   for (const auto& [destination, paths] : graph.PathsFrom("VP001", {.climb_out_mps = 47.3, ...})) ...
//
// Pure: no input or output. What somebody sent wrongly throws foundation::text::Refusal with "field: reason".

#include <array>
#include <cstddef>
#include <optional>
#include <set>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"
#include "aerodt/models/design_finding.hpp"
#include "aerodt/models/generated_layout.hpp"
#include "aerodt/models/route_network_definition.hpp"
#include "aerodt/models/vertiport_definition.hpp"

namespace aerodt::models {

inline constexpr int kStudySchemaVersion = 1;
inline constexpr std::size_t kMaxStudyVertiports = 60;
inline constexpr std::size_t kMaxStudyWaypoints = 800;
inline constexpr std::size_t kMaxStudyLinks = 2000;
inline constexpr int kMaxStudyStands = 40;
inline constexpr double kStudyEarthRadiusM = 6371008.8;

struct StudyPlace {
  double latitude_deg{};
  double longitude_deg{};
};
// Great-circle metres on the mean sphere of the studies, whose radius is not that of the flights
// (geodesy::GreatCircleDistance).
[[nodiscard]] double StudyDistanceM(const StudyPlace& a, const StudyPlace& b);

// --------------------------------------------------------------------------------------------------------- the deck

struct OutlinedPad {
  std::string id;
  EastNorth center;
  double radius_m{};
};
struct OutlinedNode {
  std::string id;
  DeckNodeKind kind{DeckNodeKind::kJunction};
  EastNorth position;
};
struct OutlinedEdge {
  std::string id;
  std::string from;
  std::string to;
  bool one_way{};
  std::vector<EastNorth> points;
  double length_m{};
  double width_m{};
};

// The north-up, metre-based geometry needed to draw a saved or compiled deck.
struct DeckOutline {
  std::vector<EastNorth> corners;
  std::vector<OutlinedPad> fatos;
  std::vector<OutlinedPad> gates;
  std::vector<OutlinedEdge> edges;
  std::vector<OutlinedNode> nodes;

  // Of any layout or an earlier outline. Ends of edges that are not named are joined where they meet.
  [[nodiscard]] static DeckOutline Validated(const foundation::records::Json& layout);
  // One that was validated before.
  [[nodiscard]] static DeckOutline FromRecord(const foundation::records::Json& record);
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// ------------------------------------------------------------------------------------------------------ the network

// Where a part was copied from.
struct CatalogSource {
  std::string catalog;
  std::string id;
};

struct StudyFato {
  std::string id;
  PadRole role{PadRole::kBoth};
};

struct StudyVertiport {
  std::string id;
  std::string name;
  StudyPlace place;
  int stands{4};
  DeckPattern pattern{DeckPattern::kRow};
  std::vector<StudyFato> fatos;
  double approach_deg{180.0};
  double departure_deg{0.0};
  std::optional<CatalogSource> source;
  std::optional<VertiportDefinition> definition;
  std::optional<DeckOutline> deck;
  bool deck_saved{};  // as somebody drew it; else it was generated
};

// An arrival or departure point the studio keeps on its vertiport's bearing.
struct WaypointFix {
  std::string vertiport;
  bool entry{};  // else the exit
};

struct StudyWaypoint {
  std::string id;
  std::string name;
  StudyPlace place;
  double altitude_m{kDefaultRouteAltitudeM};
  bool above_sea_level{};  // else above the ground
  std::optional<WaypointFix> fix;
  std::optional<CatalogSource> source;
};

struct StudyLink {
  std::string id;
  std::string name;
  std::string from;
  std::string to;
  RouteSegment segment{RouteSegment::kCruise};
  std::optional<double> width_m;  // of a cruise corridor
  std::optional<CatalogSource> source;
};

// Which vertiports, waypoints and links of a network, in its order.
struct NetworkPart {
  std::vector<std::size_t> vertiports;
  std::vector<std::size_t> waypoints;
  std::vector<std::size_t> links;
};

struct StudyNetwork {
  std::string name;
  std::vector<StudyVertiport> vertiports;
  std::vector<StudyWaypoint> waypoints;
  std::vector<StudyLink> links;
  RecordStamps stamps;

  [[nodiscard]] static StudyNetwork Validated(const foundation::records::Json& raw);
  // One that was validated before, or one a program made of such a one.
  [[nodiscard]] static StudyNetwork FromRecord(const foundation::records::Json& record);
  // The stored map vertiports and route network as a study network.
  [[nodiscard]] static StudyNetwork FromExisting(std::span<const foundation::records::Json> vertiports,
                                                 const foundation::records::Json& routes, std::string_view name);
  [[nodiscard]] foundation::records::Json ToRecord() const;
  // In the stored shapes: vertiport definitions and a routes document.
  [[nodiscard]] foundation::records::Json ToExisting() const;
  [[nodiscard]] StudyNetwork Part(const NetworkPart& part) const;
};

// The vertiport as a definition the map can store.
[[nodiscard]] VertiportDefinition MapDefinition(const StudyVertiport& port);
// Its deck as it was drawn, or the one that is generated for it.
[[nodiscard]] DeckOutline FacilityDeck(const StudyVertiport& port);

// ------------------------------------------------------------------------------------------------ the ways through it

// A waypoint, or a pad. A vertiport without a deck has all its pads at its centre.
struct RouteEnd {
  std::string id;
  bool pad{};
  std::string vertiport;  // these three of a pad
  std::string fato;
  PadRole role{PadRole::kNone};
  StudyPlace place;

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// How fast each segment is flown. Ones instead of speeds make the quickest way the shortest.
struct SegmentSpeeds {
  double climb_out_mps{1.0};
  double cruise_mps{1.0};
  double descent_mps{1.0};

  [[nodiscard]] double Of(RouteSegment segment) const {
    return segment == RouteSegment::kClimbOut ? climb_out_mps : segment == RouteSegment::kCruise ? cruise_mps : descent_mps;
  }
};

// Numbers of ends and links count in RouteGraph::Ends() and LinkIds().
struct RouteLeg {
  std::size_t link{};
  std::size_t from{};
  std::size_t to{};
  double length_m{};
  RouteSegment segment{RouteSegment::kCruise};
};
struct RoutePath {
  std::vector<std::size_t> ends;  // from the pad it leaves to the one it lands on
  std::vector<RouteLeg> legs;
  double distance_m{};
  double time_s{};
};
using PathsByDestination = foundation::records::OrderedMap<std::string, std::vector<RoutePath>>;

// The network as a graph: C and G one way, F both ways. It never changes; any number of threads may read it.
class RouteGraph {
 public:
  struct Way {
    std::size_t to{};
    std::size_t link{};
    double length_m{};
    RouteSegment segment{RouteSegment::kCruise};
    double leaving_deg{};   // the bearing at its start
    double arriving_deg{};  // and the one at its end
  };

  explicit RouteGraph(const StudyNetwork& network);

  [[nodiscard]] const std::vector<RouteEnd>& Ends() const { return ends_; }  // the waypoints, then the pads
  [[nodiscard]] const std::vector<std::string>& LinkIds() const { return link_ids_; }
  [[nodiscard]] const std::vector<Way>& WaysFrom(std::size_t end) const { return ways_[end]; }
  [[nodiscard]] std::optional<std::size_t> Find(std::string_view id) const;

  // The quickest way from each takeoff FATO of `origin` to every other vertiport that is flown on the wing
  // (route_criteria.hpp), or the one with the least time lost at its corners: one path a takeoff FATO that reaches it, or one
  // for each of its landing FATOs, quickest first. The destinations come in the order in which the search first meets them:
  // traffic is drawn at random along it.
  [[nodiscard]] PathsByDestination PathsFrom(std::string_view origin, const SegmentSpeeds& speeds = {},
                                             bool all_arrival_fatos = false) const;

 private:
  struct Port {
    std::string id;
    std::vector<std::size_t> pads;
  };

  std::vector<RouteEnd> ends_;
  std::vector<std::string> link_ids_;
  std::vector<std::vector<Way>> ways_;
  std::vector<std::size_t> rank_;    // of each end in the order of the ids
  std::vector<std::size_t> sorted_;  // the ends in that order
  std::vector<Port> ports_;
};

// What to look at before running traffic.
[[nodiscard]] std::vector<DesignFinding> CheckNetwork(const StudyNetwork& network);
[[nodiscard]] std::vector<DesignFinding> CheckNetwork(const StudyNetwork& network, const RouteGraph& graph);

// Complete independent regional components, otherwise the paths among the selected vertiports. Nothing when that is everything.
[[nodiscard]] std::optional<NetworkPart> CatalogSubset(const StudyNetwork& network, const std::set<std::string>& selected);

struct CatalogImport {
  const foundation::records::Json& current;  // the network that is added to, or null
  std::string_view source;                   // the name of the catalogue
  std::span<const foundation::records::Json> records;
  const foundation::records::Json& routes;
  const foundation::records::Json& selected;  // the ids of the vertiports that are wanted
  std::string_view name;
  bool saved_layout{};
};
// Appends copies using source-qualified ids. Existing edits win over re-imports.
[[nodiscard]] StudyNetwork ImportCatalog(const CatalogImport& import);

// What an editor can offer: segments, patterns, defaults and limits.
[[nodiscard]] foundation::records::Json StudyOptions();

}  // namespace aerodt::models
