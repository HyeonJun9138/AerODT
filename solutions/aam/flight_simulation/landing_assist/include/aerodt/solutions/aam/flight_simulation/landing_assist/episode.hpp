#pragma once

// One approach, frame by frame: the scene, the sensors, the perception, the judgement, and the truth.
//
// Each frame (five a second, the sensors' rate) holds what the cabin display draws: the vehicle's pose, the grid's state for
// every cell (unknown, remembered, fresh, off the deck) with its obstacle probability and height, the returns delivered in that
// frame, the objects, the guidance, each sensor's state and data age, the alerts, and the simulation's truth for comparison and
// verification. Sweeps reach perception only when their latency has passed.
//
//   LandingFlight flight(approach);                    // scene, approach, conditions, site, rig
//   while (auto frame = flight.Next()) Show(*frame);

#include <array>
#include <cstdint>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "aerodt/engine/contracts/landing_assist.hpp"
#include "aerodt/engine/simulation/landing_assist/approach.hpp"
#include "aerodt/engine/simulation/landing_assist/scene.hpp"
#include "aerodt/engine/simulation/landing_assist/sensors.hpp"
#include "aerodt/engine/simulation/landing_assist/site.hpp"
#include "aerodt/foundation/random/numpy_generator.hpp"
#include "aerodt/intelligence/prediction/landing_assist/deck_objects.hpp"
#include "aerodt/intelligence/prediction/landing_assist/map_structures.hpp"
#include "aerodt/intelligence/prediction/landing_assist/observation_grid.hpp"
#include "aerodt/intelligence/prediction/landing_assist/obstacle_cells.hpp"
#include "aerodt/intelligence/prediction/landing_assist/pad_guidance.hpp"

