#include "aerodt/solutions/aam/flight_simulation/landing_assist/episode.hpp"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <iterator>
#include <stdexcept>
#include <utility>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::solutions::aam::flight_simulation::landing_assist {
namespace {

namespace numeric = foundation::numeric;
using engine::contracts::LandingPhase;
using engine::contracts::LandingPose;
using engine::contracts::SensorSweep;
using perception::CellFeature;
using perception::CellFeatures;
using perception::CellMask;
using Clock = std::chrono::steady_clock;

// A sweep may be used at this moment even when the sum of its times came out a hair later.
constexpr double kMomentS = 1e-9;

[[nodiscard]] double Milliseconds(Clock::time_point from, Clock::time_point to) {
  return std::chrono::duration<double, std::milli>(to - from).count();
}

[[nodiscard]] std::int64_t CountOf(const CellMask& mask) {
  return std::count_if(mask.begin(), mask.end(), [](std::uint8_t cell) { return cell != 0; });
}

// A share of 0..1 or tenths of a metre as a byte, cut off below the point.
template <typename Real>
[[nodiscard]] std::uint8_t ByteOf(Real value) {
  return static_cast<std::uint8_t>(std::clamp(value, Real{0}, Real{255}));
}

[[nodiscard]] std::vector<float> ColumnOf(const std::vector<CellFeatures>& features, CellFeature feature) {
  std::vector<float> column;
  column.reserve(features.size());
  for (const CellFeatures& cell : features) column.push_back(cell[feature]);
  return column;
}

[[nodiscard]] std::uint8_t NumberOf(const std::string& sensor) {
  constexpr const char* kSensors[] = {"nose_down", "belly", "left", "right", "vertiport_lidar"};
  for (std::size_t k = 0; k < std::size(kSensors); ++k) {
    if (sensor == kSensors[k]) return static_cast<std::uint8_t>(k + 1);
  }
  return 0;
}

// The returns near the deck, thinned evenly to what a frame shows.
void ShowPoints(const std::vector<SensorSweep>& delivered, LandingFrame& frame) {
  std::vector<std::array<float, 3>> points;
  CellBytes sources;
  for (const SensorSweep& sweep : delivered) {
    const std::uint8_t number = NumberOf(sweep.sensor_id);
    for (const auto& point : sweep.points) {
      const auto [x, y, z] = point;
      if (!(z > -1.5F && z < 14.0F && std::abs(x) < 60.0F && std::abs(y) < 60.0F)) continue;
      points.push_back(point);
      sources.push_back(number);
    }
  }
  if (points.size() <= kMaxPoints) {
    frame.points = std::move(points);
    frame.point_sources = std::move(sources);
    return;
  }
  const double last = static_cast<double>(points.size() - 1);
  const double step = last / static_cast<double>(kMaxPoints - 1);
  for (std::size_t k = 0; k < kMaxPoints; ++k) {
    const auto pick = static_cast<std::size_t>(k + 1 == kMaxPoints ? last : static_cast<double>(k) * step);
    frame.points.push_back(points[pick]);
    frame.point_sources.push_back(sources[pick]);
  }
}

// The object most of the cells belong to, the lowest number of equal ones; -1 when they belong to none.
[[nodiscard]] std::int32_t MostCells(const std::vector<std::int32_t>& owner, const perception::CellGroup& group) {
  std::map<std::int32_t, int> cells;
  for (const std::int32_t cell : group) {
    const std::int32_t id = owner[static_cast<std::size_t>(cell)];
    if (id >= 0) ++cells[id];
  }
  const auto most = std::max_element(cells.begin(), cells.end(), [](const auto& a, const auto& b) { return a.second < b.second; });
  return most == cells.end() ? -1 : most->first;
}

[[nodiscard]] std::vector<Alert> AlertsOf(const LandingFrame& frame, bool unseen_again) {
  const Guidance& guidance = frame.guidance;
  std::vector<Alert> alerts;
  const bool unconfirmed = guidance.status == perception::PadStatus::kUnconfirmed;
  if (unseen_again && unconfirmed) alerts.push_back({"caution", "전에 본 물체 재확인 실패"});
  if (guidance.sensing.degraded) alerts.push_back({"caution", perception::kDegradedText});
  const bool far = guidance.phase == LandingPhase::kApproach || guidance.phase == LandingPhase::kReposition;
  if (guidance.advice == perception::LandingAdvice::kGoAround || guidance.advice == perception::LandingAdvice::kAbort) {
    const auto hazard = std::find_if(frame.objects.begin(), frame.objects.end(),
                                     [](const perception::DeckObject& item) { return item.on_fato && !item.known; });
    const std::string what = hazard == frame.objects.end() ? "물체" : perception::LabelOf(hazard->kind);
    alerts.push_back({"warning", "패드에 " + what + " — " + perception::TextOf(guidance.advice)});
  } else if (guidance.status == perception::PadStatus::kOccupied && far) {
    alerts.push_back({"caution", "패드에 물체 있음"});
  }
  if (unconfirmed && (guidance.phase == LandingPhase::kDecision || guidance.phase == LandingPhase::kDescent)) {
    alerts.push_back({"caution", "패드 관측 " + numeric::FixedText(guidance.pad.coverage * 100.0, 0) + "%, 미확인 구역 있음"});
  }
  for (const SensorState& sensor : frame.sensors) {
    if (sensor.status == "fault") {
      alerts.push_back({"caution", sensor.label + " 센서 고장"});
    } else if (sensor.status == "link_lost") {
      alerts.push_back({"caution", sensor.label + " 링크 끊김"});
    } else if (sensor.age_s && (sensor.status == "delayed" || (*sensor.age_s > 0.5 && sensor.onboard))) {
      alerts.push_back({"advisory", sensor.label + " 자료 " + numeric::FixedText(*sensor.age_s, 1) + "초 전"});
    }
  }
  return alerts;
}

}  // namespace

