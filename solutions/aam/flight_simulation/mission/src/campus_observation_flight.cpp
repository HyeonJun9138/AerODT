#include "aerodt/solutions/aam/flight_simulation/campus_observation_flight.hpp"

#include <cmath>
#include <stdexcept>
#include <string>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::flight_simulation {
namespace {

using engine::contracts::AircraftState;
using engine::contracts::CameraDroneRuntime;
using engine::contracts::CameraImuSample;
using engine::simulation::kStreetActorFields;
using engine::simulation::StreetActor;
using engine::simulation::StreetActorField;
using foundation::numeric::ClampOf;
using foundation::numeric::Degrees;
using foundation::numeric::FloorModulo;
using foundation::numeric::Hypot;
using foundation::numeric::MaxOf;
using foundation::numeric::MinOf;
using foundation::numeric::Radians;
using foundation::numeric::RoundToDigits;
using foundation::records::Json;
using foundation::records::RecordWriter;

// A corner of the course is passed this near; its end is reached this near.
constexpr double kCornerM = .8;
constexpr double kEndM = .4;
// The course is flown towards the point this far ahead on its line.
constexpr double kLookAheadM = 5.0;
constexpr double kCourseSpeedMps = 6.0;
// The course sets off once the climb is this near to its height.
constexpr double kClimbedM = .7;
// Laps end when this little is left in the battery.
constexpr double kLapBatteryPct = 15.0;
constexpr double kTakeoffBatteryPct = 8.0;
// Further from the launch point than this, a take-off goes on with the pilot's flight.
constexpr double kLaunchM = 1.5;
constexpr double kClimbStepS = .04;
constexpr int kClimbSteps = 1500;  // a minute

}  // namespace

CampusObservationFlight::CampusObservationFlight(std::shared_ptr<CameraDroneRuntime> runtime, FlightSite site,
                                                 FlightProfile profile, FlightScenario scenario, CampusFlightOptions options)
    : DroneFlight(runtime, std::move(site), std::move(profile), std::move(scenario), WithinTheField(std::move(options.flight))),
      course_(std::move(options.course)),
      camera_drone_(std::move(runtime)),
      traffic_(std::move(options.traffic)) {
  allow_live_wind_ = false;
  const double north = options.wind_ned_mps[0], east = options.wind_ned_mps[1];
  wind_speed_mps_ = RoundToDigits(Hypot(north, east), 2);
  wind_from_deg_ = RoundToDigits(FloorModulo(Degrees(std::atan2(-east, -north)), 360.0), 1);
  if (options.response) {
    response_model_.emplace(*options.response, options.wind_ned_mps);
    pilot_layer_.emplace(*options.response, Radians(Observe().heading_deg));
  }
}

void CampusObservationFlight::RestartCourse(bool manual) {
  manual_ = manual;
  at_end_ = false;
  segment_ = 0;
  lap_ = 1;
  travel_m_ = travel_3d_m_ = 0.0;
  place_ = {};
}

void CampusObservationFlight::Action(std::string_view action, const Json& value) {
  // A photo is of a picture made for it, with a forecast of its own when one is due.
  if (action == "photo") Refresh(Observe());
  DroneFlight::Action(action, value);
  if (action != "takeoff") return;
  const State state = Observe();
  RestartCourse(direct_ || Hypot(state.north_m, state.east_m) > kLaunchM);
}

void CampusObservationFlight::StartAirborne() {
  direct_ = true;
  Action("takeoff", {});
  const double target = course_.cruise_height_m;
  forecasting_ = false;
  unseen_ = true;
  const auto shown_again = [this] {
    forecasting_ = true;
    unseen_ = false;
  };
  try {
    bool there = false;
    for (int step = 0; step < kClimbSteps && !there; ++step) {
      const State state = Observe();
      if (phase_ == FlightPhase::kFlying) {
        const double error = target - state.altitude_m;
        there = std::fabs(error) < .08 && std::fabs(state.climb_mps) < .12;
        if (there) break;
        controls_ = {.climb = ClampOf(error * .9, -1.0, 1.0)};
      }
      Step(kClimbStepS);
    }
    if (!there) throw std::runtime_error("기체가 시작 고도에 오르지 못했습니다.");
  } catch (...) {
    shown_again();
    throw;
  }
  shown_again();
  ClearInput();
  const double time_s = Observe().time_s;
  Event("campus_manual", [&](RecordWriter& data) {
    data.Set("course", course_.key);
    data.Set("time_s", time_s);
    data.Set("airborne", true);
  });
}

