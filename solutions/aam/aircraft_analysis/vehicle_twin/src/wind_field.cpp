#include "aerodt/solutions/aam/aircraft_analysis/wind_field.hpp"

#include <algorithm>
#include <cmath>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/random/mersenne_twister.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {
namespace {

using foundation::numeric::ClampOf;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::kPi;
using foundation::numeric::MaxOf;
using foundation::numeric::Power;
using foundation::numeric::SumOf;
using foundation::random::MersenneTwister;
using foundation::records::Json;

constexpr std::array<TurbulenceLevel, 3> kLevels{{
    {TurbulenceIntensity::kLight, "light", "약함", "Light", 0.10, 0.3},
    {TurbulenceIntensity::kModerate, "moderate", "보통", "Moderate", 0.20, 0.6},
    {TurbulenceIntensity::kSevere, "severe", "강함", "Severe", 0.30, 1.0},
}};
constexpr std::array<WindKindDescription, 5> kKinds{{
    {WindKind::kSteady, "steady", "일정풍", "Steady", "세기와 방향이 변하지 않는 바람"},
    {WindKind::kGust, "gust", "돌풍", "Gusts", "24초마다 풍속이 1.5배까지 커지는 돌풍"},
    {WindKind::kVeer, "veer", "풍향 변화 돌풍", "Veering gusts", "돌풍과 함께 풍향이 좌우 45°까지 변화"},
    {WindKind::kTurbulence, "turbulence", "난류 (무작위)", "Turbulence (random)",
     "평균풍에 무작위 변동을 더한 바람, 시험마다 다른 난수"},
    {WindKind::kNatural, "natural", "자연풍", "Natural wind", "주된 풍향을 유지하며 세기와 방향이 조금씩 변하는 바람"},
}};

constexpr double kSlowestHz = 0.01;
constexpr double kFastestHz = 1.2;
constexpr double kCornerHz = 0.08;  // the energy falls off above it
constexpr double kRoughnessM = 0.03;

constexpr const char* kWrongForm = "바람 설정 형식을 확인하세요.";
constexpr const char* kWrongSpeed = "풍속은 0~15 m/s로 정하세요.";
constexpr const char* kWrongDirection = "풍향은 0~360°로 정하세요.";
constexpr const char* kWrongName = "바람 종류와 난류 세기를 확인하세요.";
constexpr const char* kWrongSeed = "난수 번호를 확인하세요.";
constexpr const char* kWrongIntensity = "난류 세기를 확인하세요.";

template <typename Table>
[[nodiscard]] auto Named(const Table& table, std::string_view id) {
  return std::find_if(table.begin(), table.end(), [&](const auto& entry) { return entry.id == id; });
}

// A number between two limits; NaN lies between none.
[[nodiscard]] bool Within(const Json& value, double low, double high) {
  return value.IsNumber() && low <= value.AsReal() && value.AsReal() <= high;
}

}  // namespace

std::span<const TurbulenceLevel> TurbulenceLevels() { return kLevels; }
std::span<const WindKindDescription> WindKinds() { return kKinds; }

std::optional<TurbulenceIntensity> IntensityNamed(std::string_view id) {
  const auto found = Named(kLevels, id);
  return found == kLevels.end() ? std::nullopt : std::optional(found->intensity);
}

std::optional<WindKind> WindKindNamed(std::string_view id) {
  const auto found = Named(kKinds, id);
  return found == kKinds.end() ? std::nullopt : std::optional(found->kind);
}

TurbulentWind::TurbulentWind(const WindVector& base_ned_mps, TurbulenceIntensity intensity, std::int64_t seed)
    : base_(base_ned_mps) {
  const double mean = Hypot(base_[0], base_[1]);
  const TurbulenceLevel& level = kLevels[static_cast<std::size_t>(intensity)];
  sigma_mps_ = level.share * mean + level.floor_mps;
  vertical_sigma_mps_ = 0.5 * sigma_mps_;
  along_ = mean > 1e-6 ? std::array{base_[0] / mean, base_[1] / mean} : std::array{1.0, 0.0};
  MersenneTwister random(seed);
  const double ratio = Power(kFastestHz / kSlowestHz, 1.0 / static_cast<double>(kWaves - 1));
  const std::array<double, 3> sigmas{sigma_mps_, 0.8 * sigma_mps_, vertical_sigma_mps_};
  for (std::size_t axis = 0; axis < waves_.size(); ++axis) {
    Waves& waves = waves_[axis];
    for (std::size_t index = 0; index < kWaves; ++index) {
      const double hz = kSlowestHz * Power(ratio, static_cast<double>(index)) * random.Uniform(0.85, 1.15);
      const double phase = random.Uniform(0.0, 2 * kPi);
      waves[index] = {2 * kPi * hz, phase, 1 / std::sqrt(1 + Power(hz / kCornerHz, 2))};
    }
    // Together the waves have the deviation asked for.
    const double norm = std::sqrt(SumOf(waves, [](const Wave& wave) { return wave.amplitude_mps * wave.amplitude_mps; }) / 2);
    for (Wave& wave : waves) wave.amplitude_mps = sigmas[axis] * wave.amplitude_mps / norm;
  }
}