int FramesOf(const deck::ApproachProfile& approach, double rate_hz) {
  return static_cast<int>(numeric::FloorToInteger(approach.DurationS() * rate_hz)) + 1;
}

std::vector<perception::MapStructure> MapOf(const deck::DeckSite& site) {
  std::vector<perception::MapStructure> map;
  for (const deck::Structure& item : site.structures) {
    map.push_back({item.solid.kind == deck::SolidKind::kBox, item.x, item.y, item.yaw_deg, item.solid.length_m,
                   item.solid.width_m, item.solid.radius_m, item.solid.height_m, item.base_z});
  }
  return map;
}

LandingFlight::LandingFlight(LandingFlightPlan plan)
    : plan_(std::move(plan)),
      total_(FramesOf(*plan_.approach, plan_.rig->rate_hz)),
      map_(MapOf(*plan_.site)),
      grid_({}, 10, &plan_.site->pad.deck_bounds_m),
      areas_(grid_.Centres(), plan_.site->pad),
      known_(std::make_shared<const CellMask>(perception::KnownCellMask(grid_.Centres(), map_))),
      prior_height_(perception::StructureHeightMap(grid_.Centres(), map_, grid_.Spec().cell_m)),
      noise_(plan_.seed + kSensorSeedOffset) {
  const std::size_t cells = grid_.Spec().Count();
  spots_.reserve(cells);
  radial_.reserve(cells);
  for (const auto& [x, y] : grid_.Centres()) {
    spots_.push_back({x, y});
    radial_.push_back(static_cast<float>(std::hypot(x, y) / 32.0));
  }
  memory_.assign(cells, 0.0F);
  memory_height_.assign(cells, 0.0F);
  perception::ClassScores undecided;
  undecided.fill(0.2F);
  class_memory_.assign(cells, undecided);
  run_.assign(cells, 0);
  quiet_.assign(cells, 0);
  quiet_returns_.assign(cells, 0.0F);
  held_.assign(cells, 0);
  held_probability_.assign(cells, 0.0F);
  confirmed_.assign(cells, 0);
}

LandingFlight::PadTruth LandingFlight::TruthAt(double t) const {
  PadTruth truth;
  truth.grid = plan_.scene->TruthGridAt(t, spots_, grid_.Spec().cell_m);
  constexpr auto kObstacle = static_cast<float>(deck::kObstacleM);
  for (std::size_t i = 0; i < truth.grid.height_m.size(); ++i) {
    const bool occupied = truth.grid.height_m[i] >= kObstacle;
    truth.occupied.push_back(occupied);
    if (occupied && areas_.fato[i] && truth.grid.owner[i] >= 0) truth.hazards.push_back(truth.grid.owner[i]);
  }
  std::sort(truth.hazards.begin(), truth.hazards.end());
  truth.hazards.erase(std::unique(truth.hazards.begin(), truth.hazards.end()), truth.hazards.end());
  std::erase_if(truth.hazards, [this](std::int32_t id) {
    const deck::SceneObject* object = plan_.scene->Find(id);
    return object && object->known;
  });
  return truth;
}

