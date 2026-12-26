#pragma once

// A flight test between two vertiports whose mission profile is chosen, not fixed.
//
//   ProfileFlight flight(kp2, site, profile, plan, course.waypoints, {.buildings = RouteField(...), .stopping = tables,
//                                                                     .route_length_m = 14200.0});
//   flight.Action("takeoff", {});
//   while (flight.Stage() != TestStage::kComplete && flight.Stage() != TestStage::kFailed) flight.Step(0.04);
//
// The procedure is the one the Seoul route flies (stand by, climb on the rotors, hover, convert, cruise, return to the hover,
// land), with the heights of each part, the height the aircraft holds or changes through the conversion, the cruise speed and
// the way each conversion is flown taken from a plan. The controller still owns stability and allocation: the plan only chooses
// references it already accepts and the height the mission asks for. The heights kept over the buildings are the flight's own.
//
//   flight_profile.cpp           the preparation, the wind, a step
//   flight_profile_guidance.cpp  what each stage asks of the controller
//   flight_profile_heights.cpp   the heights over the buildings, the braking and the drawn track

#include <array>
#include <cstdint>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/solutions/aam/aircraft_analysis/flight_plan.hpp"
#include "aerodt/solutions/aam/aircraft_analysis/route_obstacles.hpp"
#include "aerodt/solutions/aam/aircraft_analysis/stopping.hpp"
#include "aerodt/solutions/aam/flight_simulation/vdt_flight.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

struct ProfileFlightOptions {
  flight_simulation::VdtFlightOptions flight{};
  std::shared_ptr<const ObstacleField> buildings;        // under the route; none: open ground
  std::shared_ptr<const StoppingDistances> stopping{};  // none: every return brakes by its nominal deceleration
  double route_length_m{};                              // from corner to corner
  std::optional<std::string> controller_name{};         // of a stored controller
  foundation::records::Json controller{};               // and its preset
};

// What a KP-2 has for gusts and for its range, from the profile of its control. RouteHandling has what every route flies with.
struct ProfileHandling {
  struct YawAssist {
    double gain_per_s{};
    double limit_deg_s{};
  };
  // In a wind that veers and is stronger than the run-up: recover drift before the next gust.
  struct StrongWindDeparture {
    double wind_filter_s{3.0};
    std::optional<double> yaw_limit_deg_s;
    double position_speed_mps{2.0};
    double runup_airspeed_share{};
    double alignment_deg{};
    bool track_filtered_wind{};
    std::optional<YawAssist> turbulence_yaw;
  };
  struct StrongWindLanding {
    double heading_gain_per_s{};
    double max_tilt_deg{};
    double full_downflow_mps{};
    double position_gain_per_s{};
    double position_speed_mps{};
    double upwind_mps{};
    double min_recovery_height_m{};
    double alignment_deg{};
    double drift_mps{};
    double flare_gain_per_s{};
    double min_sink_mps{.18};
    double max_sink_mps{1.25};
  };
  // Some front thrust holds the station without pitching the wing down.
  struct HoverTiltTrim {
    double start_mps{};
    double full_mps{};
    double full_downflow_mps{};
    double approach_height_gain_per_s{};
    double approach_descent_mps{};
  };
  struct RouteEnergy {
    double current_at_20_mps_a{};
    double current_at_22_mps_a{};
    double terminal_reserve_share{};
  };
  // A pack that cannot give more than this does not climb back after a sink over the pad.
  struct LandingReserve {
    double min_power_w{};
    double settle_s{};
  };

  std::optional<StrongWindDeparture> strong_wind_departure;
  std::optional<StrongWindLanding> strong_wind_landing;
  std::optional<HoverTiltTrim> hover_tilt_trim;
  std::optional<RouteEnergy> route_energy;
  // In turbulence that is strong for the aircraft.
  double downflow_sigma{0.0};
  std::optional<double> entry_wind_filter_s;
  std::optional<LandingReserve> landing_reserve;
  std::optional<double> downflow_allowance_mps;  // a downdraft it recovers from without extra height

  [[nodiscard]] static ProfileHandling FromRecord(const foundation::records::Json& profile);
};

// What the display and the result say of the buildings: how many, the tallest under the track, and what the plan was raised to.
struct ObstacleSummary {
  std::size_t buildings{};
  bool missing{};
  bool covered{};
  std::optional<std::string> fetched;
  double clearance_m{kClearanceM};
  std::vector<TallBuilding> tallest;
  double transition_height_m{};
  bool raised{};

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

class ProfileFlight : public flight_simulation::VdtFlight {
 public:
  using TrackPoint = std::array<double, 3>;  // north, east, height

  ProfileFlight(std::shared_ptr<engine::runtime::FlownKp2> aircraft, flight_simulation::FlightSite site,
                flight_simulation::FlightProfile profile, FlightPlan plan,
                std::vector<flight_simulation::RouteWaypoint> waypoints, ProfileFlightOptions options);

