#pragma once

// The drawn network that flights follow: waypoints, the pads of the vertiports, and the links between them.
//
// A network never changes once it is made; an edit on the map makes a new one. Everything that is looked up in it again
// and again (places by id and by name, links by their ends, where one can fly) is worked out when it is made, so make it
// once and share it as std::shared_ptr<const RouteNetwork>. Any number of threads may read it.

#include <cstddef>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/height_datum.hpp"
#include "aerodt/models/vertiport_layout.hpp"
#include "aerodt/models/wing_ways.hpp"

namespace aerodt::models {

struct RouteNode {
  std::string id;
  std::optional<std::string> name;  // nothing: no name finds it
  double latitude_deg{};
  double longitude_deg{};
  double altitude_m{};
  bool above_sea_level{};  // the altitude; else it is above the ground under the waypoint
  // What the record says word for word: the check of the waiting bays takes another height where there is none, and one
  // without a reference as it stands.
  bool altitude_given{};
  bool above_ground{};
};

// The hover point over a vertiport's pad, where a route meets it.
struct FatoEndpoint {
  std::string id;  // "fato:VP001:F1"
  std::optional<std::string> name;
  std::string vertiport;
  double latitude_deg{};
  double longitude_deg{};
  double hover_m{};  // over the deck
  std::optional<double> platform_height_m;  // of the deck over the ground
  // The heights it is left and reached at, when they are not the hover height.
  std::optional<double> takeoff_height_m;
  std::optional<double> landing_height_m;
};

struct RouteLink {
  std::optional<std::string> id;
  StoredField<std::string> from{"from"};  // empty: from nowhere
  StoredField<std::string> to{"to"};
  std::string segment;            // C climbs away from a pad, G comes down to one, everything else is cruise
  std::optional<double> width_m;  // of the corridor
  bool one_way{};                 // an F link between two waypoints is otherwise flown both ways
  bool refused{};                 // it breaks a rule of the network: nobody flies it
};

inline constexpr double kOrdinaryCorridorWidthM = 300.0;

// A place that a flight passes: a waypoint, or the hover point over a pad.
struct AirWaypoint {
  std::string id;
  std::string name;  // for a screen: the id of a place without one
  double latitude_deg{};
  double longitude_deg{};
  double altitude_m{};
  HeightDatum datum;
  bool pad{};

  [[nodiscard]] double DistanceTo(const AirWaypoint& other) const {  // metres over the ground
    return foundation::geodesy::GreatCircleDistance(latitude_deg, longitude_deg, other.latitude_deg, other.longitude_deg);
  }
};

struct AirPathLink {
  std::string segment;  // as it is drawn, or as a supplied flight plan flies it
  double width_m{kOrdinaryCorridorWidthM};
  std::optional<std::size_t> drawn;  // which of RouteNetwork::Links(); nothing between two places that no link joins
  bool backwards{};                  // flown from the drawn link's end to its start
};

// The places a flight passes from the pad it leaves to the one it lands on, and what it flies along between each two.
struct ResolvedAirPath {
  std::vector<AirWaypoint> waypoints;
  std::vector<AirPathLink> links;  // one fewer
  double distance_m{};
  std::vector<std::string> provisional_waypoints;  // names the map does not have, put midway between their neighbours
};

class RouteNetwork {
 public:
  RouteNetwork() = default;
  // The last of several places with one id counts, a pad before a waypoint. A link to a place that is not there leads
  // nowhere.
  RouteNetwork(std::vector<RouteNode> nodes, std::vector<FatoEndpoint> pads, std::vector<RouteLink> links);
  [[nodiscard]] static RouteNetwork FromRecord(const foundation::records::Json& network);

  [[nodiscard]] const std::vector<RouteNode>& Nodes() const { return nodes_; }
  [[nodiscard]] const std::vector<FatoEndpoint>& Pads() const { return pads_; }
  [[nodiscard]] const std::vector<RouteLink>& Links() const { return links_; }

  // Null when there is no such place.
  [[nodiscard]] const AirWaypoint* Find(std::string_view id) const;
  // The places with this name, waypoints before pads. A place counts as often as it is listed.
  [[nodiscard]] std::vector<const AirWaypoint*> Named(std::string_view name) const;
  // The link drawn from one place to the other, refused ones too; the last of several. Throws MissingField when any link of
  // the network does not say where it begins or ends.
  [[nodiscard]] std::optional<std::size_t> LinkBetween(std::string_view from, std::string_view to) const;
  // The pads of one deck, by their names on it, that a link leaves or arrives at.
  [[nodiscard]] std::set<std::string> LinkedPads(std::string_view vertiport, PadUse use) const;

  // The shortest way from one place to another along the links that an aircraft flies on its wing (route_criteria.hpp). Where
  // the network has none, the one with the least time lost at its corners. Nothing when the network does not join the two.
  [[nodiscard]] std::optional<ResolvedAirPath> AirPath(std::string_view start, std::string_view goal) const;
  // Every other place that can be flown to from `start`.
  [[nodiscard]] std::vector<const AirWaypoint*> WithinReach(std::string_view start) const;

 private:
  struct Way {
    std::size_t to;  // index into places_
    double cost;     // metres
    std::size_t link;
    bool backwards;
  };

  // A waypoint or a pad as the record lists it, the pads after the waypoints.
  struct Listed {
    const std::string& id;
    const std::optional<std::string>& name;
  };

  [[nodiscard]] Listed ListedAt(std::size_t index) const;
  [[nodiscard]] std::pair<std::string_view, std::string_view> EndsOf(std::size_t link) const;
  [[nodiscard]] std::optional<std::size_t> IndexOf(std::string_view id) const;

  std::vector<RouteNode> nodes_;
  std::vector<FatoEndpoint> pads_;
  std::vector<RouteLink> links_;
  std::vector<AirWaypoint> places_;     // in the order of their ids
  std::vector<std::vector<Way>> ways_;  // out of each of them, in the order of the links
  WingWays wing_ways_;                  // the same ones for the search
  std::vector<std::size_t> by_name_;    // which of the listed places have a name, in the order of the names
  std::vector<std::size_t> by_ends_;    // which link, in the order of their two ends; empty when one lacks an end
};

}  // namespace aerodt::models