void CampusObservationFlight::SetInput(const Json& axes) {
  DroneFlight::SetInput(axes);
  if (manual_ || !controls_.Any()) return;
  manual_ = true;
  const double time_s = Observe().time_s;
  Event("campus_manual", [&](RecordWriter& data) {
    data.Set("course", course_.key);
    data.Set("time_s", time_s);
  });
}

CampusObservationFlight::Projection CampusObservationFlight::Project(double north_m, double east_m, std::size_t segment) const {
  const PlanPoint& a = course_.points.at(segment);
  const PlanPoint& b = course_.points.at(segment + 1);
  const double length = course_.chainage_m[segment + 1] - course_.chainage_m[segment];
  const double along = ClampOf(
      ((north_m - a.north_m) * (b.north_m - a.north_m) + (east_m - a.east_m) * (b.east_m - a.east_m)) / length, 0.0, length);
  const double north = a.north_m + along * (b.north_m - a.north_m) / length;
  const double east = a.east_m + along * (b.east_m - a.east_m) / length;
  return {course_.chainage_m[segment] + along, Hypot(north_m - north, east_m - east)};
}

DroneFlight::Command CampusObservationFlight::HandVelocity(const State& state) const {
  Command command = SteeredVelocity(state, std::nullopt);
  const double speed = Hypot(command.north_mps, command.east_mps);
  if (direct_ && speed > kHandSpeedMps) {
    command.north_mps = command.north_mps * kHandSpeedMps / speed;
    command.east_mps = command.east_mps * kHandSpeedMps / speed;
  }
  return command;
}

DroneFlight::Command CampusObservationFlight::PilotVelocity(const State& state) {
  if (manual_) return HandVelocity(state);
  const CourseStep step = CourseVelocity(state, segment_, place_.progress_m);
  segment_ = step.segment;
  if (step.lapped) ++lap_;
  if (step.ended) {
    at_end_ = true;
    phase_ = FlightPhase::kLanding;
  }
  return step.command;
}

CampusObservationFlight::CourseStep CampusObservationFlight::CourseVelocity(const AircraftState& state, std::size_t segment,
                                                                            double progress_m) const {
  const double n = state.north_m, e = state.east_m, h = state.altitude_m;
  const double climb = ClampOf(course_.cruise_height_m - h, -1.6, 2.2);
  if (segment == 0 && progress_m < 1 && h < course_.cruise_height_m - kClimbedM) {
    return {{ClampOf(-n, -1.0, 1.0), ClampOf(-e, -1.0, 1.0), climb, 0.0}, segment, false, false};
  }
  const auto left = [&] {
    const PlanPoint& corner = course_.points.at(segment + 1);
    return Hypot(corner.north_m - n, corner.east_m - e);
  };
  double remaining = left();
  const bool last = segment + 2 == course_.points.size();
  const bool repeat = last && course_.lakeside && battery_pct_ > kLapBatteryPct;
  bool lapped = false;
  if (remaining < (last && !repeat ? kEndM : kCornerM)) {
    if (!last || repeat) {
      lapped = repeat;
      segment = repeat ? 0 : segment + 1;
      remaining = left();
    } else if (Hypot(state.north_mps, state.east_mps) < kStoppedMps) {
      return {{}, segment, false, true};
    }
  }
  return {FollowSegment(state, climb, remaining, segment), segment, lapped, false};
}

DroneFlight::Command CampusObservationFlight::FollowSegment(const AircraftState& state, double climb_mps, double remaining_m,
                                                            std::size_t segment) const {
  const double n = state.north_m, e = state.east_m;
  const PlanPoint& a = course_.points.at(segment);
  const PlanPoint& b = course_.points.at(segment + 1);
  const double along = Project(n, e, segment).progress_m;
  const double length = course_.chainage_m[segment + 1] - course_.chainage_m[segment];
  const double fraction = MinOf(1.0, (along - course_.chainage_m[segment] + kLookAheadM) / length);
  const double delta_n = a.north_m + fraction * (b.north_m - a.north_m) - n;
  const double delta_e = a.east_m + fraction * (b.east_m - a.east_m) - e;
  const double distance = Hypot(delta_n, delta_e);
  const double speed = MinOf(MinOf(kCourseSpeedMps, remaining_m * .9), 1.25 * distance);
  const double scale = speed / MaxOf(.001, distance);
  const double bearing = Degrees(std::atan2(b.east_m - a.east_m, b.north_m - a.north_m));
  const double yaw = ClampOf((FloorModulo(bearing - state.heading_deg + 180, 360.0) - 180) * .9, -45.0, 45.0);
  return {delta_n * scale, delta_e * scale, climb_mps, yaw};
}

