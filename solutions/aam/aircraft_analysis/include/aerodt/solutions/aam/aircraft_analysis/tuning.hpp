#pragma once

// The search for a better controller of a drawn aircraft: candidates with other settings fly the same four trials, every flight
// is measured, and the best of them is chosen that flies nothing worse than the unchanged aircraft.
//
// The unchanged aircraft is always candidate zero. All candidates must face the same commands, atmosphere, mass, actuator
// limits and cold start. No credit for a flight with an engine out is inferred from these healthy-aircraft runs.
//
//   const TuningStudy study = Tune(design, {.height_m = 10.}, family);
//   study.Chosen().aircraft

#include <array>
#include <cstddef>
#include <functional>
#include <optional>
#include <span>
#include <vector>

#include "aerodt/foundation/records/json.hpp"
#include "aerodt/models/electric_lab/design.hpp"
#include "aerodt/solutions/aam/aircraft_analysis/flight_grade.hpp"
#include "aerodt/solutions/aam/aircraft_analysis/trials.hpp"

namespace aerodt::solutions::aam::aircraft_analysis {

// ------------------------------------------------------------------------------------------------ settings

// The three numbers of a design its controller is tuned by.
struct ControllerSetting {
  double response{};
  double damping{};
  double velocity_gain{};

  [[nodiscard]] static ControllerSetting Of(const models::electric_lab::ElectricDesign& design);
  // The design with this setting, checked again: std::invalid_argument when a number is outside of its limits.
  [[nodiscard]] models::electric_lab::ElectricDesign PutInto(const models::electric_lab::ElectricDesign& design,
                                                             const models::electric_lab::DesignFamily& family) const;

  [[nodiscard]] foundation::records::Json ToRecord() const;
  friend bool operator==(const ControllerSetting&, const ControllerSetting&) = default;
};

// Cross the bandwidth, damping and velocity-loop axes before refining the measured optimum. Keep spare seeds for an aircraft
// already using one.
inline constexpr std::array<ControllerSetting, 9> kSettingSeeds{{{1.25, 1.14, 1.68},
                                                                 {1.48, 1.12, 1.85},
                                                                 {1.5, .93, 2.5},
                                                                 {1.65, 1., 1.32},
                                                                 {.80, 1.02, 1.3},
                                                                 {1.12, .91, 1.85},
                                                                 {1., .85, 1.6},
                                                                 {1.32, 1.12, 2.4},
                                                                 {1.35, .9, 2.25}}};

// ------------------------------------------------------------------------------------------------ a flight, measured

// The scores have no dimension. The raw quantities stand beside them.
struct SceneMeasure {
  // What the scene is about, over the time since it began: the speed or the place that was asked for and the one that was
  // flown.
  struct PlotPoint {
    double time_s{};
    double flown{};
    double target{};
  };

  Manoeuvre scene{};
  FlightGrade grade{};
  std::optional<TrialFailure> failure{};
  double bank_rate_rms_dps{};
  double saturated_share{};  // of the time that a drive spent at its limit
  double cross_m{};          // the farthest from the line
  std::optional<double> pad_error_m{};
  std::optional<double> cruise_mps{};
  std::optional<double> cruise_rms_mps{};  // off the cruise speed; nothing for a scene without a cruise
  double max_tilt_deg{};
  double tracking_rms{};           // of the plot, at the full rate
  std::vector<PlotPoint> plot{};   // decimated to about 200 points; the last one is always there
  std::vector<TrialStage> stages{};

  [[nodiscard]] foundation::records::Json ToRecord() const;
};
[[nodiscard]] SceneMeasure Measure(const TrialRun& run, double target_speed_mps);

// ------------------------------------------------------------------------------------------------ candidates compared

// Whether nothing was bought dearly: an improvement in a single short manoeuvre cannot buy a failed landing, significantly
// worse tracking, or a much larger attitude excursion. The flights are of the same scenes in the same order.
[[nodiscard]] bool Guarded(std::span<const FlightGrade> baseline, std::span<const FlightGrade> flights);

// Of several flights together: the worst one counts a quarter on top of the mean.
[[nodiscard]] double ScoreOf(std::span<const FlightGrade> flights);

// How a candidate stands after its flights.
struct CandidateRank {
  std::size_t index{};
  ControllerSetting setting{};
  double score{};
  int passed{};     // how many of its flights
  bool eligible{};  // guarded against the unchanged aircraft

  [[nodiscard]] static CandidateRank Of(std::size_t index, const ControllerSetting& setting,
                                        std::span<const FlightGrade> baseline, std::span<const FlightGrade> flights);
  // Eligible ones first, then those with more flights that passed, then the better score.
  [[nodiscard]] bool IsBetterThan(const CandidateRank& other) const;
};

// ------------------------------------------------------------------------------------------------ the search

inline constexpr std::array kTuningScenes{Manoeuvre::kStep, Manoeuvre::kGust, Manoeuvre::kLanding, Manoeuvre::kMission};
inline constexpr std::size_t kTuningCandidates = 8;

struct TuningStudy {
  struct Candidate {
    models::electric_lab::ElectricDesign aircraft{};
    std::vector<SceneMeasure> scenes{};  // in the order of kTuningScenes
    CandidateRank rank{};
  };

  std::vector<Candidate> candidates{};
  std::size_t selected{};
  double simulated_s{};  // of flight
  double elapsed_s{};    // by the clock on the wall

  [[nodiscard]] const Candidate& Chosen() const { return candidates[selected]; }
  [[nodiscard]] foundation::records::Json ToRecord() const;
};

// Told after every flight.
struct TuningProgress {
  std::size_t candidate{};  // from one, as `completed`
  std::size_t completed{};  // flights of all candidates
  Manoeuvre scene{};
  bool passed{};
};
using ReportTuning = std::function<void(const TuningProgress&)>;

// Flies a candidate, counted from zero, through a scene and measures the flight.
using FlyTuningScene =
    std::function<SceneMeasure(std::size_t candidate, const models::electric_lab::ElectricDesign& aircraft, Manoeuvre scene)>;

// The flights go one after the other: what the next candidate is depends on those before. Throws std::invalid_argument, with
// the text for the screen, when no candidate flies all four scenes, and what `fly` and `report` throw.
[[nodiscard]] TuningStudy SearchSetting(const models::electric_lab::ElectricDesign& design,
                                        const models::electric_lab::DesignFamily& family, const FlyTuningScene& fly,
                                        const ReportTuning& report = {});

// The search with the trials of this laboratory.
[[nodiscard]] TuningStudy Tune(const models::electric_lab::ElectricDesign& design, const TrialOptions& options,
                               const models::electric_lab::DesignFamily& family, const ReportTuning& report = {});

}  // namespace aerodt::solutions::aam::aircraft_analysis
