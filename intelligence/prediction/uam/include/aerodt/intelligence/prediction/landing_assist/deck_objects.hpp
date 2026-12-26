#pragma once

// From obstacle cells to objects: group them, measure each group, say what it is, keep it tracked.
//
// Groups are the connected obstacle cells. Each is measured (size along its own axes, height, how full, how much of it is only
// remembered, how near a structure the map knows) and classified by a rule or a learned model. A tracker keeps the same number
// on the same thing from frame to frame and estimates how it moves. The class decides which model the cabin display draws.

#include <array>
#include <cstdint>
#include <map>
#include <optional>
#include <span>
#include <string_view>
#include <vector>

#include "aerodt/engine/contracts/landing_assist.hpp"
#include "aerodt/intelligence/prediction/landing_assist/map_structures.hpp"
#include "aerodt/intelligence/prediction/landing_assist/observation_grid.hpp"

namespace aerodt::intelligence::prediction::landing_assist {

enum class DeckObjectClass : std::uint8_t { kPerson, kVehicle, kAircraft, kDebris, kStructure };
inline constexpr std::array<const char*, 5> kDeckObjectClassNames{"person", "vehicle", "aircraft", "debris", "structure"};

[[nodiscard]] const char* NameOf(DeckObjectClass kind);
// Throws std::invalid_argument for a name that is none of them.
[[nodiscard]] DeckObjectClass DeckObjectClassOf(std::string_view name);
// What the display calls it.
[[nodiscard]] const char* LabelOf(DeckObjectClass kind);
inline constexpr const char* kUnknownObjectLabel = "미확인 물체";

// How much each class is believed, in the order of the classes.
using ClassScores = std::array<float, kDeckObjectClassNames.size()>;
[[nodiscard]] DeckObjectClass Best(const ClassScores& scores);

// Cells of one connected group, in the order they were found.
using CellGroup = std::vector<std::int32_t>;

// The figures a group is classified by, in the order the models were trained on.
inline constexpr std::array<const char*, 10> kObjectFeatureNames{
    "cells_log", "length", "width", "height", "height_mean", "height_std", "fill", "elongation", "remembered", "near_known"};
using ObjectFeatures = std::array<float, kObjectFeatureNames.size()>;

struct GroupShape {
  double x{};
  double y{};
  double yaw_deg{};
  double length_m{};
  double width_m{};
  double height_m{};
  std::int64_t cells{};
  double remembered{};
  double near_known_m{};
};

struct MeasuredGroup {
  ObjectFeatures features{};
  GroupShape shape;
};

// Connected groups (eight neighbours) of the cells in `mask`, of a grid `size` cells wide.
[[nodiscard]] std::vector<CellGroup> Clusters(std::span<const std::uint8_t> mask, int size);

// The shape of one group (at least one cell). `centres` are the middles of the cells of a grid, half a metre and whole
// metres from the pad's centre: their mean is then exact in whatever order they are added.
[[nodiscard]] MeasuredGroup Measure(const CellGroup& group, std::span<const CellCentre> centres, std::span<const float> heights,
                                    std::span<const std::uint8_t> fresh, double cell_m,
                                    std::span<const MapStructure> structures);

class ObjectClassifier {
 public:
  virtual ~ObjectClassifier() = default;
  [[nodiscard]] virtual std::vector<ClassScores> Predict(std::span<const ObjectFeatures> groups) = 0;
};

class RuleObjectModel final : public ObjectClassifier {
 public:
  [[nodiscard]] static DeckObjectClass Judge(const ObjectFeatures& group);
  [[nodiscard]] std::vector<ClassScores> Predict(std::span<const ObjectFeatures> groups) override;
};

// Whose opinion of an object's class was which, for an evaluation.
struct ClassVariants {
  DeckObjectClass cluster{};
  std::optional<DeckObjectClass> vote;
  std::optional<DeckObjectClass> combined;
  DeckObjectClass rule{};
};

struct DeckObject {
  GroupShape shape;
  DeckObjectClass kind{DeckObjectClass::kPerson};
  double confidence{};
  double probability{};
  double distance_m{};  // from the centre of the pad
  bool on_fato{};
  bool on_tlof{};
  bool known{};  // on a structure of the map
  ClassScores scores{};
  std::optional<ClassVariants> variants;
  // Of the tracker.
  std::int64_t track{};
  double vx{};
  double vy{};
  double speed_mps{};
  double since_s{};
};

// Keeps a number on each object across frames and estimates how it moves.
class ObjectTracker {
 public:
  explicit ObjectTracker(double gate_m = 2.5) : gate_m_(gate_m) {}

  // Reads place, length, class and confidence of what was found at `t` and writes the number, the motion and the steadier
  // class into it.
  void Update(double t, std::span<DeckObject> found);

 private:
  struct Vote {
    DeckObjectClass kind{};
    double weight{};
  };
  struct Track {
    double x{};
    double y{};
    double vx{};
    double vy{};
    double t{};
    double length_m{};
    double since_s{};
    std::vector<Vote> votes;  // in the order the classes were first given
  };

  double gate_m_;
  std::map<std::int64_t, Track> tracks_;
  std::int64_t next_id_{1};
};

// What a deck-wide network says of the cells: the classes of each cell, and what the cells of each group make of it together.
class CellClassVotes {
 public:
  virtual ~CellClassVotes() = default;
  [[nodiscard]] virtual std::vector<ClassScores> Votes(std::span<const CellGroup> groups,
                                                       std::span<const ClassScores> cell_classes) = 0;
};

// Whose class an object gets: from its shape, from its cells, or from both multiplied.
enum class ClassMode : std::uint8_t { kCluster, kVote, kCombined };

struct ObjectQuery {
  double threshold{0.5};
  double min_persistence{0.4};
  ClassMode class_mode{ClassMode::kCluster};
  bool want_variants{false};
  std::span<const std::uint8_t> known;   // cells of the map's own structures, empty for none
  std::span<const float> persistence;    // empty when it is not to be asked
  const CellMask* strong{nullptr};       // in clutter: the cells whose evidence counts (pad_guidance.hpp)
  CellClassVotes* voters{nullptr};       // with `cell_classes`
  std::span<const ClassScores> cell_classes;
};

// The objects, the figures they were classified by and their cells, nearest to the pad first.
struct FoundObjects {
  std::vector<DeckObject> objects;
  std::vector<ObjectFeatures> features;
  std::vector<CellGroup> groups;
};

// The objects the obstacle cells make up, classified and tracked. Of two at the same distance the one found first is first.
[[nodiscard]] FoundObjects ObjectsFromGrid(double t, const ObservationGrid& grid, std::span<const float> probability,
                                           ObjectClassifier& model, std::span<const MapStructure> structures,
                                           ObjectTracker& tracker, const engine::contracts::PadGeometry& pad,
                                           const ObjectQuery& query);

}  // namespace aerodt::intelligence::prediction::landing_assist