std::vector<SensorSweep> LandingFlight::Delivered(double t, const deck::RigSweep& swept) {
  underway_.insert(underway_.end(), swept.sweeps.begin(), swept.sweeps.end());
  std::vector<SensorSweep> delivered;
  std::vector<SensorSweep> later;
  for (SensorSweep& sweep : underway_) (sweep.delivered_s <= t + kMomentS ? delivered : later).push_back(std::move(sweep));
  underway_ = std::move(later);
  return delivered;
}

DeckContext LandingFlight::ContextOf(const Looked& looked, const LandingPose& pose) const {
  return {&looked.measured, &looked.fresh, &looked.seen, known_.get(), &grid_.Deck(), &radial_, pose.z / 30.0};
}

LandingFlight::Judged LandingFlight::JudgeCells(const Looked& looked, const LandingPose& pose) {
  const std::size_t cells = memory_.size();
  Judged judged;
  judged.cell.assign(cells, 0.0F);
  std::vector<CellFeatures> asked;
  for (std::size_t i = 0; i < cells; ++i) {
    if (looked.measured[i]) asked.push_back(looked.features[i]);
  }
  if (!asked.empty()) {
    const std::vector<float> answers = plan_.stack.cells->Predict(asked);
    if (answers.size() != asked.size()) throw std::invalid_argument("the cell model has to answer for every cell");
    std::size_t next = 0;
    for (std::size_t i = 0; i < cells; ++i) {
      if (looked.measured[i]) judged.cell[i] = answers[next++];
    }
  }
  if (!plan_.stack.network) return judged;
  DeckAnswer answer = plan_.stack.network->Predict(looked.features, ContextOf(looked, pose));
  if (answer.probability.size() != cells || answer.classes.size() != cells)
    throw std::invalid_argument("the network of the deck has to answer for every cell");
  judged.network = std::move(answer.probability);
  judged.ensemble.resize(cells);
  for (std::size_t i = 0; i < cells; ++i) {
    judged.ensemble[i] = 0.5F * (judged.cell[i] + judged.network[i]);
    if (looked.measured[i]) class_memory_[i] = answer.classes[i];
  }
  return judged;
}

void LandingFlight::Remember(const Looked& looked, const std::vector<float>& chosen) {
  const std::span<const float> returns_now = grid_.ReturnsNow();
  constexpr auto kEnoughReturns = static_cast<float>(kClearReturns);
  for (std::size_t i = 0; i < memory_.size(); ++i) {
    if (looked.measured[i]) {
      memory_[i] = chosen[i];
      memory_height_[i] = looked.heights[i];
    }
    const bool obstacle = memory_[i] >= 0.5F;
    // A cell is quiet for each frame it is measured and judged empty, by as many returns as it got.
    if (obstacle) {
      run_[i] = static_cast<std::int16_t>(run_[i] + 1);
      quiet_[i] = 0;
      quiet_returns_[i] = 0.0F;
    } else {
      run_[i] = 0;
      if (looked.measured[i]) {
        quiet_[i] = static_cast<std::int16_t>(quiet_[i] + 1);
        quiet_returns_[i] += returns_now[i];
      }
    }
    held_[i] = (held_[i] || run_[i] >= kStableFrames) && !(quiet_[i] >= kClearFrames && quiet_returns_[i] >= kEnoughReturns);
    held_probability_[i] = obstacle ? memory_[i] : held_[i] ? std::max(held_probability_[i], 0.5F) : 0.0F;
  }
}

std::vector<float> LandingFlight::ShownProbability(const CellMask& seen) const {
  std::vector<float> probability(memory_.size(), 0.0F);
  for (std::size_t i = 0; i < probability.size(); ++i) {
    if (seen[i] && held_[i]) probability[i] = held_probability_[i];
  }
  return probability;
}

