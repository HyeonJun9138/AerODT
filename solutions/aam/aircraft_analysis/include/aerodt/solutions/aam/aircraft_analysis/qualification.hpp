#pragma once

// The large study of a controller for one saved aircraft: thirty settings fly ten scenes each, and the best four are tried in
// five more scenes that had no part in choosing them. A few hundred flights, always the same ones for the same aircraft.
//
//   const ControllerStudy study = StudyController(design, family);
//   if (study.selected) study.candidates[*study.selected].aircraft

#include <array>
#include <cstddef>
#include <functional>
#include <optional>
#include <span>
#include <string_view>
#include <vector>

#include "aerodt/engine/control/electric_design.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/electric_lab/design.hpp"
#include "aerodt/solutions/aam/aircraft_analysis/flight_grade.hpp"
#include "aerodt/solutions/aam/aircraft_analysis/pilot_check.hpp"
#include "aerodt/solutions/aam/aircraft_analysis/trials.hpp"
#include "aerodt/solutions/aam/aircraft_analysis/tuning.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

// ------------------------------------------------------------------------------------------------ scenes

// A trial, or the flight of the practice room's pilot.
struct StudyScene {
  std::optional<Manoeuvre> trial{};  // nothing: the pilot flies
  TrialOptions options{};            // of the trial
  PilotConditions pilot{};

  [[nodiscard]] std::string_view Name() const;  // "step", "pilot"
};

// Independent disturbances, cold starts and pilot reversals. Holdouts are not used to choose the next gains. A motor-out is
// deliberately a separate test. The first four are the scenes of tuning.hpp.
inline constexpr std::array<StudyScene, 10> kSearchScenes{{
    {.trial = Manoeuvre::kStep},
    {.trial = Manoeuvre::kGust},
    {.trial = Manoeuvre::kLanding},
    {.trial = Manoeuvre::kMission},
    {},
    {.trial = Manoeuvre::kGust, .options = {.wind_speed_mps = 2., .wind_azimuth_deg = 90.}},
    {.trial = Manoeuvre::kStep, .options = {.temperature_c = 35., .elevation_m = 600.}},
    {.trial = Manoeuvre::kLanding, .options = {.wind_speed_mps = 2., .wind_elevation_deg = 30.}},
    {.trial = Manoeuvre::kMission, .options = {.wind_speed_mps = 2., .wind_azimuth_deg = 0.}},
    {.pilot = {.heading_deg = -65., .wind_ned_mps = {1.2, -2., .4}}},
}};
inline constexpr std::array<StudyScene, 5> kHoldoutScenes{{
    {.pilot = {.heading_deg = 132., .wind_ned_mps = {-1., 2., -.5}}},
    {.trial = Manoeuvre::kGust, .options = {.wind_speed_mps = 1., .wind_azimuth_deg = 135., .wind_elevation_deg = 15.}},
    {.trial = Manoeuvre::kLanding,
     .options = {.temperature_c = -10., .elevation_m = 300., .wind_speed_mps = 2.5, .wind_azimuth_deg = -110.}},
    {.trial = Manoeuvre::kStep,
     .options = {.temperature_c = 27., .elevation_m = 900., .wind_speed_mps = 1.5, .wind_azimuth_deg = 25.}},
    {.trial = Manoeuvre::kMission, .options = {.temperature_c = 25., .wind_speed_mps = 1., .wind_azimuth_deg = 70.}},
}};

// The grade a flight is compared by, and what the screen shows of it.
struct StudyFlight {
  FlightGrade grade{};
  foundation::records::Json record{};
};
[[nodiscard]] StudyFlight FlyThrough(const models::electric_lab::ElectricDesign& aircraft, const StudyScene& scene);

// ------------------------------------------------------------------------------------------------ the study

inline constexpr std::size_t kStudyCandidates = 30;
inline constexpr std::size_t kStudyFinalists = 4;
inline constexpr std::size_t kStudyFlights = kStudyCandidates * kSearchScenes.size() + kStudyFinalists * kHoldoutScenes.size();

struct ControllerStudy {
  struct Candidate {
    models::electric_lab::ElectricDesign aircraft{};
    std::vector<StudyFlight> flights{};  // of the search; behind them, for a finalist, those of the holdout
    CandidateRank rank{};
    // Of a finalist: whether it was as good in the holdout too, and how many scenes of it were flown well.
    std::optional<bool> validated{};
    int verified{};
  };

  std::vector<Candidate> candidates{};
  std::optional<std::size_t> selected{};  // nothing when no finalist was validated
  double before{};                        // the scores over all flights of the unchanged aircraft
  double after{};                         // and of the selected one
  engine::control::DesignGains gains{};   // of the selected one
  std::size_t flights{};
  double simulated_s{};  // of flight
  double elapsed_s{};    // by the clock on the wall

  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// Told after every flight.
struct StudyProgress {
  std::size_t completed{};  // flights, of kStudyFlights
  std::size_t candidate{};  // from one
  const StudyScene* scene{};
  bool passed{};
  bool holdout{};
};
using ReportStudy = std::function<void(const StudyProgress&)>;

// Flies a candidate, counted from zero, through a scene.
using FlyStudyScene = std::function<StudyFlight(std::size_t candidate, const models::electric_lab::ElectricDesign& aircraft,
                                                const StudyScene& scene)>;

// The aircraft with the next setting to try: the seeds of tuning.hpp first, then steps away from the best so far along one of
// its three numbers, large ones before small ones.
[[nodiscard]] models::electric_lab::ElectricDesign NextStudyCandidate(const models::electric_lab::ElectricDesign& design,
                                                                      std::span<const CandidateRank> ranks,
                                                                      const models::electric_lab::DesignFamily& family);

// The flights go one after the other, those of the holdout last. Throws what `fly` and `report` throw.
[[nodiscard]] ControllerStudy StudyController(const models::electric_lab::ElectricDesign& design,
                                              const models::electric_lab::DesignFamily& family, const ReportStudy& report = {},
                                              const FlyStudyScene& fly = {});

}  // namespace aerodt::solutions::aam::aircraft_analysis
