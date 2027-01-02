#pragma once

#include <array>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace aerodt::engine::runtime {

// How a wind without a field of its own changes.
enum class GustProfile {
  kSteady,
  kGust,  // half as strong again for four seconds out of every 24
  kVeer,  // the same, turning 45 degrees to one side and then to the other
  kNatural,  // small continuous variations about the prevailing wind
};
[[nodiscard]] std::optional<GustProfile> GustProfileNamed(std::string_view name);

// The same easing in scheduled flights, the cockpit and freely piloted aircraft.
inline constexpr double kWindBlendSeconds = 5.;
[[nodiscard]] std::array<double, 3> BlendWind(const std::array<double, 3>& initial, std::array<double, 3> target,
                                              double elapsed_s, double duration_s = kWindBlendSeconds);

// Wind at the aircraft in NED. Veering gusts scale the vertical draft by the horizontal base speed.
// Keeping the station calculation independent of the flight recorder also lets the portable aircraft use it.
[[nodiscard]] std::array<double, 3> GustAt(const std::array<double, 3>& base_mps, GustProfile profile, double time_s,
                                           double horizontal_mps);

// Edits are stamped on the flight clock, including the time spent on the stand.
// The plant calls At with elapsed physics time, zero at the start of the flown legs.
class WindProgram {
 public:
  using Wind = std::array<double, 3>;
  WindProgram(Wind departure, GustProfile profile, double start_s = 0.);
  void Change(double flight_s, double north, double east, std::string_view profile);
  [[nodiscard]] Wind At(double elapsed_s) const;
  [[nodiscard]] Wind Mean(double elapsed_s) const;
  [[nodiscard]] Wind AtFlight(double flight_s) const;
  [[nodiscard]] std::string Encode() const;
  [[nodiscard]] static WindProgram Decode(const std::string& wire);

 private:
  struct ChangeAt {
    double flight_s;
    Wind initial, initial_mean, target;
    GustProfile profile;
  };
  [[nodiscard]] Wind MeanAtFlight(double flight_s) const;
  Wind departure_;
  GustProfile profile_;
  double start_s_;
  std::vector<ChangeAt> changes_;
};

}  // namespace aerodt::engine::runtime
