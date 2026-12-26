#pragma once

// The route network as an operator draws it: waypoints with a place and an altitude, links that join two of them or a waypoint
// and a pad, and the pads (FATOs) of the vertiports as the ends of routes. This checks what an editor sends and puts the stored
// records together; route_network.hpp is the same network made ready for flights that look for a way through it.
//
// A route is user-authored infrastructure data, like a vertiport. The segments follow the UAM flight profile used for the
// vertiport work: the vertical take-off (B) and landing (J) are part of the vertiport's FATO, so a route starts at a take-off
// FATO with the climb-out (C) and ends at a landing FATO with the descent (G). The climb-out and the descent are each flown as
// one diagonal, so the letters they cover are merged: C, D and E are drawn and chosen together, and the descent likewise joins
// G, H and I. A and K are the ground taxi on the deck.
//
// It is pure: no storage, transport or rendering. What somebody sent wrongly throws foundation::text::Refusal, a
// std::invalid_argument, with "field: reason".

#include <array>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/foundation/records/ordered_map.hpp"
#include "aerodt/models/vertiport_definition.hpp"

namespace aerodt::models {

// ---------------------------------------------------------------------------------------------------- the segments

enum class RouteSegment { kClimbOut, kCruise, kDescent };  // C, F and G
inline constexpr std::array<RouteSegment, 3> kRouteSegments{RouteSegment::kClimbOut, RouteSegment::kCruise,
                                                            RouteSegment::kDescent};
[[nodiscard]] std::string_view NameOf(RouteSegment segment);
// The segment a letter belongs to. The letters that used to be chosen on their own count for the run they are part of, so a
// link saved before the profile was joined up still reads: D and E are C, H and I are G.
[[nodiscard]] std::optional<RouteSegment> RouteSegmentNamed(std::string_view letter);
struct MergedSegment {
  std::string_view letter;
  RouteSegment segment;
};
inline constexpr std::array<MergedSegment, 4> kMergedSegments{{{"D", RouteSegment::kClimbOut},
                                                               {"E", RouteSegment::kClimbOut},
                                                               {"H", RouteSegment::kDescent},
                                                               {"I", RouteSegment::kDescent}}};

inline constexpr double kDefaultRouteAltitudeFt = 1000.0;
inline constexpr double kDefaultRouteAltitudeM = 304.8;
inline constexpr double kDefaultCorridorWidthM = 300.0;
inline constexpr AllowedRange kCorridorWidthRangeM{20.0, 5000.0};
inline constexpr AllowedRange kRouteAltitudeRangeM{0.0, 10000.0};
// The top of the vertical take-off or landing phase over a FATO: where a route leaves or meets the vertiport. Representative,
// not a procedure figure.
inline constexpr double kFatoHoverM = kDefaultTerminalHeightM;

// --------------------------------------------------------------------------------------------------------- the pads

inline constexpr std::string_view kFatoPrefix = "fato:";
[[nodiscard]] inline bool IsFatoId(std::string_view id) { return id.starts_with(kFatoPrefix); }
// "fato:VP001:F1"
[[nodiscard]] std::string FatoId(std::string_view vertiport, std::string_view fato);

// Where a route can start (a take-off FATO) or end (a landing FATO). The place is the centre of the FATO; a display stands it
// at the deck plus the hover height.
struct FatoEnd {
  std::string id;
  std::string name;  // of the vertiport and the pad
  std::string vertiport;
  std::string vertiport_name;
  std::string fato;
  std::string role;  // "takeoff", "landing" or "both"
  double latitude_deg{};
  double longitude_deg{};
  double platform_height_m{};
  double takeoff_height_m{};
  double landing_height_m{};

  // Older consumers have one height. Shared pads need the two directional fields when used as arrival or departure endpoints.
  [[nodiscard]] double HoverM() const { return role == "landing" ? landing_height_m : takeoff_height_m; }
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// The pads of vertiport records that have a layout. Of a layout only `frame`, `fatos`, `platform.height_m` and the two terminal
// heights are read.
[[nodiscard]] std::vector<FatoEnd> FatoEnds(std::span<const foundation::records::Json> vertiports);

// ---------------------------------------------------------------------------------------------- waypoints and links

// What a stored record knows about itself, kept as it came.
struct RecordStamps {
  std::optional<std::string> id;
  std::optional<std::string> created_at;
  std::optional<std::string> updated_at;
};

struct DrawnWaypoint {
  std::string name;
  double latitude_deg{};
  double longitude_deg{};
  double altitude_m{};
  bool above_sea_level{};  // else above the ground
  RecordStamps stamps;

  // A blank name is taken from `place_name` (what the display found nearby) or the default, numbered to be unique among
  // `existing_names`.
  [[nodiscard]] static DrawnWaypoint Validated(const foundation::records::Json& raw,
                                               std::span<const std::string> existing_names = {});
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// What a new link has to know about the places it can join.
struct LinkableEnd {
  std::optional<std::string> name;  // nothing: the id is shown
  std::string role;                 // of a pad; empty when it says none
};
using LinkableEnds = foundation::records::OrderedMap<std::string, LinkableEnd>;

struct LinkRecord {
  std::optional<std::string> id;
  std::optional<std::string> from;
  std::optional<std::string> to;
};

struct DrawnLink {
  std::string name;
  std::string from;
  std::string to;
  std::optional<double> width_m;  // only the cruise segment is a corridor with a width; the others are drawn as lines
  RouteSegment segment{RouteSegment::kCruise};
  RecordStamps stamps;

  // A FATO is only a start when it takes off and only an end when it lands; two FATOs are not joined directly, because the
  // profile between them needs at least one waypoint. A pair of waypoints is joined once: drawing the reverse as well is the
  // same pair twice and is refused. A FATO endpoint is the exception, because its two directions are the vertiport's departure
  // and its arrival.
  [[nodiscard]] static DrawnLink Validated(const foundation::records::Json& raw, const LinkableEnds& nodes,
                                           const LinkableEnds& fatos, std::span<const LinkRecord> existing = {});
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// The one segment a link touching a FATO can be: the climb-out when it leaves one, the descent when it arrives at one; nothing
// between waypoints.
[[nodiscard]] std::optional<RouteSegment> FatoSegment(std::string_view from, std::string_view to);

// How two endpoints compare for "already joined". Between two waypoints a corridor is drawn once (F is flown both ways), so
// the reverse is the same pair and is not drawn twice. A FATO is different: one direction is the vertiport's departure and
// the other its arrival, so each is a pair of its own.
[[nodiscard]] std::pair<std::string, std::string> PairKey(std::string_view from, std::string_view to);

// Why a stored link no longer fits its FATOs, or nothing. A vertiport edited after the link was drawn can leave it leaving a
// FATO that only lands, arriving at one that only takes off, or flying the wrong segment.
[[nodiscard]] std::optional<std::string> LinkProblem(const foundation::records::Json& link,
                                                     const foundation::records::OrderedMap<std::string, std::string>& roles);

// ------------------------------------------------------------------------------------------------------ the network

// The stored records as a screen and the planner get them: the waypoints as they are, the pads derived from the vertiports,
// and the links that still have both ends. A deleted waypoint or vertiport takes its links with it rather than leaving them
// pointing at nothing. A link that no longer fits says why under "problem".
[[nodiscard]] foundation::records::Json NetworkRecord(const foundation::records::Json::List& nodes,
                                                      const foundation::records::Json::List& links,
                                                      std::span<const foundation::records::Json> vertiports);

// What an editor can offer: segments, references, defaults and limits.
[[nodiscard]] foundation::records::Json RouteNetworkOptions();

}  // namespace aerodt::models