namespace aerodt::solutions::aam::flight_simulation::landing_assist {

namespace perception = intelligence::prediction::landing_assist;
namespace deck = engine::simulation::landing_assist;

// The most returns a frame shows.
inline constexpr std::size_t kMaxPoints = 1600;
// A cell is reported as an obstacle only after this many frames in a row (0.4 s at 5 Hz) of being judged one: dust and rain
// make a cell look raised for a frame or two, a real object stays.
inline constexpr int kStableFrames = 3;
// ...and once reported it is withdrawn only when enough has been seen of the cell without it: this many frames judged empty,
// and this many returns in them. A close look gives that in half a second; a far sensor's sparse rays, which pass either side
// of a thin thing, take seconds to add up to it; a cell no sensor returns from keeps what was found there. (Tried first,
// 2026-11-23: frames alone lost a person the moment only the far lidar could see his cell; "only a close look clears" kept
// false cells for good wherever the belly camera was out, 54% and 99% false alarm on two held approaches.)
inline constexpr int kClearFrames = 3;
inline constexpr double kClearReturns = 15.0;
// The generative model is run once a second (every fifth frame): what it draws changes slowly.
inline constexpr int kGenerateEvery = 5;

enum class CellState : std::uint8_t { kUnknown, kRemembered, kFresh, kOffDeck };

// ---- the seats of the networks

// What a deck-wide network is told beside the features of the cells.
struct DeckContext {
  const perception::CellMask* measured{};
  const perception::CellMask* fresh{};
  const perception::CellMask* seen{};
  const perception::CellMask* known{};
  const perception::CellMask* deck{};
  const std::vector<float>* radial{};  // distance of the cell from the pad over 32 m
  double vehicle_height{};             // over 30 m
};

struct DeckAnswer {
  std::vector<float> probability;                 // of an obstacle, for every cell
  std::vector<perception::ClassScores> classes;
};

// A network that judges the whole deck at once: obstacle and kind for every cell.
class DeckNetwork : public perception::CellClassVotes {
 public:
  [[nodiscard]] virtual DeckAnswer Predict(const std::vector<perception::CellFeatures>& features,
                                           const DeckContext& context) = 0;
};

// What the generative model is told, one figure a cell.
struct SceneCondition {
  std::vector<float> memory_height;
  std::vector<float> memory_probability;
  std::vector<float> persistence;
  std::vector<float> elevated_share;
  std::vector<float> returns;
  std::vector<float> age;
  std::vector<float> prior_height;
  std::vector<float> vehicle_height;
  std::vector<float> vehicle_distance;
  DeckContext context;
};

// The mean height of the draws (m), the share of them with something there, and their spread (m).
struct SceneEstimate {
  std::vector<float> height_m;
  std::vector<double> share;
  std::vector<float> spread_m;
};

// A generative model that estimates what was not seen. It draws from a stream of its own.
class SceneGenerator {
 public:
  virtual ~SceneGenerator() = default;
  [[nodiscard]] virtual SceneEstimate Estimate(const SceneCondition& condition) = 0;
};

// Whose obstacle probability is used: the model of single cells, the deck-wide network, or their mean.
enum class CellMode : std::uint8_t { kCell, kDeck, kEnsemble };

// The perception stack an approach is flown with. `cells` judges each measured cell from its own figures and `objects` a group
// of cells from its shape. The deck-wide network and the generative model may be missing.
struct PerceptionStack {
  std::shared_ptr<perception::CellClassifier> cells = std::make_shared<perception::RuleCellModel>();
  std::shared_ptr<perception::ObjectClassifier> objects = std::make_shared<perception::RuleObjectModel>();
  std::shared_ptr<DeckNetwork> network;
  std::shared_ptr<SceneGenerator> generator;
  CellMode cell_mode{CellMode::kCell};
  perception::ClassMode class_mode{perception::ClassMode::kCluster};
  double generated_share{0.5};  // the share of the draws that must agree to show a cell
  bool cells_are_the_rule{true};
};

// ---- a frame

struct SensorState {
  std::string id;
  std::string label;
  std::string status;  // ok, delayed, fault, link_lost
  double latency_s{};
  std::optional<double> age_s;
  std::int64_t returns{};
  bool onboard{};
};

struct Alert {
  std::string level;  // advisory, caution, warning
  std::string text;
};

struct Guidance {
  engine::contracts::LandingPhase phase{};
  perception::PadView pad;       // before it is steadied
  perception::PadStatus status{};
  perception::LandingAdvice advice{};
  std::optional<perception::Clearance> clearance;
  perception::Drift drift;
  double height_m{};
  double decision_height_m{};
  perception::SensingQuality sensing;
};

// What the perception did in a frame, and how long it took.
struct PerceptionFigures {
  std::int64_t returns{};
  std::int64_t cells_measured{};
  std::int64_t cells_fresh{};
  std::int64_t cells_blind{};
  std::int64_t cells_evidence{};
  std::int64_t cells_obstacle{};
  std::int64_t objects{};
  std::int64_t cells_generated{};
  double sensors_ms{};
  double grid_ms{};
  double cells_ms{};
  double objects_ms{};
  double generate_ms{};
};

struct FrameTruth {
  std::vector<std::int32_t> hazards;  // the objects in the final approach area that the map does not know, by number
  std::vector<deck::TruthObject> objects;
  perception::CellMask occupied;
};

using CellBytes = std::vector<std::uint8_t>;

struct LandingFrame {
  int index{};
  double t{};
  engine::contracts::LandingPose pose;
  // A value for each cell. The map's own structures are drawn as the map, not as obstacles found.
  CellBytes state;             // CellState
  CellBytes probability;       // 0..255
  CellBytes evidence;          // what the model makes of each measured cell before it is held to three frames: its thinking
  CellBytes height;            // tenths of a metre
  CellBytes generated_height;  // tenths of a metre
  CellBytes generated_share;   // 0..255
  CellBytes sources;           // a bit for each sensor
  std::shared_ptr<const perception::CellMask> known;  // of all frames of a flight
  std::vector<std::array<float, 3>> points;
  CellBytes point_sources;
  std::vector<perception::DeckObject> objects;
  Guidance guidance;
  std::vector<SensorState> sensors;
  std::vector<Alert> alerts;
  PerceptionFigures figures;
  FrameTruth truth;
};

// ---- what a frame knew and the truth, for a training set or an evaluation

// The obstacle probability of each way of judging.
struct CellVariants {
  std::vector<float> rule;
  std::optional<std::vector<float>> cells;  // of the learned model of single cells
  std::optional<std::vector<float>> network;
  std::optional<std::vector<float>> ensemble;
};

struct FrameEvidence {
  const LandingFrame* frame{};
  const std::vector<perception::CellFeatures>* features{};
  const perception::CellMask* measured{};
  const perception::CellMask* fresh{};
  const perception::CellMask* seen{};
  const perception::CellMask* known{};
  const perception::CellMask* deck{};
  const std::vector<float>* prior_height{};
  const std::vector<perception::CellCentre>* centres{};
  // The truth when the onboard sensors measured, not now.
  perception::CellMask label_occupied;
  std::vector<std::int32_t> label_owner;
  std::vector<float> truth_height;  // now
  std::vector<float> memory;
  std::vector<float> memory_height;
  const perception::FoundObjects* found{};
  std::vector<std::int32_t> object_owner;  // the object most cells of each group belong to, -1 for none
  std::optional<CellVariants> variants;
  const SceneEstimate* generated{};        // null but in the frame it was drawn in
};

class EvidenceCollector {
 public:
  virtual ~EvidenceCollector() = default;
  [[nodiscard]] virtual bool WantsVariants() const { return false; }
  virtual void Collect(const FrameEvidence& evidence) = 0;
};

// ---- the approach

struct LandingFlightPlan {
  std::shared_ptr<const deck::DeckScene> scene;
  std::shared_ptr<const deck::ApproachProfile> approach;
  deck::Conditions conditions;
  std::shared_ptr<const deck::DeckSite> site;
  std::shared_ptr<const deck::SensorRig> rig;
  PerceptionStack stack;
  std::uint64_t seed{0};
  std::shared_ptr<EvidenceCollector> collector;  // may be null
};

// The seeds of the noise of the sensors and of the generative model's draws.
inline constexpr std::uint64_t kSensorSeedOffset = 7919;
inline constexpr std::uint64_t kDrawSeedOffset = 104729;

[[nodiscard]] int FramesOf(const deck::ApproachProfile& approach, double rate_hz);
[[nodiscard]] std::vector<perception::MapStructure> MapOf(const deck::DeckSite& site);

class LandingFlight {
 public:
  explicit LandingFlight(LandingFlightPlan plan);