std::optional<CellMask> LandingFlight::StrongCells(const Looked& looked, const perception::SensingQuality& sensing) {
  for (std::size_t i = 0; i < confirmed_.size(); ++i) confirmed_[i] = held_[i] && (confirmed_[i] || !sensing.degraded);
  if (!sensing.degraded) return std::nullopt;
  std::vector<float> returns_a_frame;
  returns_a_frame.reserve(looked.features.size());
  for (const CellFeatures& cell : looked.features) {
    returns_a_frame.push_back(std::expm1(cell[CellFeature::kReturnsLog]) /
                              std::max(cell[CellFeature::kFramesSeen] * static_cast<float>(grid_.Frames()), 1.0F));
  }
  return perception::StrongEvidence(looked.measured, returns_a_frame, ColumnOf(looked.features, CellFeature::kPersistence),
                                    ColumnOf(looked.features, CellFeature::kElevatedShare), confirmed_);
}

SceneCondition LandingFlight::ConditionOf(const Looked& looked, const LandingPose& pose) const {
  const std::size_t cells = memory_.size();
  SceneCondition condition;
  condition.context = ContextOf(looked, pose);
  condition.vehicle_height.assign(cells, static_cast<float>(pose.z / 30.0));
  condition.vehicle_distance = ColumnOf(looked.features, CellFeature::kVehicleDistance);
  for (std::size_t i = 0; i < cells; ++i) {
    const CellFeatures& cell = looked.features[i];
    const float measured = looked.measured[i] ? 1.0F : 0.0F;
    condition.memory_height.push_back((looked.seen[i] ? memory_height_[i] : 0.0F) / 2.5F);
    condition.memory_probability.push_back(looked.seen[i] ? memory_[i] : 0.0F);
    condition.persistence.push_back(cell[CellFeature::kPersistence] * measured);
    condition.elevated_share.push_back(cell[CellFeature::kElevatedShare] * measured);
    condition.returns.push_back(cell[CellFeature::kReturnsLog] / 5.0F * measured);
    condition.age.push_back(cell[CellFeature::kAge] / 2.0F);
    condition.prior_height.push_back(prior_height_[i] / 5.0F);
  }
  return condition;
}

void LandingFlight::DrawCells(const Looked& looked, const std::vector<float>& probability, LandingFrame& frame) const {
  const std::size_t cells = memory_.size();
  const CellMask& on_deck = grid_.Deck();
  const CellMask& known = *known_;
  frame.state.resize(cells);
  frame.probability.resize(cells);
  frame.evidence.resize(cells);
  frame.height.resize(cells);
  PerceptionFigures& figures = frame.figures;
  for (std::size_t i = 0; i < cells; ++i) {
    const bool seen = looked.seen[i] != 0;
    const bool fresh = looked.fresh[i] != 0;
    const CellState state = !on_deck[i] ? CellState::kOffDeck
                            : fresh     ? CellState::kFresh
                            : seen      ? CellState::kRemembered
                                        : CellState::kUnknown;
    const float shown = known[i] ? 0.0F : probability[i];
    frame.state[i] = static_cast<std::uint8_t>(state);
    frame.probability[i] = ByteOf(shown * 255.0F);
    frame.evidence[i] = ByteOf((known[i] || !seen ? 0.0F : memory_[i]) * 255.0F);
    frame.height[i] = ByteOf((seen ? looked.heights[i] : 0.0F) * 10.0F);
    figures.cells_blind += on_deck[i] && !fresh && !known[i];
    figures.cells_evidence += memory_[i] >= 0.5F && seen && !known[i];
    figures.cells_obstacle += shown >= 0.5F;
  }
  figures.cells_measured = CountOf(looked.measured);
  figures.cells_fresh = CountOf(looked.fresh);
}

void LandingFlight::DrawEstimate(const Looked& looked, LandingFrame& frame) const {
  const std::size_t cells = memory_.size();
  frame.generated_height.assign(cells, 0);
  frame.generated_share.assign(cells, 0);
  if (!generated_) return;
  // Shown only for cells no sensor has ever reached, and never over the map's own structures. Measured on held approaches
  // (2026-11-23): there three in four of the cells it shows are truly occupied; for cells seen empty earlier it is one in four,
  // so those keep their memory.
  for (std::size_t i = 0; i < cells; ++i) {
    if (!grid_.Deck()[i] || looked.seen[i] || (*known_)[i]) continue;
    if (!(generated_->share[i] >= plan_.stack.generated_share - 1e-6)) continue;
    frame.generated_height[i] = ByteOf(generated_->height_m[i] * 10.0F);
    frame.generated_share[i] = ByteOf(generated_->share[i] * 255.0);
    frame.figures.cells_generated += frame.generated_share[i] >= 128;
  }
}

