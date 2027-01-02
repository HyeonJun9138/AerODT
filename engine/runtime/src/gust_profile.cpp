#include "aerodt/engine/runtime/gust_profile.hpp"

#include <algorithm>
#include <cmath>
#include <iomanip>
#include <limits>
#include <numbers>
#include <sstream>
#include <stdexcept>

namespace aerodt::engine::runtime {
namespace {
double Horizontal(double n, double e) { return std::sqrt(n * n + e * e); }
}  // namespace

WindProgram::Wind BlendWind(const WindProgram::Wind& initial, WindProgram::Wind target, double dt, double duration_s) {
  if (dt <= 0.) return initial;
  if (dt >= duration_s) return target;
  // Opposite winds pass through calm instead of spinning through a crosswind.
  const double t = dt / duration_s, mix = t * t * (3. - 2. * t);
  for (std::size_t i = 0; i < target.size(); ++i) target[i] = initial[i] + (target[i] - initial[i]) * mix;
  return target;
}

std::optional<GustProfile> GustProfileNamed(std::string_view name) {
  if (name == "steady") return GustProfile::kSteady;
  if (name == "gust") return GustProfile::kGust;
  if (name == "veer") return GustProfile::kVeer;
  if (name == "natural") return GustProfile::kNatural;
  return std::nullopt;
}

std::array<double, 3> GustAt(const std::array<double, 3>& base_mps, GustProfile profile, double time_s,
                             double horizontal_mps) {
  if (profile == GustProfile::kSteady || time_s <= 0.) return base_mps;
  if (profile == GustProfile::kNatural) {
    // Slow meander plus shorter, out-of-phase eddies. A deterministic field on
    // simulation time, with no frame-rate dependence or periodic gust switch.
    const auto& [n, e, d] = base_mps;
    const double t = time_s;
    const double yaw = .135 * std::sin(.157 * t) + .073 * std::sin(.421 * t) + .030 * std::sin(1.137 * t);
    const double gain = 1. + .105 * std::sin(.233 * t) + .061 * std::sin(.681 * t) + .032 * std::sin(1.713 * t);
    const double draft = .031 * std::sin(.497 * t) + .016 * std::sin(1.391 * t);
    return {gain * (n * std::cos(yaw) - e * std::sin(yaw)), gain * (n * std::sin(yaw) + e * std::cos(yaw)),
            d + Horizontal(n, e) * draft};
  }
  if (time_s <= 4.) return base_mps;
  // A left and a right gust form one pair. The elapsed time here is always positive.
  const double pair_s = std::fmod(time_s - 4.0, 48.0);
  const double phase = pair_s < 24.0 ? pair_s : pair_s - 24.0;
  // Four seconds to peak, four at peak, four to recover, twelve at baseline.
  const double ramp = std::clamp(std::min(phase / 4.0, (12.0 - phase) / 4.0), 0.0, 1.0);
  const double envelope = 0.5 * (1.0 - std::cos(std::numbers::pi * ramp));
  const auto& [north, east, down] = base_mps;
  const double speed = 1.0 + 0.5 * envelope;
  if (profile == GustProfile::kGust) return {north * speed, east * speed, down};
  const double side = pair_s < 24.0 ? envelope : -envelope;
  const double angle = (std::numbers::pi / 4.0) * side;
  return {speed * (north * std::cos(angle) - east * std::sin(angle)), speed * (north * std::sin(angle) + east * std::cos(angle)),
          down - 0.2 * horizontal_mps * side};
}

namespace {
constexpr std::array<std::string_view, 4> kProfiles{"steady", "gust", "veer", "natural"};
void CheckWind(double time, double n, double e) {
  if (!(time >= 0. && time <= 86400. && Horizontal(n, e) <= 12. + 1e-11))
    throw std::invalid_argument("wind_changes: 비행 시각과 풍속 범위(0~12 m/s)를 확인하세요.");
}
}  // namespace

WindProgram::WindProgram(Wind departure, GustProfile profile, double start_s)
    : departure_(departure), profile_(profile), start_s_(start_s) {
  CheckWind(start_s, departure[0], departure[1]);
}

void WindProgram::Change(double flight_s, double north, double east, std::string_view profile) {
  const auto kind = GustProfileNamed(profile);
  CheckWind(flight_s, north, east);
  if (!kind || (!changes_.empty() && flight_s < changes_.back().flight_s))
    throw std::invalid_argument("wind_changes: 바람 종류와 변경 순서를 확인하세요.");
  const Wind initial = AtFlight(flight_s), initial_mean = MeanAtFlight(flight_s);
  if (!changes_.empty() && changes_.back().flight_s == flight_s) changes_.pop_back();
  changes_.push_back({flight_s, initial, initial_mean, {north, east, 0.}, *kind});
}

WindProgram::Wind WindProgram::At(double elapsed_s) const { return AtFlight(start_s_ + elapsed_s); }

// Guidance anticipates the prevailing crosswind. Do not steer after each eddy.
WindProgram::Wind WindProgram::Mean(double elapsed_s) const { return MeanAtFlight(start_s_ + elapsed_s); }

WindProgram::Wind WindProgram::MeanAtFlight(double now) const {
  const auto next = std::ranges::upper_bound(changes_, now, {}, &ChangeAt::flight_s);
  if (next == changes_.begin()) return departure_;
  const auto& change = *(next - 1);
  return BlendWind(change.initial_mean, change.target, now - change.flight_s);
}

WindProgram::Wind WindProgram::AtFlight(double flight_s) const {
  const auto next = std::ranges::upper_bound(changes_, flight_s, {}, &ChangeAt::flight_s);
  if (next == changes_.begin())
    return GustAt(departure_, profile_, flight_s - start_s_, Horizontal(departure_[0], departure_[1]));
  const auto& change = *(next - 1);
  const double dt = flight_s - change.flight_s;
  const auto wind = GustAt(change.target, change.profile, dt, Horizontal(change.target[0], change.target[1]));
  return BlendWind(change.initial, wind, dt);
}

std::string WindProgram::Encode() const {
  std::ostringstream out;
  out << std::setprecision(std::numeric_limits<double>::max_digits10) << start_s_ << ' ' << departure_[0] << ' '
      << departure_[1] << ' ' << kProfiles.at(static_cast<std::size_t>(profile_));
  for (const auto& change : changes_)
    out << ' ' << change.flight_s << ' ' << change.target[0] << ' ' << change.target[1] << ' '
        << kProfiles.at(static_cast<std::size_t>(change.profile));
  return out.str();
}

WindProgram WindProgram::Decode(const std::string& wire) {
  std::istringstream in(wire);
  double t, n, e;
  std::string name;
  if (!(in >> t >> n >> e >> name) || !GustProfileNamed(name)) throw std::invalid_argument("wind_changes: bad start");
  WindProgram result({n, e, 0.}, *GustProfileNamed(name), t);
  while (in >> std::ws && !in.eof()) {
    if (!(in >> t >> n >> e >> name)) throw std::invalid_argument("wind_changes: incomplete change");
    result.Change(t, n, e, name);
  }
  return result;
}

}  // namespace aerodt::engine::runtime
