#include "aerodt/intelligence/prediction/landing_assist/deck_objects.hpp"

#include <algorithm>
#include <cmath>
#include <numeric>
#include <stdexcept>
#include <string>
#include <tuple>

#include "aerodt/foundation/numeric/array_math.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::intelligence::prediction::landing_assist {
namespace {

namespace numeric = foundation::numeric;

// How much of a new velocity goes into the estimate, and what is left of a vote a frame later.
constexpr double kNewVelocity = 0.35;
constexpr double kVoteKept = 0.9;
// Slower than this an object stands still.
constexpr double kStandingMps = 0.25;

void ScaleToOne(ClassScores& scores) {
  float total = 0.0F;
  for (const float score : scores) total += score;
  for (float& score : scores) score /= total;
}

[[nodiscard]] std::vector<float> Of(const CellGroup& group, std::span<const float> values) {
  std::vector<float> chosen;
  chosen.reserve(group.size());
  for (const std::int32_t cell : group) chosen.push_back(values[static_cast<std::size_t>(cell)]);
  return chosen;
}

template <typename Item>
[[nodiscard]] std::vector<Item> InOrder(std::vector<Item>& items, std::span<const std::size_t> order) {
  std::vector<Item> sorted;
  sorted.reserve(items.size());
  for (const std::size_t k : order) sorted.push_back(std::move(items[k]));
  return sorted;
}

[[nodiscard]] CellMask ObstacleCells(const ObservationGrid& grid, std::span<const float> probability, const ObjectQuery& query,
                                     const CellMask& looked_at) {
  // A cell seen in the last two seconds is part of an object only if it has had a raised return in the last two frames: a
  // thing that moved on does not leave a smear behind. A cell not looked at closely keeps its memory. Nor does a cell that was
  // only brushed by a far sensor's sparse rays drop out: it was not seen to be empty.
  CellMask mask = grid.RecentElevated(2);
  const auto threshold = static_cast<float>(query.threshold);
  for (std::size_t i = 0; i < mask.size(); ++i) {
    mask[i] = (mask[i] || !looked_at[i]) && probability[i] >= threshold && grid.Deck()[i] &&
              (query.known.empty() || !query.known[i]);
  }
  return mask;
}

// Dust and rain are raised returns that do not come back in the same place: not objects. Judged only on cells being looked at
// closely now; a remembered cell has no returns to count.
void LeaveOutClutter(std::vector<CellGroup>& groups, const ObjectQuery& query, const CellMask& looked_at) {
  if (query.persistence.empty()) return;
  std::vector<float> trusted(query.persistence.begin(), query.persistence.end());
  for (std::size_t i = 0; i < trusted.size(); ++i) {
    if (!looked_at[i]) trusted[i] = 1.0F;
  }
  std::erase_if(groups, [&](const CellGroup& group) {
    return !(static_cast<double>(numeric::PairwiseMean(Of(group, trusted))) >= query.min_persistence);
  });
  if (!query.strong) return;
  // In clutter, a group is a thing if any of its cells has evidence that counts.
  std::erase_if(groups, [&](const CellGroup& group) {
    return std::none_of(group.begin(), group.end(),
                        [&](std::int32_t cell) { return (*query.strong)[static_cast<std::size_t>(cell)] != 0; });
  });
}

[[nodiscard]] std::vector<ClassScores> Together(std::span<const ClassScores> cluster, std::span<const ClassScores> vote) {
  std::vector<ClassScores> both(cluster.begin(), cluster.end());
  for (std::size_t k = 0; k < both.size(); ++k) {
    float total = 0.0F;
    for (std::size_t c = 0; c < both[k].size(); ++c) total += both[k][c] *= vote[k][c];
    for (float& score : both[k]) score /= std::max(total, 1e-9F);
  }
  return both;
}

}  // namespace

const char* NameOf(DeckObjectClass kind) { return kDeckObjectClassNames[static_cast<std::size_t>(kind)]; }