void LandingFlight::ReportSensors(double t, const deck::RigSweep& swept, LandingFrame& frame) const {
  for (const deck::SensorReport& report : swept.reports) {
    const deck::SensorSpec& sensor = *report.sensor;
    SensorState state{sensor.id, sensor.label, deck::NameOf(report.status), report.latency_s, std::nullopt, report.returns,
                      sensor.Onboard()};
    if (const auto last = latest_.find(sensor.id); last != latest_.end()) state.age_s = t - last->second;
    if (report.status == deck::SensorStatus::kOk && state.age_s && *state.age_s > report.latency_s + 0.25)
      state.status = "delayed";
    frame.sensors.push_back(std::move(state));
  }
}

void LandingFlight::Collect(const Looked& looked, const Judged& judged, const perception::FoundObjects& found,
                            const PadTruth& truth, bool fresh_draw, const LandingFrame& frame) {
  FrameEvidence evidence;
  evidence.frame = &frame;
  evidence.features = &looked.features;
  evidence.measured = &looked.measured;
  evidence.fresh = &looked.fresh;
  evidence.seen = &looked.seen;
  evidence.known = known_.get();
  evidence.deck = &grid_.Deck();
  evidence.prior_height = &prior_height_;
  evidence.centres = &grid_.Centres();
  evidence.truth_height = truth.grid.height_m;
  const double latency_s = plan_.conditions.latency_s;
  PadTruth then = latency_s != 0.0 ? TruthAt(numeric::MaxOf(frame.t - latency_s, 0.0)) : truth;
  evidence.label_occupied = std::move(then.occupied);
  evidence.label_owner = std::move(then.grid.owner);
  evidence.memory.assign(memory_.size(), 0.0F);
  evidence.memory_height.assign(memory_.size(), 0.0F);
  for (std::size_t i = 0; i < memory_.size(); ++i) {
    if (!looked.seen[i]) continue;
    evidence.memory[i] = memory_[i];
    evidence.memory_height[i] = memory_height_[i];
  }
  evidence.found = &found;
  for (const perception::CellGroup& group : found.groups)
    evidence.object_owner.push_back(MostCells(evidence.label_owner, group));
  if (plan_.collector->WantsVariants()) {
    CellVariants& variants = evidence.variants.emplace();
    const perception::RuleCellModel rule;
    variants.rule.assign(memory_.size(), 0.0F);
    for (std::size_t i = 0; i < memory_.size(); ++i) {
      if (looked.measured[i]) variants.rule[i] = rule.Judge(looked.features[i]);
    }
    if (!plan_.stack.cells_are_the_rule) variants.cells = judged.cell;
    if (plan_.stack.network) {
      variants.network = judged.network;
      variants.ensemble = judged.ensemble;
    }
  }
  evidence.generated = fresh_draw && generated_ ? &*generated_ : nullptr;
  plan_.collector->Collect(evidence);
}

