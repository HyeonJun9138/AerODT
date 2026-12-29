#pragma once

// Where a route meets the buildings under it.
//
// A link is flown as a corridor (the cruise, with its width) or as a line (the climb-out and the descent, given a small
// width for the vehicle), along the same eased height profile the display draws; beside a pad the climb or the descent is
// the first or the last stretch of the link and the rest is level (route_criteria.hpp). Every building whose footprint
// reaches into that strip is measured: its top is the ground under it plus its height, the path's height there comes from
// the profile, and the difference is the clearance. A negative clearance is a collision; a small positive one is worth a
// warning. Ground heights arrive with the request, sampled along the link by the display, because the terrain lives there.
//
// Pure geometry: no storage, transport or rendering. Buildings are the shapes the V-World relay hands out.

#include <cstddef>
#include <cstdint>
#include <optional>
#include <span>
#include <utility>
#include <vector>

#include "aerodt/foundation/geodesy/lon_lat.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::models {

// Warn when a building comes closer than this under the path.
inline constexpr double kTightClearanceM = 30.0;
// A climb or descent is drawn as a line; the vehicle still needs this much either side.
inline constexpr double kLineHalfWidthM = 25.0;
// How many buildings one report lists; the worst come first.
inline constexpr std::size_t kMaxReportedBuildings = 12;
inline constexpr std::size_t kMaxLinksPerRequest = 24;
// Deck outlines one request may carry, and points in each. A city's worth of vertiports is tens of outlines of a few
// dozen points.
inline constexpr std::size_t kMaxClearedOutlines = 256;
inline constexpr std::size_t kMaxClearedPoints = 512;
// The widest corridor a link may be given, as the route editor has it (WIDTH_RANGE_M of models/route_network.py).
inline constexpr double kMaxLinkWidthM = 5000.0;
// How many cells of the map the links of one request may touch together: some 200 km by 200 km. Beside a pole a strip runs
// round the globe, and every cell is a question to the map.
inline constexpr double kMaxCellsPerRequest = 50'000.0;

// ---- ground without buildings ------------------------------------------------------------------

// Ground the decks of the vertiports have taken: what stood there is gone, from the map and from every check.
class ClearedGround {
 public:
  ClearedGround() = default;
  explicit ClearedGround(std::vector<foundation::geodesy::LonLatRing> decks);

  [[nodiscard]] bool Empty() const { return decks_.empty(); }

  // Whether a building's outline runs into it. The same three questions the display asks before it declines to extrude a
  // building: a corner of the building standing on a deck, a deck wholly inside the building, or a wall driven straight
  // across a deck. A building that merely stands near a deck is a real building and is still measured.
  [[nodiscard]] bool Takes(std::span<const foundation::geodesy::LonLat> outline) const;

 private:
  struct Deck {
    foundation::geodesy::LonLatRing outline;
    foundation::geodesy::LonLatBox box;
  };
  std::vector<Deck> decks_;
};

// ---- a link and its height -----------------------------------------------------------------------

struct ConflictLink {
  struct End {
    foundation::geodesy::LonLat place;
    double height_m{};
    double ground_m{};
  };
  enum class Pad { kNone, kFrom, kTo };  // the only end that is a pad
  End from;
  End to;
  Pad pad{Pad::kNone};
  double half_width_m{kLineHalfWidthM};
  std::vector<double> grounds_m;  // at equal distances from one end to the other; empty when nobody sampled them
  bool terrain_available{true};   // false: the samples do not come from terrain

  // One of the links ReadLinks answered.
  [[nodiscard]] static ConflictLink FromRecord(const foundation::records::Json& record);
};

// Half the width a link was given. One without a width that can be used is a line.
[[nodiscard]] double HalfWidthOf(const foundation::records::Json& width_m);

