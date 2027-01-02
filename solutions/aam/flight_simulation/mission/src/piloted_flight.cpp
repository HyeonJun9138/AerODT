#include "aerodt/solutions/aam/flight_simulation/piloted_flight.hpp"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <iterator>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"
#include "aerodt/foundation/records/loose_values.hpp"

namespace aerodt::solutions::aam::flight_simulation {
namespace {

using engine::contracts::AircraftState;
using engine::contracts::AircraftWind;
using engine::contracts::FlownAircraft;
using engine::contracts::WindVelocity;
using foundation::numeric::ClampOf;
using foundation::numeric::Degrees;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::RoundToDigits;
using foundation::records::Json;
using foundation::records::OrNull;
using foundation::records::RecordWriter;

// In the order of FlightPhase.
constexpr std::string_view kPhaseNames[] = {"ready",          "takeoff",        "flying",       "landing",      "return_climb",
                                            "return_travel",  "return_descend", "takeoff_roll", "landing_roll", "collision"};

constexpr double kSampleEveryS = .2;
constexpr std::int64_t kPlaybackSpeeds[] = {1, 2, 4, 8};
// How far the camera tilts, down to straight below.
constexpr double kGimbalLowDeg = -90.0;
constexpr double kGimbalHighDeg = 20.0;
// A return flies this far above the tallest building when the site names no height for it.
constexpr double kAboveRoofsM = 7.0;
constexpr double kNoRoofM = 15.0;
constexpr double kCeilingM = 100.0;
// How far a picture may be taken from its point, and how far off its subject the camera may look.
constexpr double kPhotoReachM = 15.0;
constexpr double kPhotoHeightM = 12.0;
constexpr double kPhotoHeadingDeg = 24.0;
constexpr double kPhotoPitchDeg = 17.0;

void WriteWind(RecordWriter& record, const WindVelocity& ned_mps) {
  const double north = ned_mps[0], east = ned_mps[1];
  record.SetTuple("ned_mps", ned_mps);
  record.Set("speed_mps", Hypot(north, east));
  record.Set("from_deg", north != 0.0 || east != 0.0 ? FloorModulo(Degrees(std::atan2(-east, -north)), 360.0) : 0.0);
}

double RoofClearanceOf(const FlightSite& site) {
  double tallest = kNoRoofM;
  for (std::size_t i = 0; i < site.buildings.size(); ++i) {
    tallest = i == 0 ? site.buildings[0].height_m : MaxOf(tallest, site.buildings[i].height_m);
  }
  return site.return_altitude_m.Or(tallest + kAboveRoofsM);
}

}  // namespace

std::string_view NameOf(FlightPhase phase) { return kPhaseNames[static_cast<std::size_t>(phase)]; }

std::optional<FlightPhase> FlightPhaseOf(std::string_view name) {
  const auto found = std::find(std::begin(kPhaseNames), std::end(kPhaseNames), name);
  if (found == std::end(kPhaseNames)) return std::nullopt;
  return static_cast<FlightPhase>(found - std::begin(kPhaseNames));
}

double PilotNumber(const Json& value) {
  const std::optional<double> number = foundation::records::LooseReal(value);
  if (!number) throw std::invalid_argument("숫자 입력이 필요합니다.");
  if (!std::isfinite(*number)) throw std::invalid_argument("유한한 숫자 입력이 필요합니다.");
  return *number;
}

PilotInput PilotInput::FromRecord(const Json& axes) {
  if (!axes.IsRecord()) throw std::invalid_argument("조종 입력 형식이 올바르지 않습니다.");
  const auto axis = [&axes](std::string_view name) {
    const Json* const given = axes.Find(name);
    return given == nullptr ? 0.0 : ClampOf(PilotNumber(*given), -1.0, 1.0);
  };
  PilotInput input;
  input.forward = axis("forward");
  input.right = axis("right");
  input.climb = axis("climb");
  input.yaw = axis("yaw");
  return input;
}

PilotedFlight::PilotedFlight(std::shared_ptr<FlownAircraft> aircraft, FlightSite site, FlightProfile profile,
                             FlightScenario scenario, FlightOptions options)
    : field_(std::move(site), scenario.id == "free" && !options.fixed_area ? std::move(options.surroundings) : nullptr),
      profile_(std::move(profile)),
      scenario_(std::move(scenario)),
      free_flight_(scenario_.id == "free" && !options.fixed_area),
      mode_(options.mode),
      roof_clearance_m_(RoofClearanceOf(field_.Site())),
      ceiling_m_(MaxOf(roof_clearance_m_ + 5, field_.Site().ceiling_m.Or(kCeilingM))),
      aircraft_(std::move(aircraft)),
      log_(std::move(options.log)) {}

void PilotedFlight::SetInput(const Json& axes) { controls_ = PilotInput::FromRecord(axes); }

void PilotedFlight::Event(std::string_view name, const Fill& fill) const {
  if (log_) log_->Event(name, fill ? fill : [](RecordWriter&) {});
}

bool PilotedFlight::CanChangeWind() const {
  // An installed practice library may be older than its wind.
  const bool calm = profile_.practice && profile_.wind_profiles.empty();
  return allow_live_wind_ && !calm && phase_ != FlightPhase::kCollision && aircraft_->HasLiveWind();
}

void PilotedFlight::ChangeWind(const Json& setting) {
  if (!CanChangeWind()) throw std::invalid_argument("이 비행에서는 바람을 변경할 수 없습니다.");
  const Json* const profile = setting.Find("profile");
  const bool both = setting.IsRecord() && setting.Contains("speed_mps") && setting.Contains("from_deg");
  const auto& known = profile_.wind_profiles;
  const bool profiled = both && setting.Size() == 3 && profile != nullptr && profile->IsText() &&
                        std::find(known.begin(), known.end(), profile->AsText()) != known.end();
  if (!profiled && !(both && setting.Size() == 2)) throw std::invalid_argument("풍향과 풍속을 함께 지정하세요.");
  if (profile_.practice && !known.empty()) {
    aircraft_->TransitionWind(WindFrom(setting), profiled ? profile->AsText() : "steady");
  } else if (profiled) {
    aircraft_->ChangeWind(WindFrom(setting), profile->AsText());
  } else {
    aircraft_->SetWind(WindFrom(setting));
  }
  const double time_s = ObserveAircraft().time_s;
  Event("wind_change", [&](RecordWriter& data) {
    data.Set("time_s", time_s);
    for (const auto& [name, value] : setting.AsRecord().Members()) data.Set(name, value);
  });
}

void PilotedFlight::Action(std::string_view action, const Json& value) {
  if (action == "wind") {
    ChangeWind(value);
    return;
  }
  const AircraftState state = ObserveAircraft();
  if (action == "playback_speed") {
    if (!value.IsInteger() ||
        std::find(std::begin(kPlaybackSpeeds), std::end(kPlaybackSpeeds), value.AsInteger()) == std::end(kPlaybackSpeeds)) {
      throw std::invalid_argument("비행 배속은 1, 2, 4, 8 중 하나를 선택하세요.");
    }
    playback_speed_ = static_cast<int>(value.AsInteger());
    Event("playback_speed", [&](RecordWriter& data) {
      data.Set("time_s", state.time_s);
      data.Set("speed", playback_speed_);
    });
    return;
  }
  if (action == "photo") {
    Capture(FrameOf(state));
    return;
  }
  if (action == "gimbal") {
    gimbal_deg_ = ClampOf(PilotNumber(value), kGimbalLowDeg, kGimbalHighDeg);
  } else if (action == "pause") {
    paused_ = !paused_;
    ClearInput();
  } else if (action == "record") {
    if (!value.IsBool()) throw std::invalid_argument("녹화 시작 또는 정지를 선택하세요.");
    recording_ = value.AsBool();
  } else {
    throw std::invalid_argument("알 수 없는 비행 조작입니다.");
  }
  LogAction(action, value, state.time_s);
}

void PilotedFlight::LogAction(std::string_view action, const Json& value, double time_s) const {
  Event("action", [&](RecordWriter& data) {
    data.Set("action", action);
    data.Set("value", value);
    data.Set("time_s", time_s);
  });
}

PhotoFrame PilotedFlight::FrameOf(const AircraftState& state) const {
  return {state.time_s,      state.north_m, state.east_m,   state.altitude_m,
          state.heading_deg, gimbal_deg_,   state.grounded, obstacle_.has_value()};
}

void PilotedFlight::Capture(const PhotoFrame& frame) {
  ++photos_;
  if (PhotoReady(frame)) Complete();
  Event("photo", [&](RecordWriter& data) {
    data.Set("time_s", frame.time_s);
    data.Set("north_m", frame.north_m);
    data.Set("east_m", frame.east_m);
    data.Set("altitude_m", frame.altitude_m);
    data.Set("heading_deg", frame.heading_deg);
    data.Set("pitch_deg", frame.gimbal_deg);
    data.Set("number", photos_);
  });
}

bool PilotedFlight::PhotoReady(const PhotoFrame& frame) const {
  if (scenario_.id != "photo" || mission_complete_ || frame.grounded || frame.struck) return false;
  const FieldPoint& point = scenario_.waypoints.at(0);
  if (!scenario_.subject) throw foundation::records::MissingField("subject");
  const FlightScenario::Subject& subject = *scenario_.subject;
  if (Hypot(point.north_m - frame.north_m, point.east_m - frame.east_m) > kPhotoReachM) return false;
  if (std::fabs(point.altitude_m - frame.altitude_m) > kPhotoHeightM) return false;
  const double north = subject.north_m - frame.north_m, east = subject.east_m - frame.east_m;
  const double heading_error = FloorModulo(Degrees(std::atan2(east, north)) - frame.heading_deg + 180, 360.0) - 180;
  const double pitch_error = Degrees(std::atan2(subject.height_m - frame.altitude_m, Hypot(north, east))) - frame.gimbal_deg;
  return std::fabs(heading_error) <= kPhotoHeadingDeg && std::fabs(pitch_error) <= kPhotoPitchDeg;
}

void PilotedFlight::Complete() {
  if (mission_complete_) return;
  mission_complete_ = true;
  mission_index_ = scenario_.waypoints.size();
  const double time_s = ObserveAircraft().time_s;
  Event("mission_complete", [&](RecordWriter& data) {
    data.Set("scenario", scenario_.id);
    data.Set("time_s", time_s);
  });
}

void PilotedFlight::PassWaypoint(const AircraftState& state) {
  ++mission_index_;
  Event("waypoint", [&](RecordWriter& data) {
    data.Set("index", mission_index_);
    data.Set("time_s", state.time_s);
  });
  if (mission_index_ >= scenario_.waypoints.size()) Complete();
}

void PilotedFlight::Strike(const AircraftState& state, std::string obstacle) {
  phase_ = FlightPhase::kCollision;
  obstacle_ = std::move(obstacle);
  ClearInput();
  Event("collision", [&](RecordWriter& data) {
    data.Set("obstacle", *obstacle_);
    data.Set("time_s", state.time_s);
  });
}

void PilotedFlight::LogSample(const AircraftState& state, const Fill& fill) {
  if (!(state.time_s >= last_sample_s_ + kSampleEveryS)) return;
  last_sample_s_ = state.time_s;
  Event("flight_sample", [&](RecordWriter& data) {
    data.Set("phase", NameOf(phase_));
    if (fill) fill(data);
    state.report->WriteTo(data);
  });
}

void PilotedFlight::WriteAir(const AircraftState& state, RecordWriter& record) const {
  if (field_.Surroundings() != nullptr || (field_.Site().terrain && field_.Site().on_terrain)) {
    const std::optional<double> rise = field_.TerrainRise(state.north_m, state.east_m);
    record.Set("terrain_rise_m", OrNull(rise));
  }
  if (!allow_live_wind_) return;
  const std::optional<AircraftWind> wind = aircraft_->Wind();
  if (!wind) return;
  record.Set("wind", Json::Object());
  WriteWind(*record.Open("wind"), wind->local_ned_mps.value_or(wind->ned_mps));
  if (wind->profile) {
    record.Open("wind")->Set("kind", *wind->profile);
    if (!profile_.wind_profiles.empty()) {
      record.Set("wind_target", Json::Object());
      const auto target = record.Open("wind_target");
      WriteWind(*target, wind->ned_mps);
      target->Set("kind", *wind->profile);
    }
  }
  record.Set("live_wind", CanChangeWind());
}

void PilotedFlight::WriteProgress(const AircraftState& state, RecordWriter& record) const {
  record.Set("mode", NameOf(mode_));
  record.Set("phase", NameOf(phase_));
  record.Set("paused", paused_);
  record.Set("playback_requested", playback_speed_);
  record.Set("battery_pct", RoundToDigits(battery_pct_, 2));
  record.Set("gimbal_deg", gimbal_deg_);
  record.Set("cruise_requested", cruise_requested_);
  record.Set("distance_m", Hypot(state.north_m, state.east_m));
  record.Set("obstacle", OrNull(obstacle_));
  record.Set("photos", photos_);
  record.Set("recording", recording_);
  record.Set("mission", Json::Object({{"index", mission_index_},
                                      {"complete", mission_complete_},
                                      {"photo_ready", PhotoReady(FrameOf(state))},
                                      {"precision_outbound", precision_outbound_}}));
}

void PilotedFlight::Close(const std::optional<std::string>& error, std::string_view status) {
  const auto finish = [&] {
    if (log_) log_->Finish(error && !error->empty() ? "failed" : status, error);
  };
  try {
    aircraft_->Close();
  } catch (...) {
    finish();
    throw;
  }
  finish();
}

}  // namespace aerodt::solutions::aam::flight_simulation
