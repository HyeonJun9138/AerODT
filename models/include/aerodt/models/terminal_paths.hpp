#pragma once

// Conservative protected volumes for configured terminal flight paths.
//
// This is planning geometry, not predicted aircraft motion. Intersecting or close terminal routes require an operational
// sequencing gate; en-route traffic still uses the existing observed-state traffic awareness.

#include <array>
#include <optional>
#include <span>
#include <string_view>
#include <vector>

#include "aerodt/foundation/geodesy/geodesy.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/flight_mode.hpp"

namespace aerodt::models {

enum class TerminalOperation { kArrival, kDeparture };

[[nodiscard]] TerminalOperation OperationOf(std::string_view name);  // "departure"; every other name is an arrival

// A straight piece of the way between a pad and the corridor.
struct TerminalSegment {
  foundation::geodesy::Geodetic from;
  foundation::geodesy::Geodetic to;
  FlightStage stage{FlightStage::kOther};
};

// Lift-off and climb belong to a departure, descent and landing to an arrival.
[[nodiscard]] bool IsTerminalStage(FlightStage stage, TerminalOperation operation);
// Adds the pieces of one phase of a route when its stage belongs to the operation.
void AddTerminalSegments(std::vector<TerminalSegment>& segments, FlightStage stage,
                         std::span<const foundation::geodesy::Geodetic> points, TerminalOperation operation);

// Two coordinates on a flat map, in metres.
using PlanePoint = std::array<double, 2>;

// The shortest distance between the segments a-b and c-d; 0 when they cross or touch.
[[nodiscard]] double SegmentDistance(const PlanePoint& a, const PlanePoint& b, const PlanePoint& c, const PlanePoint& d);

// A straight piece on the flat map with the height at both ends.
struct SlopedSegment {
  PlanePoint from{};
  PlanePoint to{};
  double from_altitude_m{};
  double to_altitude_m{};
};

// Minimum horizontal separation among point pairs within the vertical limit; nothing when no pair is within it.
[[nodiscard]] std::optional<double> DistanceWithinHeight(const SlopedSegment& first, const SlopedSegment& second,
                                                         double vertical_m);

// Where two terminal paths come too close, as it is shown: both distances to a tenth of a metre.
struct TerminalConflict {
  bool geometry_missing{};  // one of the routes has no terminal part: no geometry is not proof of independence
  double horizontal_m{};    // the smallest one where the vertical limit is met
  double vertical_gap_m{};  // between the height ranges of the two pieces, so not more than the real gap
  FlightStage first_stage{FlightStage::kOther};
  FlightStage second_stage{FlightStage::kOther};

  [[nodiscard]] foundation::records::Json ToRecord() const;
  friend bool operator==(const TerminalConflict&, const TerminalConflict&) = default;
};

// Whether one pair of route points meets both separation limits. The first pair of pieces that does is the answer.
[[nodiscard]] std::optional<TerminalConflict> FindTerminalConflict(std::span<const TerminalSegment> first,
                                                                   std::span<const TerminalSegment> second, double horizontal_m,
                                                                   double vertical_m);

// Whether an observed position is outside the volume around a terminal path. A phase change alone does not prove that the
// aircraft left it.
[[nodiscard]] bool IsClearOf(std::span<const TerminalSegment> segments, const foundation::geodesy::Geodetic& position,
                             double horizontal_m, double vertical_m);

}  // namespace aerodt::models
