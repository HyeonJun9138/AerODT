#pragma once

// A flight along a mapped street of the campus, 4 to 30 m over its road users, for the pictures of its cameras.
//
//   CampusObservationFlight flight(drone, site, profile, scenario, {.course = course, .traffic = traffic, .response = response});
//   flight.Action("takeoff", {});
//   for (;;) flight.Step(0.04);
//
// It flies its course by itself until the pilot moves a stick; from then on it is flown by hand. StartAirborne begins with the
// pilot's flight in a hover at the course height.

#include <cstddef>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "aerodt/engine/contracts/velocity_runtime.hpp"
#include "aerodt/engine/simulation/campus_street_traffic.hpp"
#include "aerodt/solutions/aam/flight_simulation/campus_course.hpp"
#include "aerodt/solutions/aam/flight_simulation/drone_flight.hpp"
#include "aerodt/solutions/aam/flight_simulation/flight_forecast.hpp"

namespace aerodt::solutions::aam::flight_simulation {

// Flown by hand over the streets it goes no faster than the course is flown.
inline constexpr double kHandSpeedMps = 6.0;

struct CampusFlightOptions {
  FlightOptions flight{};
  CampusCourse course{};
  // The road users under it; none is an empty street.
  std::shared_ptr<engine::simulation::CampusStreetTraffic> traffic{};
  engine::contracts::WindVelocity wind_ned_mps{};
  // The response fitted for the aircraft. Without one the flight makes no forecast.
  std::optional<FlightResponse> response{};
};

class CampusObservationFlight : public DroneFlight {
 public:
  // The forecast: where the command in hand takes the flight over the next seconds, said every quarter second of them and
  // made anew every tenth of a second of flight.
  static constexpr double kForecastS = 5.0;
  static constexpr double kForecastIntervalS = .25;
  static constexpr double kForecastEveryS = .1;

  struct Forecast {
    double time_s{};      // when it was made ...
    double altitude_m{};  // ... and the height the flight then had
    std::vector<FlightForecast::Point> points;
    // Where the path ends at a building.
    struct Hazard {
      double seconds{};
      std::string obstacle;
    };
    std::optional<Hazard> hazard;
  };

  CampusObservationFlight(std::shared_ptr<engine::contracts::CameraDroneRuntime> runtime, FlightSite site, FlightProfile profile,
                          FlightScenario scenario, CampusFlightOptions options);

  void SetInput(const foundation::records::Json& axes) override;
  void Action(std::string_view action, const foundation::records::Json& value) override;
  // Begins in a hover at the course height over the launch point, the pilot's to fly from the first state. The take-off and the
  // climb are flown here, before anything is shown. Road traffic runs on the flight's clock, so it has simply been going for
  // those few seconds.
  void StartAirborne();
  State Step(double elapsed_s) override;
  // Step makes ready what WriteSnapshot shows of its state: a new forecast when one is due, and the road users of the moment.
  // This is for a picture of any other state.
  void Refresh(const State& state);
  void WriteSnapshot(const State& state, foundation::records::RecordWriter& record) const override;

  [[nodiscard]] const CampusCourse& Course() const { return course_; }
  [[nodiscard]] std::size_t Segment() const { return segment_; }
  // Metres flown over the ground.
  [[nodiscard]] double TravelM() const { return travel_m_; }
  [[nodiscard]] bool Forecasting() const { return forecasting_; }
  void SetForecasting(bool forecasting) { forecasting_ = forecasting; }
  // Every reading of the camera's inertial sensor during the last step; none while the flight stands still.
  [[nodiscard]] const std::vector<engine::contracts::CameraImuSample>* CameraImu() const;
  [[nodiscard]] const std::vector<engine::simulation::StreetActor>& Actors() const { return actors_; }

 protected:
  // What the forecast has reached of the flight's procedure while it asks it for commands.
  struct ForecastPlace {
    FlightPhase phase{};
    std::size_t segment{};
  };
  struct Projection {
    double progress_m{};     // along the course
    double cross_track_m{};  // beside it
  };

  [[nodiscard]] Command PilotVelocity(const State& state) override;
  [[nodiscard]] State Advance(const Command& command, double elapsed_s) override;
  // The velocity command the flight would give at a forecast state: its guidance as it stands, asked without changing it.
  [[nodiscard]] virtual Command ForecastCommand(const engine::contracts::AircraftState& state, ForecastPlace& place) const;
  // Whether there are road users at all, and who is where at this moment.
  [[nodiscard]] virtual bool HasActors() const { return traffic_ != nullptr; }
  virtual void SampleActors(const State& state, std::vector<engine::simulation::StreetActor>& actors) const;
  // The members of the picture: what a procedure of its own adds, and two long tables, which a binding writes in its own way.
  virtual void WriteProcedure(const State& /*state*/, foundation::records::RecordWriter& /*record*/) const {}
  virtual void WriteCameraImu(foundation::records::RecordWriter& record) const;
  virtual void WriteActors(foundation::records::RecordWriter& record) const;

  [[nodiscard]] Projection Project(double north_m, double east_m, std::size_t segment) const;
  // Along a segment at up to 6 m/s, slower towards its end at `remaining_m`.
  [[nodiscard]] Command FollowSegment(const engine::contracts::AircraftState& state, double climb_mps, double remaining_m,
                                      std::size_t segment) const;

  CampusCourse course_;
  std::size_t segment_{};
  bool at_end_{};
  Command command_;  // of the last step

 private:
  struct CourseStep {
    Command command;
    std::size_t segment{};  // the one it is then on
    bool lapped{};
    bool ended{};
  };

  [[nodiscard]] Command HandVelocity(const State& state) const;
  // The course's velocity command at a state on its `segment`. Nothing of the flight is changed: the forecast asks it too.
  [[nodiscard]] CourseStep CourseVelocity(const engine::contracts::AircraftState& state, std::size_t segment,
                                          double progress_m) const;
  void RestartCourse(bool manual);
  void MakeForecast(const State& state);
  void WriteCourse(const State& state, foundation::records::RecordWriter& record) const;

  std::shared_ptr<engine::contracts::CameraDroneRuntime> camera_drone_;
  std::shared_ptr<engine::simulation::CampusStreetTraffic> traffic_;
  // As it is said to the screen: its speed and the bearing it blows from.
  double wind_speed_mps_{};
  double wind_from_deg_{};

  // The pilot layer followed beside the aircraft, so that a forecast starts from the command it really has in hand.
  std::optional<FlightForecast> response_model_;
  std::optional<PilotLayer> pilot_layer_;
  bool forecasting_{true};
  // What the picture shows: nothing on the ground, after a collision or for an aircraft without a fitted response.
  std::optional<Forecast> forecast_;
  std::optional<State> before_;  // the last step

  std::vector<engine::contracts::CameraImuSample> imu_samples_;
  std::vector<engine::simulation::StreetActor> actors_;
  int lap_{1};
  double travel_m_{};
  double travel_3d_m_{};
  Projection place_;
  bool manual_{};
  // Flown by hand from the start (StartAirborne): the course is never flown for it.
  bool direct_{};
  // The hidden climb of StartAirborne: nobody looks.
  bool unseen_{};
};

}  // namespace aerodt::solutions::aam::flight_simulation