std::optional<LandingFrame> LandingFlight::Next() {
  if (Finished()) return std::nullopt;
  const auto began = Clock::now();
  LandingFrame frame;
  frame.index = index_++;
  frame.t = frame.index / plan_.rig->rate_hz;
  const double t = frame.t;
  frame.pose = plan_.approach->PoseAt(t);
  const LandingPose& pose = frame.pose;
  const deck::RigSweep swept =
      deck::SweepRig(*plan_.rig, *plan_.scene, pose, t, noise_, plan_.conditions, plan_.site->pad);
  const auto sensed = Clock::now();

  grid_.Advance(t);
  const std::vector<SensorSweep> delivered = Delivered(t, swept);
  for (const SensorSweep& sweep : delivered) {
    const LandingPose then = plan_.approach->PoseAt(sweep.measured_s);
    grid_.Add(sweep, &then, plan_.rig->envelope_radius_m);
    latest_[sweep.sensor_id] = sweep.measured_s;
    frame.figures.returns += static_cast<std::int64_t>(sweep.points.size());
  }
  Looked looked{grid_.Features(&pose), grid_.Measured(), grid_.Seen(), grid_.Fresh(), grid_.Heights(), grid_.Age()};
  for (std::size_t i = 0; i < looked.measured.size(); ++i) {
    if (!grid_.Deck()[i]) looked.measured[i] = looked.seen[i] = looked.fresh[i] = 0;
  }
  const auto gridded = Clock::now();

  // ---- obstacle and kind for each measured cell
  const PerceptionStack& stack = plan_.stack;
  const Judged judged = JudgeCells(looked, pose);
  Remember(looked, !stack.network || stack.cell_mode == CellMode::kCell ? judged.cell
                   : stack.cell_mode == CellMode::kDeck                 ? judged.network
                                                                        : judged.ensemble);
  const std::vector<float> probability = ShownProbability(looked.seen);
  const auto judged_at = Clock::now();

  const std::vector<float> persistence = ColumnOf(looked.features, CellFeature::kPersistence);
  const perception::SensingQuality sensing = perception::Sensing(
      grid_.Centres(), pose, looked.measured, *known_, persistence, ColumnOf(looked.features, CellFeature::kLastElevated));
  const std::optional<CellMask> strong = StrongCells(looked, sensing);
  perception::ObjectQuery query;
  query.class_mode = stack.class_mode;
  query.want_variants = plan_.collector && plan_.collector->WantsVariants();
  query.known = *known_;
  query.persistence = persistence;
  query.strong = strong ? &*strong : nullptr;
  query.voters = stack.network.get();
  query.cell_classes = class_memory_;
  perception::FoundObjects found =
      perception::ObjectsFromGrid(t, grid_, probability, *stack.objects, map_, tracker_, plan_.site->pad, query);
  const auto grouped = Clock::now();

  // ---- the estimate of what was not seen: drawn once a second, shown until the next
  const bool draw = stack.generator && frame.index % kGenerateEvery == 0;
  if (draw) {
    generated_ = stack.generator->Estimate(ConditionOf(looked, pose));
    if (generated_->height_m.size() != memory_.size() || generated_->share.size() != memory_.size())
      throw std::invalid_argument("the generative model has to answer for every cell");
    generate_ms_ = Milliseconds(grouped, Clock::now());
  }

  Guidance& guidance = frame.guidance;
  guidance.phase = pose.phase;
  guidance.pad = perception::ViewOfPad(areas_, probability, looked.fresh, looked.seen, 0.5, query.strong, looked.age);
  guidance.status = steady_.Update(guidance.pad.status);
  guidance.clearance = perception::ClearanceOf(pose, grid_.Centres(), probability, looked.heights, looked.seen,
                                               plan_.rig->envelope_radius_m);
  guidance.drift = perception::DriftOf(pose);
  guidance.advice = perception::AdviceFor(pose.phase, guidance.status);
  guidance.height_m = pose.z;
  guidance.decision_height_m = plan_.approach->Settings().decision_height_m;
  guidance.sensing = sensing;
  bool unseen_again = false;
  for (std::size_t i = 0; i < probability.size(); ++i) {
    unseen_again |= areas_.fato[i] && looked.seen[i] && probability[i] >= 0.5F && looked.age[i] > perception::kStaleS;
  }

  PadTruth truth = TruthAt(t);
  frame.objects = found.objects;
  if (plan_.collector) Collect(looked, judged, found, truth, draw, frame);

  DrawCells(looked, probability, frame);
  DrawEstimate(looked, frame);
  ReportSensors(t, swept, frame);
  ShowPoints(delivered, frame);
  frame.sources = grid_.Sources();
  frame.known = known_;
  frame.alerts = AlertsOf(frame, unseen_again);
  PerceptionFigures& figures = frame.figures;
  figures.objects = std::count_if(frame.objects.begin(), frame.objects.end(),
                                  [](const perception::DeckObject& item) { return !item.known; });
  figures.sensors_ms = Milliseconds(began, sensed);
  figures.grid_ms = Milliseconds(sensed, gridded);
  figures.cells_ms = Milliseconds(gridded, judged_at);
  figures.objects_ms = Milliseconds(judged_at, grouped);
  figures.generate_ms = generate_ms_;
  frame.truth.hazards = std::move(truth.hazards);
  frame.truth.occupied = std::move(truth.occupied);
  frame.truth.objects = plan_.scene->TruthObjectsAt(t);
  return frame;
}

}  // namespace aerodt::solutions::aam::flight_simulation::landing_assist