  [[nodiscard]] int Total() const { return total_; }
  [[nodiscard]] bool Finished() const { return index_ >= total_; }
  [[nodiscard]] double RateHz() const { return plan_.rig->rate_hz; }
  [[nodiscard]] const deck::ApproachProfile& Approach() const { return *plan_.approach; }
  // The next frame, nothing after the last one.
  [[nodiscard]] std::optional<LandingFrame> Next();

 private:
  // What the simulation knows of the deck.
  struct PadTruth {
    deck::TruthGrid grid;
    perception::CellMask occupied;
    std::vector<std::int32_t> hazards;
  };
  // The state of the grid that several steps of a frame read.
  struct Looked {
    std::vector<perception::CellFeatures> features;
    perception::CellMask measured;
    perception::CellMask seen;
    perception::CellMask fresh;
    std::vector<float> heights;
    std::vector<double> age;
  };
  struct Judged {
    std::vector<float> cell;
    std::vector<float> network;
    std::vector<float> ensemble;
  };

  [[nodiscard]] PadTruth TruthAt(double t) const;
  [[nodiscard]] std::vector<engine::contracts::SensorSweep> Delivered(double t, const deck::RigSweep& swept);
  [[nodiscard]] DeckContext ContextOf(const Looked& looked, const engine::contracts::LandingPose& pose) const;
  [[nodiscard]] Judged JudgeCells(const Looked& looked, const engine::contracts::LandingPose& pose);
  // Takes the answers into the memory of each cell and holds them to several frames.
  void Remember(const Looked& looked, const std::vector<float>& chosen);
  [[nodiscard]] std::vector<float> ShownProbability(const perception::CellMask& seen) const;
  [[nodiscard]] std::optional<perception::CellMask> StrongCells(const Looked& looked, const perception::SensingQuality& sensing);
  [[nodiscard]] SceneCondition ConditionOf(const Looked& looked, const engine::contracts::LandingPose& pose) const;
  void DrawCells(const Looked& looked, const std::vector<float>& probability, LandingFrame& frame) const;
  void DrawEstimate(const Looked& looked, LandingFrame& frame) const;
  void ReportSensors(double t, const deck::RigSweep& swept, LandingFrame& frame) const;
  void Collect(const Looked& looked, const Judged& judged, const perception::FoundObjects& found, const PadTruth& truth,
               bool fresh_draw, const LandingFrame& frame);

  LandingFlightPlan plan_;
  int total_;
  int index_{0};
  std::vector<perception::MapStructure> map_;
  perception::ObservationGrid grid_;
  std::vector<deck::DeckSpot> spots_;
  perception::PadAreas areas_;
  std::shared_ptr<const perception::CellMask> known_;
  std::vector<float> prior_height_;
  std::vector<float> radial_;
  foundation::random::NumpyGenerator noise_;
  std::vector<engine::contracts::SensorSweep> underway_;
  std::map<std::string, double> latest_;  // when each sensor's newest delivered sweep was measured

  std::vector<float> memory_;
  std::vector<float> memory_height_;
  std::vector<perception::ClassScores> class_memory_;
  std::vector<std::int16_t> run_;
  std::vector<std::int16_t> quiet_;
  std::vector<float> quiet_returns_;
  perception::CellMask held_;
  std::vector<float> held_probability_;
  perception::CellMask confirmed_;  // held cells that were found while the view was clear
  std::optional<SceneEstimate> generated_;
  double generate_ms_{0.0};
  perception::ObjectTracker tracker_;
  perception::PadStatusFilter steady_;
};

}  // namespace aerodt::solutions::aam::flight_simulation::landing_assist