// The eased height between two nodes at fraction `u` of the way, level at both ends (the display's curve).
[[nodiscard]] double HeightProfile(double u);
[[nodiscard]] double PathHeight(double start_height_m, double end_height_m, double u);
// The same on a link of this length: climbed or descended on the stretch beside its pad alone, where it has one.
[[nodiscard]] double HeightAlong(const ConflictLink& link, double length_m, double u);
// Ground height at fraction `u` of a link from the samples taken along it.
[[nodiscard]] double GroundAlong(std::span<const double> grounds_m, double u);

// Local metres along and across a link, from its start.
class LinkFrame {
 public:
  struct Point {
    double along_m{};
    double across_m{};
  };

  LinkFrame(foundation::geodesy::LonLat start, foundation::geodesy::LonLat end);

  [[nodiscard]] double LengthM() const { return length_m_; }
  [[nodiscard]] Point Local(foundation::geodesy::LonLat place) const;
  // The place on the centre line this far from the start.
  [[nodiscard]] foundation::geodesy::LonLat PlaceAt(double along_m) const;
  // The degree box the strip lies in, for a cheap first rejection.
  [[nodiscard]] foundation::geodesy::LonLatBox StripBox(double half_width_m) const;

 private:
  foundation::geodesy::LonLat start_;
  double cos_latitude_{};
  double length_m_{};
  double east_{1.0};  // the direction of the link
  double north_{};
};

// Where an outline reaches into the strip: the point nearest the centre line. Corners inside the strip count, and so does a
// wall that crosses the centre line with both ends outside it.
[[nodiscard]] std::optional<LinkFrame::Point> StripHit(const LinkFrame& frame, std::span<const foundation::geodesy::LonLat> outline,
                                                       double half_width_m);

// The (column, row) cells the link's strip may touch. Buildings are kept by such cells.
[[nodiscard]] std::vector<std::pair<std::int64_t, std::int64_t>> CellsForLink(const ConflictLink& link, double cell_degrees = 0.01);
// How many they are, without listing them.
[[nodiscard]] double CountCellsForLink(const ConflictLink& link, double cell_degrees = 0.01);

// ---- the check ---------------------------------------------------------------------------------

struct MapBuilding {
  double height_m{};
  std::vector<foundation::geodesy::LonLatRing> outlines;  // outer rings; the first corner comes again at the end
  std::optional<foundation::geodesy::LonLatBox> box;      // round all of them, where the source knows it
};

// A building closer than kTightClearanceM to the path, as a report shows it: tenths of a metre, seven decimals of a degree.
struct BuildingConflict {
  std::size_t building{};  // its place in the list that was checked
  double height_m{};
  double top_m{};
  double path_m{};
  double clearance_m{};
  double along_m{};
  foundation::geodesy::LonLat position;
  bool collision{};
};

// Clearances of the centre line at the samples only. Without terrain nothing is checked, which is no safety result.
struct TerrainReport {
  std::size_t checked{};
  std::size_t collisions{};
  std::optional<double> min_clearance_m;
};

struct ConflictReport {
  std::vector<BuildingConflict> buildings;  // the worst first, at most kMaxReportedBuildings
  std::size_t checked{};
  std::size_t collisions{};
  std::size_t tight{};
  std::optional<double> min_clearance_m;
  TerrainReport terrain;
};

// Buildings under a link and the clearance to each.
[[nodiscard]] ConflictReport CheckLink(const ConflictLink& link, std::span<const MapBuilding> buildings, const ClearedGround& cleared = {});

// ---- what a request may say -----------------------------------------------------------------------

// The links to check, one record each for ConflictLink::FromRecord, or std::invalid_argument("field: reason"). `id`, `width_m`
// and `segment` stay as they were sent.
[[nodiscard]] std::vector<foundation::records::Json> ReadLinks(const foundation::records::Json& links);

// Deck outlines the display has taken out of the city, or std::invalid_argument("field: reason").
//
// A vertiport stands where its host building stood: the map does not draw that building, and this check must not measure a
// route against it either. Null means nothing has been cleared.
[[nodiscard]] std::vector<foundation::geodesy::LonLatRing> ReadCleared(const foundation::records::Json& cleared);

}  // namespace aerodt::models
