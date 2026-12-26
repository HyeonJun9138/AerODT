#pragma once

// How fast this computer can play the day, and the speed the day is played at.
//
// The operator picks a speed. The server can only fly as many simulated seconds a second as the engine and the heartbeat
// around it leave time for, and that changes over the day with the traffic: measured 2026-11-23 on the development PC
// (32 threads), about 17x with up to 19 aircraft airborne and about 5x with 40-46, engine alone, less with a browser
// watching. A speed above that is not played. The day falls behind it, and the map, told the picked speed, runs ahead of
// the newest state, stops, and runs again.
//
// The session reports every heartbeat: the wall seconds since the last one, the simulated seconds accepted up to the
// playback limit (including the change in the fraction waiting for a full decision tick), the engine's wall seconds and the
// wall seconds the heartbeat was busy. Over the last kWindowS of heartbeats (those of the first kWarmupS after a change of
// speed are left out: they still catch up with the old one) the middle of the heartbeats' own rates (simulated per wall
// second) is what the day achieved: one heartbeat held up for a second (a burst of ground clearances) does not move it,
// heartbeats that are all slow do.
//
// - Down, measured: when the day has achieved less than kBehind of the speed it plays at for kLowerAfterS, it is played at
//   the fastest level not above what it achieved, and speeds from there up are not offered for kRetryAfterS. The levels are
//   finer than the operator's steps (kPlaybackLevels: x3, x3.5 between x2 and x4): measured 2026-11-23 a day that achieved
//   x3.4 at x4 was otherwise played at x2.
// - Up, worked out: a heartbeat busy for `rest` besides the engine, whose engine takes `engine` per simulated second, flies
//   speed s in heartbeats of T = (rest + kGapS) / (1 - s * engine); a heartbeat flies at most kMaxSliceS, so s is kept up
//   while s * T fits in that (`KeepsUp`, both costs taken as 1/kDuty of what was measured). A faster step, never above the
//   operator's, is played once it has been kept up that way for kRaiseAfterS. The working out only ever raises: a speed is
//   lowered only on what was achieved. (A first version also lowered on it and on 2026-11-23 read x0.5-x2 where the server
//   flew x8: its first heartbeat, opening the day, cost seconds, and a 10 Hz heartbeat was assumed where a busy server's
//   heartbeats run longer.)
//
// The session flies each heartbeat `SliceFor(speed, usual)` simulated seconds: the usual slice (0.6 s at x4) or, when the
// heartbeats of the window have taken longer than that slice stands for at that speed (their middle one, so one late
// heartbeat changes nothing), the simulated seconds that middle heartbeat stands for, up to kMaxSliceS. A heartbeat's own
// cost is then paid once per larger slice instead of once per usual one: at about 75 ms a heartbeat (measured with a browser
// watching) x4 was not kept up in 0.6 s slices and was in 1-2 s ones. A day that keeps up in the usual slices is flown
// exactly as before. If the engine itself is consistently too slow, a larger batch cannot recover the rate; its work is
// bounded while the speed settles.
//
// Wall time only. Nothing here is read by the simulation; the day flies the same whatever speed it is played at (the slices
// split it into the same 0.2 s steps). One thread at a time.

#include <array>
#include <deque>
#include <optional>
#include <utility>
#include <vector>

#include "aerodt/foundation/records/number.hpp"

