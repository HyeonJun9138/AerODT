#pragma once

// A vertiport deck drawn by hand: pads placed one by one and joined by taxi links.
//
// GenerateLayout makes a deck from an arrangement and a few counts. A design is the same deck drawn in the vertiport studio:
// every FATO, stand and junction has its own position, and the links between them are the taxi network. Coordinates are local
// metres, x east and y north, with no heading applied. Pad sizes are never stored; they follow the design aircraft's D-value
// (DimensionsFor), exactly as a generated deck's do.
//
// A generated layout becomes a design through DesignFromLayout, which is how the studio offers the arrangements as starting
// templates. It is pure: no storage and no transport.

#include <array>
#include <cstddef>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/deck_service.hpp"
#include "aerodt/models/design_finding.hpp"
#include "aerodt/models/generated_layout.hpp"
#include "aerodt/models/terminal_plan.hpp"
#include "aerodt/models/vertiport_definition.hpp"

namespace aerodt::models {

inline constexpr int kDesignSchemaVersion = 1;
inline constexpr std::size_t kMaxDesignFatos = 8;
inline constexpr std::size_t kMaxDesignStands = 40;
inline constexpr std::size_t kMaxDesignNodes = 200;
inline constexpr std::size_t kMaxDesignLinks = 400;
inline constexpr std::string_view kDefaultDesignName = "새 버티포트";
// Half-width of the corridor an arrival or departure is taken to fly, and how far out from the pad another pad is treated as
// lying under it.
inline constexpr double kFlightSectorDeg = 15.0;
inline constexpr double kFlightSectorReachD = 6.0;

// How the 3D view dresses the deck. It changes nothing in the analysis.
enum class DeckStyle { kGround, kElevated, kRooftop };
struct DeckStyleOption {
  DeckStyle style;
  std::string_view id;
  std::string_view label;
  double deck_height_m;  // unless the design has its own
};
[[nodiscard]] const std::array<DeckStyleOption, 3>& DeckStyleOptions();

struct DesignFato {
  std::string id;
  DeckPoint at;
  PadRole role{PadRole::kBoth};
  // Compass bearings seen from the pad: where arrivals come from, where departures go.
  double approach_deg{};
  double departure_deg{};
};
struct DesignStand {
  std::string id;
  DeckPoint at;
  bool charger{true};
};
struct DesignNode {
  std::string id;
  DeckPoint at;
};
struct DesignLink {
  std::string id;
  std::string from;
  std::string to;
  bool both_ways{true};
};

// Something a link can end at.
struct DesignPoint {
  std::string id;
  enum class Kind { kFato, kStand, kNode } kind{Kind::kNode};
  DeckPoint at;
};
[[nodiscard]] const char* NameOf(DesignPoint::Kind kind);  // "fato"

struct VertiportDesign {
  std::string name{kDefaultDesignName};
  DeckStyle style{DeckStyle::kGround};
  double vehicle_d_m{12.0};
  double deck_height_m{1.0};
  std::vector<DesignFato> fatos;
  std::vector<DesignStand> stands;
  std::vector<DesignNode> nodes;
  std::vector<DesignLink> links;
  std::optional<int> carrier_count;
  std::optional<std::string> id;
  std::optional<std::string> created_at;
  std::optional<std::string> updated_at;

  // What somebody drew, with its defaults filled in and to the centimetre. Throws std::invalid_argument("field: reason").
  [[nodiscard]] static VertiportDesign Validated(const foundation::records::Json& raw);
  // A design that was validated before, or only the part of one that is needed: a missing list is an empty one.
  [[nodiscard]] static VertiportDesign FromRecord(const foundation::records::Json& record);
  [[nodiscard]] foundation::records::Json ToRecord() const;

  [[nodiscard]] DeckDimensions Dimensions() const { return DimensionsFor(vehicle_d_m); }
  // Everything a link can end at: the FATOs, the stands, the nodes.
  [[nodiscard]] std::vector<DesignPoint> Points() const;
};

// One link of a taxi path, in the direction it is taken.
struct TaxiLeg {
  std::string link;
  std::string from;
  std::string to;
  double length_m{};
};

// The taxi network of a deck: which way each point can be left, one-way links one way only.
class TaxiNetwork {
 public:
  struct Way {
    std::size_t to{};
    std::string link;
    double length_m{};
  };