DeckObjectClass DeckObjectClassOf(std::string_view name) {
  for (std::size_t k = 0; k < kDeckObjectClassNames.size(); ++k) {
    if (name == kDeckObjectClassNames[k]) return static_cast<DeckObjectClass>(k);
  }
  throw std::invalid_argument("no class of objects on the deck: " + std::string(name));
}

const char* LabelOf(DeckObjectClass kind) {
  constexpr const char* kLabels[] = {"작업자", "지상 차량", "주기 기체", "낙하물", "시설물"};
  return kLabels[static_cast<std::size_t>(kind)];
}

DeckObjectClass Best(const ClassScores& scores) {
  return static_cast<DeckObjectClass>(std::max_element(scores.begin(), scores.end()) - scores.begin());
}

DeckObjectClass RuleObjectModel::Judge(const ObjectFeatures& group) {
  const float length = group[1];
  const float width = group[2];
  const float height = group[3];
  const float near_known = group[9] * 10.0F;
  if (near_known < 1.0F) return DeckObjectClass::kStructure;
  if (length >= 5.5F || length * width >= 18.0F) return DeckObjectClass::kAircraft;
  if (height < 0.75F) return DeckObjectClass::kDebris;
  if (length <= 1.6F && width <= 1.6F && height >= 1.1F) return DeckObjectClass::kPerson;
  if (length <= 4.6F) return DeckObjectClass::kVehicle;
  return DeckObjectClass::kStructure;
}

std::vector<ClassScores> RuleObjectModel::Predict(std::span<const ObjectFeatures> groups) {
  std::vector<ClassScores> scores;
  scores.reserve(groups.size());
  for (const ObjectFeatures& group : groups) {
    ClassScores& row = scores.emplace_back();
    row.fill(0.05F);
    row[static_cast<std::size_t>(Judge(group))] = 0.8F;
    ScaleToOne(row);
  }
  return scores;
}

void ObjectTracker::Update(double t, std::span<DeckObject> found) {
  using Pair = std::tuple<double, std::size_t, std::int64_t>;  // distance, place in `found`, number of the track
  std::vector<Pair> pairs;
  for (std::size_t k = 0; k < found.size(); ++k) {
    const GroupShape& shape = found[k].shape;
    for (const auto& [id, track] : tracks_) {
      const double distance = numeric::Hypot(shape.x - track.x, shape.y - track.y);
      if (distance <= gate_m_ + 0.5 * numeric::MaxOf(shape.length_m, track.length_m)) pairs.emplace_back(distance, k, id);
    }
  }
  std::sort(pairs.begin(), pairs.end());
  std::vector<bool> taken(found.size(), false);
  std::map<std::int64_t, Track> kept;
  for (const auto& [distance, k, id] : pairs) {
    if (taken[k] || kept.contains(id)) continue;
    taken[k] = true;
    const Track& track = tracks_.at(id);
    DeckObject& item = found[k];
    const double dt = numeric::MaxOf(t - track.t, 1e-3);
    item.vx = (1.0 - kNewVelocity) * track.vx + kNewVelocity * (item.shape.x - track.x) / dt;
    item.vy = (1.0 - kNewVelocity) * track.vy + kNewVelocity * (item.shape.y - track.y) / dt;
    // A class that flickers between two answers keeps the steadier one.
    std::vector<Vote> votes = track.votes;
    const auto same = std::find_if(votes.begin(), votes.end(), [&](const Vote& vote) { return vote.kind == item.kind; });
    if (same == votes.end()) {
      votes.push_back({item.kind, item.confidence});
    } else {
      same->weight += item.confidence;
    }
    item.kind = std::max_element(votes.begin(), votes.end(), [](const Vote& a, const Vote& b) {
                  return a.weight < b.weight;
                })->kind;
    item.track = id;
    item.since_s = track.since_s;
    for (Vote& vote : votes) vote.weight *= kVoteKept;
    kept[id] = {item.shape.x, item.shape.y, item.vx, item.vy, t, item.shape.length_m, track.since_s, std::move(votes)};
  }
  for (std::size_t k = 0; k < found.size(); ++k) {
    if (taken[k]) continue;
    DeckObject& item = found[k];
    item.track = next_id_++;
    item.vx = item.vy = 0.0;
    item.since_s = t;
    kept[item.track] = {item.shape.x, item.shape.y, 0.0, 0.0, t, item.shape.length_m, t, {{item.kind, item.confidence}}};
  }
  tracks_ = std::move(kept);
  for (DeckObject& item : found) {
    item.speed_mps = numeric::Hypot(item.vx, item.vy);
    if (item.speed_mps < kStandingMps) item.vx = item.vy = item.speed_mps = 0.0;
  }
}