WindVector TurbulentWind::At(double time_s) const {
  double ramp = ClampOf((time_s - kGustRampStartS) / (kGustRampEndS - kGustRampStartS), 0.0, 1.0);
  if (ramp == 0) return base_;
  ramp *= ramp * (3 - 2 * ramp);
  const auto gust = [&](const Waves& waves) {
    return ramp * SumOf(waves, [&](const Wave& wave) {
      return wave.amplitude_mps * std::sin(wave.omega_radps * time_s + wave.phase_rad);
    });
  };
  const double along = gust(waves_[0]);
  const double across = gust(waves_[1]);
  const double up = gust(waves_[2]);
  const auto& [north, east] = along_;
  return {base_[0] + along * north - across * east, base_[1] + along * east + across * north, base_[2] - up};
}

// Use a neutral logarithmic horizontal profile. The normal fluctuation
// meets the impermeable surface at zero and joins free air with zero slope.
WindVector TurbulentWind::AtHeight(double time_s, double agl_m) const {
  const WindVector raw = At(time_s);
  if (uniform || agl_m >= kFreeAirHeightM) return raw;
  const double height = MaxOf(0.0, agl_m);
  const double share = height / kFreeAirHeightM;
  const double horizontal = std::log1p(height / kRoughnessM) / std::log1p(kFreeAirHeightM / kRoughnessM);
  return {raw[0] * horizontal, raw[1] * horizontal, raw[2] * share * (2.0 - share)};
}

WindSetting WindSetting::FromRecord(const Json& record) {
  WindSetting wind;
  wind.from_deg = record.At("from_deg").AsReal();
  const Json& speed = record.At("speed_mps");
  // A calm wind blows towards -speed * cos: a whole 0 has no sign to turn round, 0.0 has one.
  // Kept, because the sign of a zero component can show in the bearing taken from it.
  wind.speed_mps = speed.IsInteger() && speed.AsInteger() == 0 ? -0.0 : speed.AsReal();
  const auto kind = WindKindNamed(record.At("kind").AsText());
  if (!kind) throw UnknownWindName(kWrongName, "kind");
  wind.kind = *kind;
  // Only turbulence has to say how strong it is and which gusts it brings.
  const bool turbulent = wind.kind == WindKind::kTurbulence;
  if (turbulent || record.Contains("intensity")) {
    const auto intensity = IntensityNamed(record.At("intensity").AsText());
    if (!intensity) throw UnknownWindName(kWrongIntensity, "intensity");
    wind.intensity = *intensity;
  }
  if (turbulent || record.Contains("seed")) wind.seed = record.At("seed").AsInteger();
  return wind;
}

Json CheckWind(const Json& raw) {
  Json wind = Json::Object(
      {{"speed_mps", 0.0}, {"from_deg", 270.0}, {"kind", "steady"}, {"intensity", "moderate"}, {"seed", 0}});
  if (!raw.IsNull()) {
    if (!raw.IsRecord()) throw std::invalid_argument(kWrongForm);
    for (const auto& [name, value] : raw.AsRecord().Members()) {
      if (!wind.Contains(name)) throw std::invalid_argument(kWrongForm);
      wind.Set(name, value);
    }
  }
  if (!Within(wind.At("speed_mps"), 0, 15)) throw std::invalid_argument(kWrongSpeed);
  Json& from = wind.At("from_deg");
  if (!Within(from, -360, 720)) throw std::invalid_argument(kWrongDirection);
  const Json& kind = wind.At("kind");
  if (!kind.IsText() || !WindKindNamed(kind.AsText())) throw UnknownWindName(kWrongName, "kind");
  const Json& intensity = wind.At("intensity");
  if (!intensity.IsText() || !IntensityNamed(intensity.AsText())) throw UnknownWindName(kWrongName, "intensity");
  const Json& seed = wind.At("seed");
  if (!seed.IsInteger() || seed.AsInteger() < 0 || seed.AsInteger() >= std::int64_t{1} << 31)
    throw std::invalid_argument(kWrongSeed);
  from = from.IsInteger() ? Json(FloorModulo(from.AsInteger(), std::int64_t{360})) : Json(FloorModulo(from.AsReal(), 360.0));
  return wind;
}

WindInput WindInputs(const WindSetting& wind) {
  const double bearing = wind.from_deg * kPi / 180;
  WindInput input{{-wind.speed_mps * std::cos(bearing), -wind.speed_mps * std::sin(bearing), 0.0}, wind.kind, std::nullopt};
  if (wind.kind == WindKind::kTurbulence) input.field.emplace(input.base_ned_mps, wind.intensity, wind.seed);
  return input;
}

}  // namespace aerodt::solutions::aam::aircraft_analysis