  TaxiNetwork() = default;
  // Throws MissingField for a link that ends nowhere.
  explicit TaxiNetwork(const VertiportDesign& design);

  // For a network that does not come from a design. A pad is where a path ends: none taxies through one.
  std::size_t AddPoint(std::string id, bool is_pad);
  void AddWay(std::size_t from, Way way) { points_[from].ways.push_back(std::move(way)); }

  [[nodiscard]] std::size_t Size() const { return points_.size(); }
  [[nodiscard]] std::optional<std::size_t> Find(const std::string& id) const;
  [[nodiscard]] const std::string& IdOf(std::size_t point) const { return points_[point].id; }
  [[nodiscard]] std::span<const Way> WaysFrom(std::size_t point) const { return points_[point].ways; }
  // The shortest path, or nothing when there is none (nor from a point to itself). Throws MissingField for a start that is not
  // in the network.
  [[nodiscard]] std::optional<std::vector<TaxiLeg>> Path(const std::string& start, const std::string& goal) const;
  // Which points can be taxied to from this one.
  [[nodiscard]] std::vector<bool> ReachedFrom(std::size_t start) const;

 private:
  struct Point {
    std::string id;
    bool is_pad{};
    std::vector<Way> ways;
  };
  std::vector<Point> points_;
  std::unordered_map<std::string, std::size_t> index_;
};

// The deck rectangle: the pads plus the platform margin (or `margin_m`), to the centimetre.
[[nodiscard]] DeckRectangle BoundsOf(const VertiportDesign& design, std::optional<double> margin_m = std::nullopt);

// What a designer should look at.
[[nodiscard]] std::vector<DesignFinding> CheckDesign(const VertiportDesign& design);

// A design with the pads and taxi network of a generated layout, heading removed. Arrivals and departures default to the side
// facing away from the stands.
[[nodiscard]] VertiportDesign DesignFromLayout(const GeneratedLayout& layout, std::string_view name = kDefaultDesignName);
// The same from a layout record of any day: only what a design is made of is read.
[[nodiscard]] VertiportDesign DesignFromLayoutRecord(const foundation::records::Json& layout,
                                                     const foundation::records::Json& name);

// The design with each FATO's arrival and departure turned, by the least angle in 5 degree steps, off any other pad that would
// lie under it (the `flight_path_over_pad` finding). DesignFromLayout points them away from the stands' middle, which for a
// deck with its FATOs in the middle (원형 배치, 중정 사각) crosses the stands around them; a bearing with no clear way out is
// left as it was.
[[nodiscard]] VertiportDesign WithClearBearings(VertiportDesign design);

// A starting design from one of the arrangements, asked for as the studio does: {pattern, stands, fatos, vehicle_d_m, name}.
[[nodiscard]] VertiportDesign DesignFromTemplate(const foundation::records::Json& request);

// What the studio can offer: styles, arrangements, limits.
[[nodiscard]] foundation::records::Json DesignOptions();

// The design as a vertiport layout, in the design's own frame (x east, y north, no heading, not re-centred), so that it lies
// exactly under what the studio draws. A design holds only what the analysis needs; the map's vertiports also carry what stands
// on the deck for people, and this gives the design the same by the generator's own rules.
//
// Per stand: the charging cabinet opposite the way the stand is taxied into (a stand without a charger keeps the place but no
// cabinet), and beside it the boarding lounge. A lounge that would stand on a pad, a taxi link or another stand's service is
// left as the small boarding shelter. The deck is the drawn one grown to hold all of that, with the painted name along its far
// side. Display only: nothing in the analysis reads it.
[[nodiscard]] GeneratedLayout LayoutOf(const VertiportDesign& design);

// The passenger floor's storey: the one under the deck, or, for a deck on the ground (which has no storey under it), the same
// floor at the deck's own size beside it, laid out by the same rules.
[[nodiscard]] std::optional<TerminalStorey> PassengerStoreyOf(const GeneratedLayout& drawn);

// Whether the polygon comes within `clearance_m` of the segment a-b (a point when a is b).
[[nodiscard]] bool RingReaches(std::span<const DeckPoint> ring, const DeckPoint& a, const DeckPoint& b, double clearance_m);
// Whether two closed line segments meet, including a drawn X, T, or collinear overlap.
[[nodiscard]] bool LinksMeet(const DeckPoint& a, const DeckPoint& b, const DeckPoint& c, const DeckPoint& d);

}  // namespace aerodt::models