  void Action(std::string_view action, const foundation::records::Json& value) override;
  void ChangeWind(const foundation::records::Json& setting) override;
  State Step(double elapsed_s) override;
  void WriteSnapshot(const State& state, foundation::records::RecordWriter& record) const override;
  void WriteStep(const State& state, foundation::records::RecordWriter& record) const override;

  [[nodiscard]] const FlightPlan& Plan() const { return plan_; }
  // The ground track drawn at the heights the flight means to keep: up to the transition height, the climb on the wing to
  // cruise, the descent to the arrival height before the braking point, and over every building by its clearance.
  [[nodiscard]] std::vector<TrackPoint> PlannedTrack();
  [[nodiscard]] ObstacleSummary Obstacles() const;
  [[nodiscard]] double StartHeightM() const { return start_height_m_; }
  // The height asked for by the last command, for the record. Nothing on the ground and where a stage asks for none.
  [[nodiscard]] std::optional<double> HeightReferenceM() const { return height_ref_m_; }
  [[nodiscard]] bool DepartsUpwind() const { return wind_departure_; }

 protected:
  [[nodiscard]] Command RouteCommand(const State& state) override;
  [[nodiscard]] double StageTimeoutS() const override;
  void CheckBuildings(const State& state, const State& before) override;

 private:
  friend struct ProfileFlightProbe;  // the checks place a flight and ask its parts one by one (bindings/flight_profile.cpp)

  using LegGuidance = flight_simulation::LegGuidance;
  using LevelOffset = flight_simulation::LevelOffset;
  using LevelVelocity = flight_simulation::LevelVelocity;
  using TestStage = flight_simulation::TestStage;
  using Method = engine::control::TransitionMethod;

  // ---- flight_profile.cpp
  void SelectConversions(const foundation::records::Json& controller, const std::optional<std::string>& name);
  void PlanSpeeds(double route_length_m);
  void PlanHeights(double approach_side_m);
  void ConsiderCorrections();  // after a change of the wind
  [[nodiscard]] double SpreadDownflowMps() const;
  // Extra height to level off in a downdraft beyond the recovery envelope.
  [[nodiscard]] double DownflowHeightM(double down_mps) const;
  void CheckDepartureEnergy();
  void WatchWind(const State& state, double elapsed_s);
  void MeasureRoute(const State& state);

  // ---- flight_profile_guidance.cpp
  struct Look;     // what the guidance of a stage reads again and again
  struct Arrival;  // the way to the pad
  [[nodiscard]] Command StageCommand(const State& state);
  [[nodiscard]] Command Depart(const State& state, const Look& look);
  [[nodiscard]] Command FlyLegs(const State& state, const Look& look);
  [[nodiscard]] double ConversionHeight(const State& state, const Look& look);
  struct CruiseHeights;
  [[nodiscard]] CruiseHeights HeightsOnWing(const Look& look, double distance_m);
  void BeginRecovery(const State& state, const Look& look, double height_m);
  [[nodiscard]] Arrival ArrivalAt(const State& state) const;
  [[nodiscard]] Command Recover(const State& state, const Look& look, const Arrival& arrival);
  [[nodiscard]] Command DescendOnRotors(const State& state, const Look& look, const Arrival& arrival);
  [[nodiscard]] Command ApproachPad(const State& state, const Look& look, const Arrival& arrival);
  [[nodiscard]] Command Land(const State& state, const Arrival& arrival);
  // Trims against a downdraft without pitching the wing further into it.
  [[nodiscard]] Command LandInGust(const State& state, const Arrival& arrival);
  void TrimInHeadwind(const State& state);
  // Keeps a gust-driven turn on the same wind estimate as the wing controller.
  [[nodiscard]] LegGuidance ProfileLeg(const State& state) const;
  // Commits to an upwind hover if turning to the route would expose the wing broadside beyond run-up speed.
  [[nodiscard]] double HoverDepartureHeading(const State& state);
  // Builds ground speed along the first leg on the rotors. Nothing when the selected tilt may start.
  [[nodiscard]] std::optional<Command> RunUp(const State& state, double heading_deg, double speed_mps, double height_m,
                                             bool diagonal);
  // The horizontal wind observed, low-passed on simulation time so that the nose does not chase each gust: north, east.
  std::array<double, 2> DepartureWind(const State& state);

