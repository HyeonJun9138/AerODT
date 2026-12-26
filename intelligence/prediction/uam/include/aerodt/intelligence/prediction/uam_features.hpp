#pragma once

// Delivered ctrl_00 feature coordinates; read-only adaptation, not guidance.
//
// The training projection deliberately uses 111320 m/degree, not geodesic ENU. Native SimpleFlight does not expose every
// training feature. Derived/assumed inputs must travel with the warning in uam_features.py (INPUT_QUALITY) and are not
// measured controller data.

#include <array>
#include <optional>
#include <vector>

#include "aerodt/engine/contracts/live.hpp"
#include "aerodt/engine/contracts/prediction.hpp"
#include "aerodt/foundation/geodesy/geodesy.hpp"

namespace aerodt::intelligence::prediction {

inline constexpr double kOriginLatitudeDeg = 37.552;
inline constexpr double kOriginLongitudeDeg = 127.0;

// Metres east and north of the training origin, and the altitude.
using LocalPoint = std::array<double, 3>;

// Elapsed time, x, y, z, roll, pitch, yaw, u, v, w, three attitude rates, three winds (assumed zero), planned speed, cross
// track error, the target ahead, to the right and above.
inline constexpr std::size_t kFeatureCount = 21;
using FeatureRow = std::array<double, kFeatureCount>;

struct PreviousFeatures {
  double time_s{};  // of the state, not elapsed time
  FeatureRow values{};
};

// Metres in one degree of longitude at the origin.
[[nodiscard]] double LongitudeScale();
[[nodiscard]] LocalPoint LocalPosition(double latitude_deg, double longitude_deg, double altitude_m);
[[nodiscard]] foundation::geodesy::Ecef LocalToEcef(const LocalPoint& point);

// Where the remaining waypoints end. The intent already starts at the pilot's active target, never at the nearest route
// point.
[[nodiscard]] std::vector<LocalPoint> RoutePoints(const engine::contracts::UamPredictionIntent& intent);

// Nothing without an active target, a velocity and a heading, or when a value is not finite. The attitude rates are the
// change since `previous`, when that is at most 2.5 s old. Of the intent only the first waypoint is looked at.
[[nodiscard]] std::optional<FeatureRow> FeatureSample(const engine::contracts::TwinEntity& entity,
                                                      const engine::contracts::UamPredictionIntent& intent, double elapsed_s,
                                                      const std::optional<PreviousFeatures>& previous = {});

}  // namespace aerodt::intelligence::prediction
