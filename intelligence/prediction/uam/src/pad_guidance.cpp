#include "aerodt/intelligence/prediction/landing_assist/pad_guidance.hpp"

#include <algorithm>
#include <cmath>
#include <stdexcept>

#include "aerodt/foundation/numeric/exact_math.hpp"

namespace aerodt::intelligence::prediction::landing_assist {
namespace {

namespace numeric = foundation::numeric;
using engine::contracts::LandingPhase;
using engine::contracts::LandingPose;

// Returns raised off the deck that do not come back to the same cell are dust or rain, not things. When this share of the
// cells round the vehicle shows them, the sensors are looking through clutter.
constexpr double kClutterDegraded = 0.06;
constexpr double kClutterRadiusM = 14.0;
constexpr float kTransientPersistence = 0.6F;
// In clutter, what was found while the view was clear is still believed. Something new counts against the pad only where the
// sensors are returning plenty (four returns a frame or more), a real share of them raised, again and again: a thing hides the
// deck under it, dust and rain let it show through, and a cell with one or two returns a frame that are mostly dust says
// nothing either way.
// (Tried first, 2026-11-23: "comes back nine frames in ten" dropped a person in fog; "comes back to one height" dropped
// everything in rain, whose drops return from any height; "a share raised" alone let through the cells under the wing that get
// one dust return and one real one.)
constexpr float kStrongPersistence = 0.8F;
constexpr float kStrongRaisedShare = 0.3F;
constexpr float kStrongReturnsAFrame = 4.0F;

[[nodiscard]] double ShareOf(std::span<const std::uint8_t> fresh, const CellMask& area) {
  std::size_t cells = 0;
  std::size_t lit = 0;
  for (std::size_t i = 0; i < area.size(); ++i) {
    if (!area[i]) continue;
    ++cells;
    lit += fresh[i] != 0;
  }
  return cells == 0 ? 0.0 : static_cast<double>(lit) / static_cast<double>(cells);
}

}  // namespace

const char* NameOf(PadStatus status) {
  constexpr const char* kNames[] = {"clear", "occupied", "unconfirmed"};
  return kNames[static_cast<std::size_t>(status)];
}

const char* TextOf(PadStatus status) {
  constexpr const char* kTexts[] = {"패드 비어 있음", "패드에 물체", "확인 중"};
  return kTexts[static_cast<std::size_t>(status)];
}

PadStatus PadStatusOf(std::string_view name) {
  for (const PadStatus status : {PadStatus::kClear, PadStatus::kOccupied, PadStatus::kUnconfirmed}) {
    if (name == NameOf(status)) return status;
  }
  throw std::invalid_argument("no status of a pad: " + std::string(name));
}

const char* NameOf(LandingAdvice advice) {
  constexpr const char* kNames[] = {"approach", "land", "hold", "go_around", "abort", "landed"};
  return kNames[static_cast<std::size_t>(advice)];
}

const char* TextOf(LandingAdvice advice) {
  constexpr const char* kTexts[] = {"접근 중", "착륙 진행", "정지 후 확인", "복행 권고", "착륙 중단 권고", "착륙 완료"};
  return kTexts[static_cast<std::size_t>(advice)];
}

PadAreas::PadAreas(std::span<const CellCentre> centres, const engine::contracts::PadGeometry& pad) {
  for (const auto& [x, y] : centres) {
    const double radius = std::hypot(x, y);
    tlof.push_back(radius <= pad.tlof_radius_m);
    fato.push_back(radius <= pad.fato_radius_m);
  }
}

CellMask StrongEvidence(std::span<const std::uint8_t> measured, std::span<const float> returns_a_frame,
                        std::span<const float> persistence, std::span<const float> raised_share,
                        std::span<const std::uint8_t> confirmed) {
  CellMask strong(measured.size());
  for (std::size_t i = 0; i < strong.size(); ++i) {
    const bool plenty = returns_a_frame[i] >= kStrongReturnsAFrame && persistence[i] >= kStrongPersistence &&
                        raised_share[i] >= kStrongRaisedShare;
    strong[i] = !measured[i] || confirmed[i] || plenty;
  }
  return strong;
}

SensingQuality Sensing(std::span<const CellCentre> centres, const LandingPose& pose, std::span<const std::uint8_t> measured,
                       std::span<const std::uint8_t> known, std::span<const float> persistence,
                       std::span<const float> last_elevated) {
  std::size_t near = 0;
  std::size_t transient = 0;
  for (std::size_t i = 0; i < centres.size(); ++i) {
    if (!measured[i] || known[i]) continue;
    if (!(std::hypot(centres[i].x - pose.x, centres[i].y - pose.y) <= kClutterRadiusM)) continue;
    ++near;
    transient += last_elevated[i] > 0.0F && persistence[i] < kTransientPersistence;
  }
  const double clutter = static_cast<double>(transient) / static_cast<double>(std::max<std::size_t>(near, 1));
  return {clutter, clutter >= kClutterDegraded};
}

PadView ViewOfPad(const PadAreas& areas, std::span<const float> probability, std::span<const std::uint8_t> fresh,
                  std::span<const std::uint8_t> seen, double threshold, const CellMask* strong, std::span<const double> age) {
  const double coverage = ShareOf(fresh, areas.tlof);
  const auto limit = static_cast<float>(threshold);
  std::int64_t occupied = 0;
  bool stale = false;
  bool weak = false;
  for (std::size_t i = 0; i < areas.fato.size(); ++i) {
    if (!areas.fato[i] || !seen[i] || !(probability[i] >= limit)) continue;
    if (!age.empty() && age[i] > kStaleS) {
      stale = true;
    } else if (strong && !(*strong)[i]) {
      weak = true;
    } else {
      ++occupied;
    }
  }
  if (occupied > 0) return {PadStatus::kOccupied, coverage, occupied};
  // Something may be there, or it is a memory or the dust: neither "clear" nor "obstacle" can be said.
  if (stale || weak || coverage < kCoverageClear) return {PadStatus::kUnconfirmed, coverage, 0};
  return {PadStatus::kClear, coverage, 0};
}

PadStatus PadStatusFilter::Update(PadStatus raw) {
  const bool evidence = raw == PadStatus::kOccupied;
  evidence_.push_back(evidence);
  if (evidence_.size() > static_cast<std::size_t>(window_)) evidence_.erase(evidence_.begin());
  quiet_ = evidence ? 0 : quiet_ + 1;
  if (!occupied_ && std::count(evidence_.begin(), evidence_.end(), true) >= rise_) {
    occupied_ = true;
  } else if (occupied_ && quiet_ >= fall_) {
    occupied_ = false;
  }
  if (occupied_) return PadStatus::kOccupied;
  return evidence ? PadStatus::kUnconfirmed : raw;
}

std::optional<Clearance> ClearanceOf(const LandingPose& pose, std::span<const CellCentre> centres,
                                     std::span<const float> probability, std::span<const float> heights,
                                     std::span<const std::uint8_t> seen, double envelope_m, double threshold) {
  std::optional<Clearance> nearest;
  const auto limit = static_cast<float>(threshold);
  const auto height = static_cast<float>(pose.z);
  for (std::size_t i = 0; i < centres.size(); ++i) {
    if (!seen[i] || !(probability[i] >= limit)) continue;
    const auto [x, y] = centres[i];
    const double horizontal = std::max(std::hypot(x - pose.x, y - pose.y) - envelope_m, 0.0);
    const float vertical = std::max(height - heights[i], 0.0F);
    const double distance = std::hypot(horizontal, static_cast<double>(vertical));
    if (!nearest || distance < nearest->distance_m) nearest = {distance, x, y, static_cast<double>(heights[i])};
  }
  return nearest;
}

Drift DriftOf(const LandingPose& pose) {
  Drift drift;
  drift.touchdown_x = pose.x;
  drift.touchdown_y = pose.y;
  if (-pose.vz > 0.2 && pose.z > 0.05) {
    drift.time_to_ground_s = pose.z / -pose.vz;
    const double ahead_s = numeric::MinOf(*drift.time_to_ground_s, 20.0);
    drift.touchdown_x = pose.x + pose.vx * ahead_s;
    drift.touchdown_y = pose.y + pose.vy * ahead_s;
  }
  const double yaw = numeric::Radians(pose.yaw_deg);
  const double c = std::cos(yaw);
  const double s = std::sin(yaw);
  drift.offset_m = numeric::Hypot(pose.x, pose.y);
  drift.forward_m = c * pose.x + s * pose.y;
  drift.left_m = -s * pose.x + c * pose.y;
  drift.speed_mps = numeric::Hypot(pose.vx, pose.vy);
  return drift;
}

std::string TextOf(const Drift& drift) {
  constexpr double kWorthSayingM = 0.3;
  std::string text;
  if (std::abs(drift.left_m) >= kWorthSayingM) {
    text = std::string(drift.left_m > 0.0 ? "왼쪽" : "오른쪽") + "으로 " + numeric::FixedText(std::abs(drift.left_m), 1) + " m";
  }
  if (std::abs(drift.forward_m) >= kWorthSayingM) {
    if (!text.empty()) text += ", ";
    text += std::string(drift.forward_m > 0.0 ? "앞" : "뒤") + "로 " + numeric::FixedText(std::abs(drift.forward_m), 1) + " m";
  }
  return text.empty() ? "패드 중심 위" : text + " 벗어남";
}

LandingAdvice AdviceFor(LandingPhase phase, PadStatus status) {
  if (phase == LandingPhase::kLanded) return LandingAdvice::kLanded;
  if (phase == LandingPhase::kApproach || phase == LandingPhase::kReposition) return LandingAdvice::kApproach;
  if (status == PadStatus::kClear) return LandingAdvice::kLand;
  if (status == PadStatus::kUnconfirmed) return LandingAdvice::kHold;
  // Descending: an obstacle now is a reason to stop and climb away.
  return phase == LandingPhase::kDecision ? LandingAdvice::kGoAround : LandingAdvice::kAbort;
}

}  // namespace aerodt::intelligence::prediction::landing_assist
