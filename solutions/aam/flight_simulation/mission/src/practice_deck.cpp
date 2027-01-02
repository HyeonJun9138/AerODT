#include "aerodt/solutions/aam/flight_simulation/practice_deck.hpp"

#include <stdexcept>
#include <utility>

namespace aerodt::solutions::aam::flight_simulation {

using engine::contracts::AircraftReport;
using engine::contracts::AircraftWind;
using engine::contracts::VelocityState;
using engine::runtime::LevelMotion;
using engine::runtime::LevelVector;

namespace {

// What the aircraft reports, at its pose on the site.
class LocatedReport final : public AircraftReport {
 public:
  LocatedReport(std::shared_ptr<const AircraftReport> report, const LevelMotion& motion)
      : report_(std::move(report)), motion_(motion) {}

  void WriteTo(foundation::records::RecordWriter& record) const override {
    report_->WriteTo(record);
    record.Set("north_m", motion_.place_m.north);
    record.Set("east_m", motion_.place_m.east);
    record.Set("heading_deg", motion_.heading_deg);
    record.Set("north_mps", motion_.velocity_mps.north);
    record.Set("east_mps", motion_.velocity_mps.east);
  }

 private:
  std::shared_ptr<const AircraftReport> report_;
  LevelMotion motion_;
};

[[nodiscard]] LevelMotion MotionOf(const VelocityState& state) {
  return {.place_m = {state.north_m, state.east_m},
          .velocity_mps = {state.north_mps, state.east_mps},
          .heading_deg = state.heading_deg};
}

// The third number, the vertical one, is the same in both.
template <typename Turn>
[[nodiscard]] PracticeDeck::WindVelocity Turned(const PracticeDeck::WindVelocity& wind, Turn turn) {
  const LevelVector level = turn(LevelVector{wind[0], wind[1]});
  return {level.north, level.east, wind[2]};
}

}  // namespace

PracticeDeck::PracticeDeck(std::shared_ptr<engine::contracts::VelocityRuntime> aircraft,
                           std::shared_ptr<engine::runtime::FlownKp2> charged, Charge charge)
    : aircraft_(std::move(aircraft)), charged_(std::move(charged)), charge_(std::move(charge)) {
  if (!aircraft_->HasLiveWind()) return;
  if (const std::optional<AircraftWind> wind = aircraft_->Wind()) site_wind_mps_ = wind->ned_mps;
}

VelocityState PracticeDeck::Located(State state) const {
  if (!deck_) return state;
  const LevelMotion motion = deck_->Pose(MotionOf(state));
  state.north_m = motion.place_m.north;
  state.east_m = motion.place_m.east;
  state.heading_deg = motion.heading_deg;
  state.north_mps = motion.velocity_mps.north;
  state.east_mps = motion.velocity_mps.east;
  state.report = std::make_shared<LocatedReport>(std::move(state.report), motion);
  return state;
}

std::optional<AircraftWind> PracticeDeck::Wind() const {
  std::optional<AircraftWind> wind = aircraft_->Wind();
  if (!wind || !deck_) return wind;
  const auto to_site = [this](const LevelVector& level) { return deck_->ToSite(level); };
  wind->ned_mps = Turned(wind->ned_mps, to_site);
  if (wind->local_ned_mps) wind->local_ned_mps = Turned(*wind->local_ned_mps, to_site);
  return wind;
}

void PracticeDeck::ChangeWind(const WindVelocity& ned_mps, const std::string& profile) {
  const auto to_native = [this](const LevelVector& level) { return deck_ ? deck_->ToNative(level) : level; };
  aircraft_->ChangeWind(Turned(ned_mps, to_native), profile);
  site_wind_mps_ = ned_mps;
}

void PracticeDeck::TransitionWind(const WindVelocity& ned_mps, const std::string& profile) {
  const auto to_native = [this](const LevelVector& level) { return deck_ ? deck_->ToNative(level) : level; };
  aircraft_->TransitionWind(Turned(ned_mps, to_native), profile);
  site_wind_mps_ = ned_mps;
}

void PracticeDeck::DepartDeck() {
  if (!deck_) throw std::logic_error("This aircraft stands on no deck.");
  deck_->Release(MotionOf(aircraft_->Observe()));
  if (!site_wind_mps_) return;
  const std::optional<AircraftWind> wind = aircraft_->Wind();
  ChangeWind(*site_wind_mps_, wind && wind->profile ? *wind->profile : "steady");
}

}  // namespace aerodt::solutions::aam::flight_simulation