FoundObjects ObjectsFromGrid(double t, const ObservationGrid& grid, std::span<const float> probability, ObjectClassifier& model,
                             std::span<const MapStructure> structures, ObjectTracker& tracker,
                             const engine::contracts::PadGeometry& pad, const ObjectQuery& query) {
  const CellMask looked_at = grid.Dense(2);
  FoundObjects found;
  found.groups = Clusters(ObstacleCells(grid, probability, query, looked_at), grid.Spec().size);
  LeaveOutClutter(found.groups, query, looked_at);
  if (found.groups.empty()) {
    tracker.Update(t, {});
    return found;
  }
  const std::vector<float> heights = grid.Heights();
  const CellMask fresh = grid.Fresh();
  for (const CellGroup& group : found.groups) {
    const MeasuredGroup measured = Measure(group, grid.Centres(), heights, fresh, grid.Spec().cell_m, structures);
    found.features.push_back(measured.features);
    found.objects.emplace_back().shape = measured.shape;
  }

  const std::size_t count = found.groups.size();
  const std::vector<ClassScores> cluster = model.Predict(found.features);
  if (cluster.size() != count) throw std::invalid_argument("the object model has to answer for every group");
  std::vector<ClassScores> vote;
  std::vector<ClassScores> combined;
  if (query.voters) {
    vote = query.voters->Votes(found.groups, query.cell_classes);
    if (vote.size() != count) throw std::invalid_argument("the votes of the cells have to answer for every group");
    combined = Together(cluster, vote);
  }
  const std::vector<ClassScores>& scores = !query.voters || query.class_mode == ClassMode::kCluster ? cluster
                                           : query.class_mode == ClassMode::kVote                    ? vote
                                                                                                     : combined;
  for (std::size_t k = 0; k < count; ++k) {
    DeckObject& item = found.objects[k];
    const GroupShape& shape = item.shape;
    item.kind = Best(scores[k]);
    item.scores = scores[k];
    item.probability = static_cast<double>(numeric::PairwiseMean(Of(found.groups[k], probability)));
    item.confidence = static_cast<double>(scores[k][static_cast<std::size_t>(item.kind)]) * item.probability;
    item.distance_m = numeric::Hypot(shape.x, shape.y);
    const double reach = item.distance_m - 0.5 * numeric::Hypot(shape.length_m, shape.width_m);
    item.on_fato = reach <= pad.fato_radius_m;
    item.on_tlof = reach <= pad.tlof_radius_m;
    item.known = shape.near_known_m < 1.0;
    if (query.want_variants) {
      ClassVariants& variants = item.variants.emplace();
      variants.cluster = Best(cluster[k]);
      if (query.voters) {
        variants.vote = Best(vote[k]);
        variants.combined = Best(combined[k]);
      }
      variants.rule = RuleObjectModel::Judge(found.features[k]);
    }
  }
  tracker.Update(t, found.objects);

  std::vector<std::size_t> order(count);
  std::iota(order.begin(), order.end(), std::size_t{0});
  std::stable_sort(order.begin(), order.end(),
                   [&](std::size_t a, std::size_t b) { return found.objects[a].distance_m < found.objects[b].distance_m; });
  found.objects = InOrder(found.objects, order);
  found.features = InOrder(found.features, order);
  found.groups = InOrder(found.groups, order);
  return found;
}

}  // namespace aerodt::intelligence::prediction::landing_assist
