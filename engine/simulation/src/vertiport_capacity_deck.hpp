#pragma once

// The deck of a capacity study: which pads and stands can be used, the taxi paths between them, and when each pad, link and the
// ground as a whole are taken.

#include <cstddef>
#include <optional>
#include <string>
#include <vector>

#include "aerodt/engine/simulation/vertiport_capacity.hpp"

namespace aerodt::engine::simulation::capacity {

inline constexpr double kToleranceS = 1e-6;

// Busy intervals of one resource, kept sorted; a new one goes in the first gap that fits.
class Calendar {
 public:
  // The earliest moment at or after `start` with `duration` seconds free.
  [[nodiscard]] double Earliest(double start, double duration) const;
  void Add(double begin, double end);
  // Seconds taken between 0 and `until`; the whole number 0 when there is nothing in it.
  [[nodiscard]] foundation::records::Number Total(double until) const;

 private:
  struct Interval {
    double begin;
    double end;
  };
  std::vector<Interval> busy_;
};

// A resource that has to be free for `duration_s`, beginning `offset_s` after the taxi movement does.
struct Claim {
  std::size_t calendar{};
  double offset_s{};
  double duration_s{};
};

struct DeckPath {
  struct Leg {
    std::size_t link{};
    double offset_s{};
    double duration_s{};
  };
  std::vector<Leg> legs;
  double duration_s{};
  std::vector<Claim> claims;
  double earliest_start_s{};  // what the last request was answered: the next cannot be earlier
  std::vector<std::string> nodes;
};

// FATOs, stands and links are numbered as the design lists them.
class Deck {
 public:
  // Throws std::invalid_argument when no stand can be used.
  Deck(const models::VertiportDesign& design, const DeckOperations& operations);

  [[nodiscard]] double ClearanceS() const { return clearance_s_; }  // for the aircraft to move on by its own size
  [[nodiscard]] const std::vector<std::size_t>& Landing() const { return landing_; }
  [[nodiscard]] const std::vector<std::size_t>& Takeoff() const { return takeoff_; }
  [[nodiscard]] const std::vector<std::size_t>& Stands() const { return stands_; }
  // Stands left out because the turnaround charges and they have no charger.
  [[nodiscard]] const std::vector<std::string>& WithoutCharger() const { return without_charger_; }
  // Every landing and every departure uses the same pad.
  [[nodiscard]] bool LoneFato() const { return lone_fato_; }

  // Nothing when there is no way.
  [[nodiscard]] DeckPath* PathIn(std::size_t fato, std::size_t stand) { return Known(in_[Pair(fato, stand)]); }
  [[nodiscard]] DeckPath* PathOut(std::size_t stand, std::size_t fato) { return Known(out_[Pair(fato, stand)]); }

  // Where the pad is claimed for a movement.
  [[nodiscard]] Claim PadClaim(std::size_t fato, double offset_s, double duration_s) const {
    return {fato_calendar_[fato], offset_s, duration_s};
  }
  // The earliest taxi start at or after `earliest` with the links free, and the pad in step with it.
  [[nodiscard]] double TaxiStart(DeckPath& path, double earliest, const Claim& pad) const;
  void TakePad(std::size_t fato, double begin, double end) { calendars_[fato_calendar_[fato]].Add(begin, end); }
  // What the pad is really used for, without buffers: only counted.
  void CountPadUse(std::size_t fato, double begin, double end) { fato_use_[fato].Add(begin, end); }
  void CommitTaxi(const DeckPath& path, double start);

  [[nodiscard]] const Calendar& PadUse(std::size_t fato) const { return fato_use_[fato]; }
  [[nodiscard]] const Calendar& LinkUse(std::size_t link) const { return calendars_[link]; }
  [[nodiscard]] int LinkRuns(std::size_t link) const { return link_runs_[link]; }

 private:
  [[nodiscard]] std::size_t Pair(std::size_t fato, std::size_t stand) const { return fato * stand_count_ + stand; }
  [[nodiscard]] static DeckPath* Known(std::optional<DeckPath>& path) { return path ? &*path : nullptr; }
  [[nodiscard]] DeckPath PathOf(const std::vector<models::TaxiLeg>& way, const models::VertiportDesign& design,
                                double speed_mps) const;
  void FindMeetingLinks(const models::VertiportDesign& design);

  std::size_t stand_count_{};
  double clearance_s_{};
  bool one_taxi_at_a_time_{};
  bool lone_fato_{};
  std::vector<std::size_t> landing_;
  std::vector<std::size_t> takeoff_;
  std::vector<std::size_t> stands_;
  std::vector<std::string> without_charger_;
  // One for each link, then the one of the whole ground, then those of the FATOs: one each, or one for all.
  std::vector<Calendar> calendars_;
  std::size_t ground_calendar_{};
  std::vector<std::size_t> fato_calendar_;
  std::vector<Calendar> fato_use_;
  std::vector<int> link_runs_;
  std::vector<std::vector<std::size_t>> conflicts_;  // of each link: itself, then the links it meets
  std::vector<std::optional<DeckPath>> in_;
  std::vector<std::optional<DeckPath>> out_;
};

}  // namespace aerodt::engine::simulation::capacity