DroneFlight::State CampusObservationFlight::Step(double elapsed_s) {
  const State previous = Observe();
  if (direct_ && phase_ == FlightPhase::kReady && controls_.climb > 0 && !paused_ && battery_pct_ >= kTakeoffBatteryPct) {
    // Set down by hand, it lifts off again on the climb key, the same flight going on.
    const PilotInput held = controls_;
    DroneFlight::Action("takeoff", {});
    controls_ = held;
  }
  State state = DroneFlight::Step(elapsed_s);
  Refresh(state);
  // The shore column stands while the aircraft is still low over its lane (campus_street_traffic.hpp).
  if (traffic_) traffic_->Follow(state.time_s, {state.north_m, state.east_m}, state.altitude_m);
  const double flown = Hypot(state.north_m - previous.north_m, state.east_m - previous.east_m);
  travel_m_ += flown;
  travel_3d_m_ += Hypot(flown, state.altitude_m - previous.altitude_m);
  place_ = Project(state.north_m, state.east_m, segment_);
  // Beside each sample of the flight.
  if (state.time_s != previous.time_s && LastSampleS() == state.time_s) {
    Event("course_sample", [&](RecordWriter& data) {
      data.Set("time_s", state.time_s);
      WriteCourse(state, data);
    });
  }
  return state;
}

DroneFlight::State CampusObservationFlight::Advance(const Command& command, double elapsed_s) {
  State before = Observe();
  std::vector<CameraImuSample> samples;
  samples.reserve(imu_samples_.size());
  State state = camera_drone_->StepCameraImu(command, elapsed_s, samples);
  // Of a step that the aircraft refuses nothing is kept.
  imu_samples_ = std::move(samples);
  command_ = command;
  before_ = std::move(before);
  if (pilot_layer_) pilot_layer_->Follow(command, *before_, state);
  return state;
}

DroneFlight::Command CampusObservationFlight::ForecastCommand(const AircraftState& state, ForecastPlace& place) const {
  if (place.phase == FlightPhase::kTakeoff) {
    if (state.altitude_m < TakeoffHeightM()) return TakeoffClimb(state.altitude_m);
    place.phase = FlightPhase::kFlying;
  }
  if (place.phase == FlightPhase::kLanding) {
    if (Hypot(state.north_mps, state.east_mps) > kStoppedMps) return {};
    return LandingDescent(state.altitude_m);
  }
  if (place.phase != FlightPhase::kFlying) return {};
  if (manual_) {
    // A stick held is held: it turns with the forecast heading.
    State ahead;
    static_cast<AircraftState&>(ahead) = state;
    return HandVelocity(ahead);
  }
  const CourseStep step = CourseVelocity(state, place.segment, Project(state.north_m, state.east_m, place.segment).progress_m);
  place.segment = step.segment;
  if (step.ended) place.phase = FlightPhase::kLanding;
  return step.command;
}

void CampusObservationFlight::MakeForecast(const State& state) {
  if (!response_model_ || !forecasting_ || !before_ || state.grounded || phase_ == FlightPhase::kReady ||
      phase_ == FlightPhase::kCollision) {
    forecast_.reset();
    return;
  }
  const bool due = !forecast_ || state.time_s - forecast_->time_s >= kForecastEveryS - 1e-9;
  if (!due || paused_ || !(state.time_s > before_->time_s)) return;
  ForecastPlace place{phase_, segment_};
  const auto command = [&](const AircraftState& ahead) { return ForecastCommand(ahead, place); };
  Forecast made{.time_s = state.time_s, .altitude_m = RoundToDigits(state.altitude_m, 2)};
  made.points = response_model_->Path(state, command, &*before_, &*pilot_layer_,
                                {.horizon_s = kForecastS, .interval_s = kForecastIntervalS});
  // Where the path first meets a building it ends: the aircraft would strike it there.
  for (std::size_t i = 0; i < made.points.size(); ++i) {
    const FlightForecast::Point& point = made.points[i];
    std::optional<std::string> obstacle = field_.ObstacleAt(point.north_m, point.east_m, point.altitude_m, Reach());
    if (!obstacle || obstacle->empty()) continue;
    made.hazard = {RoundToDigits(static_cast<double>(i + 1) * kForecastIntervalS, 2), std::move(*obstacle)};
    made.points.resize(i + 1);
    break;
  }
  forecast_ = std::move(made);
}