namespace aerodt::solutions::aam::mission {

// A speed is shown as it was given: x4 stays 4, x3.5 stays 3.5.
using PlaybackSpeed = foundation::records::Number;

inline constexpr double kWindowS = 6.0;       // wall seconds of heartbeats the rates are read over
inline constexpr double kWarmupS = 2.0;       // after a change of speed, wall seconds left out of the window
inline constexpr double kSettleS = 5.0;       // after a change of speed, wall seconds before it is judged
inline constexpr double kBehind = .9;         // achieved less than this share of the speed: not kept up
inline constexpr double kLowerAfterS = 3.0;   // not kept up this long: down to the step achieved
inline constexpr double kRetryAfterS = 60.0;  // steps above one not kept up are not offered again sooner
inline constexpr double kGapS = .005;         // the shortest wait between two heartbeats
inline constexpr double kDuty = .9;           // the share of the time the measured work may take, going up
inline constexpr double kMaxSliceS = 2.0;     // the most simulated seconds one heartbeat flies
inline constexpr double kViewEngineS = .16;   // wall time budget inside a saturated dashboard's fleet lock
inline constexpr double kRaiseAfterS = 10.0;  // a faster level kept up this long: up to it
// The speeds the day may be played at below the operator's (any of the operator's steps too).
inline constexpr std::array<PlaybackSpeed, 13> kPlaybackLevels{1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 7, 8, 9, 10};

// What one heartbeat of the playing day took.
struct Heartbeat {
  double wall_s{};               // since the heartbeat before
  double simulated_s{};          // accepted up to the playback limit
  double engine_s{};             // of the wall time, in the engine
  std::optional<double> busy_s;  // of the wall time, engine and everything else; nothing when it was not measured
};

class PlaybackCapacity {
 public:
  struct Beat {
    double at_s{};
    Heartbeat took;
  };
  struct Costs {
    double engine_s{};  // engine wall seconds per simulated second
    double rest_s{};    // wall seconds a heartbeat is busy besides the engine
  };
  // A speed that was not kept up.
  struct Shortfall {
    PlaybackSpeed speed;
    double at_s{};
    double achieved{};
  };

  // `speeds`: the steps the operator can pick. Throws std::out_of_range when there are none.
  explicit PlaybackCapacity(std::vector<PlaybackSpeed> speeds);

  // A new day, or the same day from its start: nothing measured yet.
  void Reset();
  // The day stopped playing: the window starts again when it plays.
  void Pause();
  // One heartbeat while the day plays at `speed`. Times that cannot be (not finite, negative) are not taken.
  void Observe(double now_s, const Heartbeat& took, PlaybackSpeed speed);

  // Whether the speed playing has been played long enough to say how it goes.
  [[nodiscard]] bool Judged(double now_s) const;
  // The middle heartbeat's simulated seconds per wall second over the window.
  [[nodiscard]] std::optional<double> Achieved() const;
  [[nodiscard]] std::optional<Costs> MeasuredCosts() const;
  // Bounds the engine's work during saturation, otherwise spreads a heartbeat's own cost over more simulated seconds.
  [[nodiscard]] double SliceFor(double speed, double usual_s) const;
  // Whether `speed` would be kept up, worked out from the measured costs. Nothing: not known.
  [[nodiscard]] std::optional<bool> KeepsUp(double speed) const;
  // The fastest level the day may be played at now, or nothing while nothing limits it: below the levels not kept up lately
  // and, while behind, not above what was achieved.
  [[nodiscard]] std::optional<PlaybackSpeed> Ceiling(double now_s) const;
  // The fastest of the operator's steps offered now, or nothing while nothing limits it.
  [[nodiscard]] std::optional<PlaybackSpeed> Allowed(double now_s) const;
  // The speed this computer is reckoned to keep up now, for the console.
  [[nodiscard]] std::optional<PlaybackSpeed> Capacity(double now_s) const;
  // The speed to play at now, given the operator's and the one playing.
  [[nodiscard]] PlaybackSpeed Limit(PlaybackSpeed requested, PlaybackSpeed current, double now_s);

  [[nodiscard]] const std::vector<PlaybackSpeed>& Speeds() const { return speeds_; }
  [[nodiscard]] const std::vector<PlaybackSpeed>& Levels() const { return levels_; }
  [[nodiscard]] const std::deque<Beat>& Beats() const { return beats_; }
  // In the order the speeds were first not kept up.
  [[nodiscard]] const std::vector<Shortfall>& Failed() const { return failed_; }
  // The speed the window is about, and since when it plays.
  [[nodiscard]] std::optional<PlaybackSpeed> Speed() const { return speed_; }
  [[nodiscard]] std::optional<double> Since() const { return since_s_; }

 private:
  [[nodiscard]] bool Behind(double now_s) const;
  // The slowest speed that was not kept up lately.
  [[nodiscard]] const Shortfall* SlowestRecent(double now_s) const;

  std::vector<PlaybackSpeed> speeds_;
  std::vector<PlaybackSpeed> levels_;
  std::deque<Beat> beats_;
  std::vector<Shortfall> failed_;
  std::optional<PlaybackSpeed> speed_;
  std::optional<double> since_s_;
  std::optional<double> over_since_s_;
  std::optional<double> room_since_s_;
};

}  // namespace aerodt::solutions::aam::mission