  // ---- flight_profile_heights.cpp
  [[nodiscard]] double WingApproachHeight(double entry_m, double distance_to_level_m) const;
  // Leads the height loop by its measured response time while the nacelles move. A paused or staged tilt holds the
  // corresponding height.
  [[nodiscard]] double TiltReferenceM(double start_m, double end_m, double fraction, double now_s);
  // The height asked for on the way to a target, moving at the allowed rate from where the aircraft was.
  double RampedHeight(double target_m, const State& state, double rate_mps);
  // How far along the flown track the aircraft is (searched near where it last was).
  double TrackPosition(const State& state);
  // The height to keep over what is under the aircraft and where it will be in a few seconds, wherever that is: the course's
  // own heights assume it is on its track, and a wide bend or a crosswind takes it off.
  double LocalFloor(const State& state);
  // The height to keep on the rotors from here to the pad, over the buildings between (the decks excepted).
  double PadFloor(const State& state);
  [[nodiscard]] const std::optional<StoppingTable>& Stopping(Method method);
  // The controller's excursion limit holds even when the route supplies its own vertical reference.
  [[nodiscard]] double PathOffset(double remaining_m) const;
  // Reserves the measured stop on the straight after the last turn, while still on the wing.
  [[nodiscard]] double FinalAirspeed(Method method);
  // Keeps wing control through the last bend. The rest of the gust reserve stays in metres.
  [[nodiscard]] double ApproachInGust() const;
  // The mean wind along the last leg, positive behind the aircraft.
  [[nodiscard]] double TailwindMps() const;
  // Anticipates the final tangent only inside the roll-out and braking envelopes.
  [[nodiscard]] bool CapturesFinal(const State& state, double speed_mps, double to_exit_m, Method method);
  // How far before the pad the reconversion begins, from the measured stopping distance of the method.
  [[nodiscard]] double BrakingDistance(double speed_mps, Method method);
  // The velocity asked for while braking. Fast, the method's own braking (the zero-velocity command it was measured with): a
  // held speed there let a method that keeps its nacelles forward speed up past the pad. Late in the stop, on the rotors,
  // toward the pad at no more than the speed from which the measured stop ends at it, a reference that only falls: it finishes a
  // short stop and trims a long one.
  [[nodiscard]] LevelVelocity BrakingVelocity(const State& state, const LevelOffset& stop, Method method);

  FlightPlan plan_;
  ProfileHandling gusts_;
  std::shared_ptr<const ObstacleField> buildings_;
  std::shared_ptr<const StoppingDistances> stopping_;
  std::map<Method, std::optional<StoppingTable>> stop_tables_;
  std::shared_ptr<const RouteHeights> heights_;

  // The course and its times.
  std::vector<double> leg_lengths_m_;
  double final_north_{};  // of the last leg, a unit vector
  double final_east_{};
  double runup_mps_{};
  double wing_climb_mps_{};
  double wing_descent_mps_{};
  double cruise_timeout_s_{};
  double climb_timeout_s_{};
  double route_time_s_{};

  // The heights and speeds planned before the flight.
  double nominal_hover_m_{};
  double start_height_m_{};
  double nominal_approach_mps_{};
  double approach_speed_mps_{};
  double approach_level_from_m_{};
  double rotor_approach_m_{};  // flown on the rotors before the pad
  double final_crosswind_mps_{};
  // A calibration flight brakes this far from the pad with the zero-velocity command alone.
  std::optional<double> brake_from_m_;

  // The corrections that count in the present wind.
  const ProfileHandling::StrongWindDeparture* departure_correction_{};
  const ProfileHandling::YawAssist* departure_yaw_{};
  const ProfileHandling::StrongWindLanding* landing_correction_{};
  const ProfileHandling::HoverTiltTrim* hover_tilt_trim_{};

  // What the flight has met.
  bool wind_departure_{};
  bool approaching_{};  // slowed to the approach speed
  double approach_gust_mps_{};
  double downflow_margin_m_{};
  double next_wind_sample_s_{};
  struct WindSample {
    double time_s{};
    double north_mps{};
    double east_mps{};
  };
  WindSample wind_sample_;
  struct EntryWind {
    double time_s{};
    double along_mps{};
  };
  std::optional<EntryWind> entry_wind_;

  // References that go on from one command to the next.
  std::optional<double> height_ref_m_;
  struct HeightRamp {
    double time_s{};
    double height_m{};
  };
  std::optional<HeightRamp> height_ramp_;
  struct TiltSample {
    double time_s{};
    double progress{};
    double rate_per_s{};
    double reference{};
  };
  std::optional<TiltSample> tilt_sample_;
  double rotor_descent_gradient_{};
  std::optional<double> brake_ref_mps_;      // the falling speed reference of the last part of braking
  std::optional<double> recover_floor_m_;  // kept over the buildings through the reconversion
  std::optional<double> along_m_;
  std::optional<std::pair<std::array<std::int64_t, 2>, double>> pad_floor_;  // for the place it was worked out at
  struct LocalFloorHeld {
    double until_s{-1.0};
    double floor_m{};
  };
  LocalFloorHeld local_floor_;
};

}  // namespace aerodt::solutions::aam::aircraft_analysis