void CampusObservationFlight::SampleActors(const State& state, std::vector<StreetActor>& actors) const {
  if (traffic_) actors = traffic_->Sample(state.time_s);
}

void CampusObservationFlight::Refresh(const State& state) {
  MakeForecast(state);
  if (unseen_) return;
  SampleActors(state, actors_);
}

const std::vector<CameraImuSample>* CampusObservationFlight::CameraImu() const {
  return paused_ || phase_ == FlightPhase::kCollision || !before_ ? nullptr : &imu_samples_;
}

void CampusObservationFlight::WriteCourse(const State& state, RecordWriter& record) const {
  record.Set("id", course_.key);
  record.Set("segment", segment_);
  record.Set("planned_m", course_.LengthM());
  record.Set("road_reference_m", course_.road_reference_m);
  record.Set("progress_m", place_.progress_m);
  record.Set("horizontal_m", travel_m_);
  record.Set("spatial_m", travel_3d_m_);
  record.Set("cross_track_m", place_.cross_track_m);
  record.Set("manual", manual_);
  record.Set("complete", at_end_ && !manual_ && state.grounded);
  if (course_.lakeside) record.Set("lap", lap_);
}

void CampusObservationFlight::WriteCameraImu(RecordWriter& record) const {
  Json::List rows;
  if (const std::vector<CameraImuSample>* const samples = CameraImu()) {
    for (const CameraImuSample& sample : *samples) {
      Json::List row{Json(static_cast<std::int64_t>(sample.sequence)), Json(sample.time_s)};
      for (const double rate : sample.angular_velocity_radps) row.emplace_back(rate);
      for (const double force : sample.specific_force_mps2) row.emplace_back(force);
      rows.emplace_back(std::move(row));
    }
  }
  record.Set("camera_imu", Json(std::move(rows)));
}

void CampusObservationFlight::WriteActors(RecordWriter& record) const {
  Json::List rows;
  for (const StreetActor& actor : actors_) {
    Json::Record row;
    ForEachField(actor, [&row](StreetActorField field, const auto& value) {
      row.Append(std::string(kStreetActorFields[static_cast<std::size_t>(field)]), Json(value));
    });
    rows.emplace_back(std::move(row));
  }
  record.Set("urban_actors", Json(std::move(rows)));
}

void CampusObservationFlight::WriteSnapshot(const State& state, RecordWriter& record) const {
  DroneFlight::WriteSnapshot(state, record);
  WriteCourse(state, *record.Open("urban_course"));
  WriteCameraImu(record);
  record.Set("wind", Json::Object({{"speed_mps", wind_speed_mps_}, {"from_deg", wind_from_deg_}}));
  if (forecast_) {
    const Forecast& forecast = *forecast_;
    Json::List points;
    for (const FlightForecast::Point& point : forecast.points) {
      points.emplace_back(Json::Array({point.north_m, point.east_m, point.altitude_m, point.heading_deg}));
    }
    Json::Record shown{{"time_s", forecast.time_s},
                       {"altitude_m", forecast.altitude_m},
                       {"interval_s", kForecastIntervalS},
                       {"points", Json(std::move(points))}};
    if (forecast.hazard) {
      shown.Append("hazard", Json::Object({{"seconds", forecast.hazard->seconds}, {"obstacle", forecast.hazard->obstacle}}));
    }
    record.Set("forecast", Json(std::move(shown)));
  }
  WriteProcedure(state, record);
  if (HasActors()) WriteActors(record);
}

}  // namespace aerodt::solutions::aam::flight_simulation
