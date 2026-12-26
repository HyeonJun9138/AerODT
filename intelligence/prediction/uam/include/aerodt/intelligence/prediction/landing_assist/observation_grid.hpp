#pragma once

// The observation grid: what the sensors have said about each square metre of the deck, and when.
//
// This is the encoding the cabin display and the landing judgement both read. Returns are folded into cells round the pad: how
// many, how high, how far from the sensor, which sensors, over the last frames, and when each cell was last seen at all.
// Features for the cell classifier are made from it; nothing is filled into a cell no return reached.

#include <array>
#include <cstddef>
#include <cstdint>
#include <span>
#include <string_view>
#include <vector>

#include "aerodt/engine/contracts/landing_assist.hpp"

namespace aerodt::intelligence::prediction::landing_assist {

// A return this high above the deck is an elevated one (the rule's threshold and a feature).
inline constexpr double kElevatedM = 0.25;
// A cell seen within this long is fresh; older is remembered.
inline constexpr double kFreshS = 2.0;

// One yes or no, or one small number, for each cell.
using CellMask = std::vector<std::uint8_t>;

struct CellCentre {
  double x{};
  double y{};
};

// Square cells round the pad, row by row from the corner at (origin_m, origin_m).
struct GridSpec {
  int size{64};
  double cell_m{1.0};
  double origin_m{-32.0};

  struct Place {
    std::int64_t cell{};
    bool inside{};
  };

  [[nodiscard]] std::size_t Count() const { return static_cast<std::size_t>(size) * static_cast<std::size_t>(size); }
  [[nodiscard]] std::vector<CellCentre> Centres() const;
  // The cell a point lies in. The points of a sweep are float32 and are placed in float32.
  [[nodiscard]] Place IndexOf(double x, double y) const;
  [[nodiscard]] Place IndexOf(float x, float y) const;
};

// What is known of one measured cell, in the order the models were trained on.
enum class CellFeature : std::uint8_t {
  kReturnsLog,
  kFramesSeen,
  kPersistence,
  kElevatedShare,
  kZMax,
  kZMean,
  kZStd,
  kZFrameMax,
  kRange,
  kLastZMax,
  kLastElevated,
  kNearZMax,
  kNearPersistence,
  kVehicleHeight,
  kVehicleDistance,
  kAge,
  kGroundShare,
  kZFrameStd,
};
inline constexpr std::array<const char*, 18> kCellFeatureNames{
    "returns_log",   "frames_seen",  "persistence",    "elevated_share",   "z_max",          "z_mean",
    "z_std",         "z_frame_max",  "range",          "last_z_max",       "last_elevated",  "near_z_max",
    "near_persistence", "vehicle_height", "vehicle_distance", "age",      "ground_share",   "z_frame_std"};

struct CellFeatures {
  std::array<float, kCellFeatureNames.size()> values{};

  [[nodiscard]] float operator[](CellFeature feature) const { return values[static_cast<std::size_t>(feature)]; }
  [[nodiscard]] float& operator[](CellFeature feature) { return values[static_cast<std::size_t>(feature)]; }
};
static_assert(sizeof(CellFeatures) == kCellFeatureNames.size() * sizeof(float));

class ObservationGrid {
 public:
  // Keeps the returns of the last `frames` frames. Without bounds every cell is on the deck.
  explicit ObservationGrid(const GridSpec& spec = {}, int frames = 10, const engine::contracts::DeckBounds* deck = nullptr);

  // Starts a new frame at time `t`; the oldest frame is forgotten.
  void Advance(double t);
  // Folds one delivered sweep into the current frame. With a pose the returns inside the vehicle's own envelope are left out
  // (the site lidar sees the vehicle).
  void Add(const engine::contracts::SensorSweep& sweep, const engine::contracts::LandingPose* pose, double envelope_m = 6.2);

  [[nodiscard]] const GridSpec& Spec() const { return spec_; }
  [[nodiscard]] int Frames() const { return frames_; }
  [[nodiscard]] const std::vector<CellCentre>& Centres() const { return centres_; }
  [[nodiscard]] const CellMask& Deck() const { return deck_; }
  // Which sensors reached each cell in this frame, one bit each.
  [[nodiscard]] const CellMask& Sources() const { return sources_; }
  // When each cell was last seen, minus infinity for never.
  [[nodiscard]] const std::vector<double>& LastSeen() const { return last_seen_; }

  // Seconds since each cell was seen, infinite for one never seen.
  [[nodiscard]] std::vector<double> Age() const { return Age(time_); }
  [[nodiscard]] std::vector<double> Age(double t) const;
  [[nodiscard]] CellMask Fresh() const;
  [[nodiscard]] CellMask Seen() const;
  // The cell classifier's inputs. Without a pose the height and the distance of the vehicle are zero.
  [[nodiscard]] std::vector<CellFeatures> Features(const engine::contracts::LandingPose* pose) const;
  // Cells with an elevated return in the last `frames` frames: where things are now, not where they were.
  [[nodiscard]] CellMask RecentElevated(int frames = 2) const;
  // Cells that got at least `minimum` returns in one of the last `frames` frames: looked at closely enough to say what is not
  // there. A far lidar's sparse rays pass either side of a thin thing; a cell it touched once has been seen, but not seen to
  // be empty.
  [[nodiscard]] CellMask Dense(int frames = 1, int minimum = 3) const;
  // How many returns each cell got in this frame.
  [[nodiscard]] std::span<const float> ReturnsNow() const { return Frame(count_, SlotBack(0)); }
  // Cells with deck returns in the remembered frames: the ones a classifier may answer for.
  [[nodiscard]] CellMask Measured() const;
  // The highest return of each cell over the remembered frames, 0 where there is none.
  [[nodiscard]] std::vector<float> Heights() const;

 private:
  // A figure of every cell in every remembered frame, frame by frame.
  using Ring = std::vector<float>;

  [[nodiscard]] std::span<const float> Frame(const Ring& ring, int slot) const {
    return {ring.data() + static_cast<std::size_t>(slot) * cells_, cells_};
  }
  // The slot of so many frames ago. Before the first frame the last slot stands for the current one.
  [[nodiscard]] int SlotBack(int frames) const { return ((slot_ - frames) % frames_ + frames_) % frames_; }
  // The sum over the frames, added in the order of the slots.
  [[nodiscard]] std::vector<float> Total(const Ring& ring) const;

  GridSpec spec_;
  int frames_;
  std::size_t cells_;
  std::vector<CellCentre> centres_;
  CellMask deck_;
  Ring count_;
  Ring elevated_;
  Ring z_max_;
  Ring z_sum_;
  Ring z_square_sum_;
  Ring range_sum_;
  Ring ground_;
  CellMask sources_;
  std::vector<double> last_seen_;
  int slot_;
  double time_{0.0};
};

}  // namespace aerodt::intelligence::prediction::landing_assist
