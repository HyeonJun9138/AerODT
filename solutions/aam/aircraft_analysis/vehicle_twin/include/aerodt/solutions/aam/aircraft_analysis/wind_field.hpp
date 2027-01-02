#pragma once

// Wind for a flight test: the mean wind, and on top of it gusts that differ from flight to flight.
//
// The gusts are a sum of sines with seeded phases, so a flight repeats exactly when its seed is
// given again and differs when it is not. Their strength follows the mean wind and the chosen
// intensity, as the low-altitude turbulence tables do (MIL-F-8785C: about a tenth of the 20 ft
// wind for light air, twice and three times that for moderate and severe); the slowest waves
// carry the most energy.

#include <array>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <span>
#include <stdexcept>
#include <string>
#include <string_view>

#include "aerodt/engine/contracts/wind_field.hpp"
#include "aerodt/foundation/records/json.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

enum class TurbulenceIntensity { kLight, kModerate, kSevere };
enum class WindKind { kSteady, kGust, kVeer, kTurbulence, kNatural };

struct TurbulenceLevel {
  TurbulenceIntensity intensity{};
  std::string_view id;
  std::string_view name;
  std::string_view name_en;
  double share{};      // of the mean wind
  double floor_mps{};  // added in any wind
};

struct WindKindDescription {
  WindKind kind{};
  std::string_view id;
  std::string_view name;
  std::string_view name_en;
  std::string_view tip;
};

// In the order they are offered.
[[nodiscard]] std::span<const TurbulenceLevel> TurbulenceLevels();
[[nodiscard]] std::span<const WindKindDescription> WindKinds();
// Nothing for a name that is none.
[[nodiscard]] std::optional<TurbulenceIntensity> IntensityNamed(std::string_view id);
[[nodiscard]] std::optional<WindKind> WindKindNamed(std::string_view id);

// The aircraft waits on the pad for six quiet seconds; the gusts arrive after it has left.
inline constexpr double kGustRampStartS = 8.0;
inline constexpr double kGustRampEndS = 20.0;
// The input and seed describe free air at this height and above; below it the ground slows the air.
inline constexpr double kFreeAirHeightM = 10.0;

// The air's velocity: north, east, down; m/s.
using WindVector = engine::contracts::WindVelocity;

class TurbulentWind final : public engine::contracts::WindField {
 public:
  explicit TurbulentWind(const WindVector& base_ned_mps, TurbulenceIntensity intensity = TurbulenceIntensity::kModerate,
                         std::int64_t seed = 0);

  // In free air, `time_s` seconds after the start of the flight.
  [[nodiscard]] WindVector At(double time_s) const override;
  // Over a flat, open pad.
  [[nodiscard]] WindVector AtHeight(double time_s, double agl_m) const override;

  [[nodiscard]] const WindVector& Base() const { return base_; }
  [[nodiscard]] double SigmaMps() const { return sigma_mps_; }
  [[nodiscard]] double VerticalSigmaMps() const { return vertical_sigma_mps_; }
  // Unit vector (north, east) of the mean wind; north when there is none.
  [[nodiscard]] const std::array<double, 2>& Along() const { return along_; }

  // The same air at every height (the original forcing, for regression checks).
  bool uniform{false};

 private:
  static constexpr std::size_t kWaves = 14;
  struct Wave {
    double omega_radps{};
    double phase_rad{};
    double amplitude_mps{};
  };
  using Waves = std::array<Wave, kWaves>;

  WindVector base_{};
  double sigma_mps_{};
  double vertical_sigma_mps_{};
  std::array<double, 2> along_{};
  std::array<Waves, 3> waves_{};  // along and across the mean wind, and up
};

// A flight test's wind: speed, the bearing it blows from, its kind and, for turbulence,
// intensity and seed.
struct WindSetting {
  double speed_mps{0.0};
  double from_deg{270.0};
  WindKind kind{WindKind::kSteady};
  TurbulenceIntensity intensity{TurbulenceIntensity::kModerate};
  std::int64_t seed{0};

  // Of a record CheckWind has answered.
  [[nodiscard]] static WindSetting FromRecord(const foundation::records::Json& record);
};

// A kind or an intensity there is none of.
class UnknownWindName : public std::invalid_argument {
 public:
  UnknownWindName(const char* message, const char* field) : std::invalid_argument(message), field_(field) {}
  [[nodiscard]] const char* Field() const { return field_; }

 private:
  const char* field_;
};

// The setting a user sent, completed from the defaults (null: all of them) and checked; the
// bearing is brought into 0 to 360. It is stored with the test as it is here: a whole number
// stays one. Throws std::invalid_argument with the text the user is shown.
[[nodiscard]] foundation::records::Json CheckWind(const foundation::records::Json& raw);

// What the KP-2 runtime is given: the mean wind, the profile's name and, for turbulence, the
// field that answers the wind itself.
struct WindInput {
  WindVector base_ned_mps{};
  WindKind kind{WindKind::kSteady};
  std::optional<TurbulentWind> field;
};
[[nodiscard]] WindInput WindInputs(const WindSetting& wind);

}  // namespace aerodt::solutions::aam::aircraft_analysis
