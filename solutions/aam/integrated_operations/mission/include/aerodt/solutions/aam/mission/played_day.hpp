#pragma once

// One loaded day and the clock it is played by: how the time of the day follows the time on the wall, what a heartbeat of the
// screen gets, and what is written down on the way.
//
// Three things are kept apart. The schedule is a document that nobody edits here. The engine owns places and phases and is the
// only thing that moves an aircraft. The played day owns the clock. The commands of the operator are Python and change the day
// through the methods that need its lock.

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <exception>
#include <limits>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <thread>
#include <vector>

#include "aerodt/data/simulation/operations_history.hpp"
#include "aerodt/foundation/records/json.hpp"
#include "aerodt/solutions/aam/mission/day_lock.hpp"
#include "aerodt/solutions/aam/mission/day_recorder.hpp"
#include "aerodt/solutions/aam/mission/fleet_frame.hpp"
#include "aerodt/solutions/aam/mission/heartbeat_rows.hpp"
#include "aerodt/solutions/aam/mission/pilot_mailbox.hpp"
#include "aerodt/solutions/aam/mission/playback_capacity.hpp"
#include "aerodt/solutions/aam/mission/prediction_samples.hpp"
#include "aerodt/solutions/aam/mission/scenario_day_engine.hpp"

namespace aerodt::solutions::aam::mission {

enum class DayState { kIdle, kReady, kPlaying, kPaused, kFinished };
[[nodiscard]] const char* NameOf(DayState state);  // `playing`, as everybody outside is told

// What everybody may read at any time.
struct DayBoard {
  DayState state{DayState::kIdle};
  PlaybackSpeed speed{1};            // it is played at
  PlaybackSpeed requested_speed{1};  // the operator asked for; faster than `speed` while this computer cannot keep up
  bool loaded{false};
  bool control_open{false};
  bool next_day_pending{false};
  std::optional<std::string> manual_aircraft;  // the one a person flies
  std::int64_t version{0};                     // goes up when a change begins that a status must not miss
  std::int64_t day{0};                         // another number for every engine that is put on

  // Opening the console decides this and not playing: the operator then looks at the scheduled morning with its aircraft on
  // their decks, and that is already the day.
  [[nodiscard]] bool Shows() const { return loaded && control_open; }
  friend bool operator==(const DayBoard& a, const DayBoard& b);
};

// What a status shows of the running day, as the last tick or `status()` left it.
struct DayNumbers {
  DayBoard board;
  std::optional<PlaybackSpeed> max_speed;   // the fastest this computer keeps up now
  std::optional<PlaybackSpeed> capacity_x;  // a kept speed is a whole number, a measured one is not
  std::optional<double> epoch_s;            // none while the twin does not show the day
  std::int64_t charging_aircraft{0};
  std::int64_t rows{0};
  std::int64_t events{0};
  std::shared_ptr<const foundation::records::Json> engine;  // ScenarioDayEngine::Summary
};

// What one heartbeat leaves for the screen.
struct DayView {
  std::shared_ptr<const FleetFrame> frame;  // null: the twin does not show the day
  PlaybackSpeed rate{0.0};                  // seconds of the day per second, 0.0 while it stands
  // Of a day that flies itself: every new frame since the last look, the newest last; at most the last 10 s of the day.
  std::vector<std::shared_ptr<const FleetFrame>> passed;
  std::string problem;             // Python name of the exception of this heartbeat, else of the one that paused the day
  std::vector<std::string> notes;  // for the log, at most 20
};

class PlayedDay {
 public:
  static constexpr double kStepS = 0.2;  // of the day, like the next four
  // How much of the day one tick may cover. A tab in the background stops being ticked; when it comes back the gap must not be
  // flown at once, because every hold in it would resolve at once.
  static constexpr double kMaxAdvanceS = 120.0;
  static constexpr double kMaxAdvanceWithPilotsS = 12.0;
  // Fine enough to draw a path from, coarse enough that a day is a file somebody can download.
  static constexpr double kRecordEveryS = 1.0;
  // A slice of the screen: at least this much, or this many seconds of the wall.
  static constexpr double kSliceS = 0.25;
  static constexpr double kSliceWallS = 0.12;
  // Of the clock on the wall: the numbers of a day that stands are put anew at most this often.
  static constexpr double kNumbersEveryS = 0.25;
  // The thread's: a day that stands is looked at this often, and this much of the day is kept for who comes late.
  static constexpr double kStandingEveryS = 1.0;
  static constexpr double kPassedS = 10.0;
  static constexpr std::size_t kMostNotes = 20;

  static constexpr double kManualAdviceEveryS = 1.0;  // of Now(): on a day that stands somebody still flies

  explicit PlayedDay(std::vector<PlaybackSpeed> speeds);
  virtual ~PlayedDay() = default;  // ends no thread: whoever let it fly has called StopFlying
  PlayedDay(const PlayedDay&) = delete;
  PlayedDay& operator=(const PlayedDay&) = delete;
  // Before the first tick.
  void Measure(std::shared_ptr<HeartbeatRows> rows) { measured_ = std::move(rows); }

  [[nodiscard]] DayLock& Lock() const { return lock_; }

  // With the lock, else they throw: what a command puts in place.
  void PutOn(std::shared_ptr<ScenarioDayEngine> engine);  // null: no day is loaded
  // Of the day's date, and the date as its plan writes it; without a date it is today's.
  void SetMidnight(std::optional<double> epoch_s, std::optional<std::string> date = std::nullopt);
  void RecordWith(std::shared_ptr<DayRecorder> recorder);  // null: nothing is written
  // Lets go of the engine and the recorder WITHOUT the lock: only for a day that nobody can reach and that does not fly.
  void Abandon();
  void KeepHistory(std::shared_ptr<data::simulation::OperationsHistory> history);
  // A new day, or the same one from its start: history empty, pace forgotten, nothing recorded or anchored yet. What the last
  // heartbeats flew and cost stays.
  void Begin();
  // From now on the day runs from here; it does not run.
  void Anchor(double time_s);
  void ForgetAnchor();
  void Change(DayBoard board);  // `loaded` and `day` belong to PutOn
  // The real instant the day is at, for everything else in the sky; none while the twin does not show it.
  [[nodiscard]] std::optional<double> EpochS() const;
  // The numbers of this moment, for everybody.
  DayNumbers PutNumbers();
  [[nodiscard]] PlaybackCapacity& Playback() { return playback_; }
  [[nodiscard]] const std::shared_ptr<data::simulation::OperationsHistory>& History() const { return history_; }
  [[nodiscard]] double SubstepS() const { return substep_s_; }

  // The day flies itself: a thread makes a heartbeat every `beat_s` seconds, until StopFlying. That returns when the thread has
  // ended, also to a second caller, and throws when the caller has the day's lock: he would wait for who waits for him.
  void StartFlying(double beat_s);
  void StopFlying();
  [[nodiscard]] bool Flying() const { return flying_; }

  // With the lock: the day goes on.
  // To where the clock says it should be, at most `max_advance_s`. Whether it moved.
  virtual bool Tick(std::optional<double> max_advance_s = std::nullopt);
  // One heartbeat: a slice, and what the screen gets of it.
  DayView Advance();
  // History, tracks, events and diagnostics of this moment.
  void Record();

  // What a forecast of a flight is given (prediction_samples.hpp). Nothing while the day does not show.
  std::optional<PredictionInput> InputOf(const std::string& entity_id);
  std::optional<LearnedInput> LearnedInputOf(const std::string& entity_id, const std::string& scenario_id);
  [[nodiscard]] const PredictionSamples& Samples() const { return samples_; }
  void ForgetSamples();  // another day, or the same one from its start

  // Who flies by hand (played_day_by_hand.cpp). Works out what he is told and keeps it for him; null when he flies nothing.
  std::shared_ptr<const foundation::records::Json> TellPilot(const std::string& aircraft_id);
  void ForgetPilots();  // nothing that was sent to a day that is gone may reach the next one

  // Without the lock, from any thread.
  [[nodiscard]] const std::shared_ptr<PilotMailbox>& Mailbox() const { return mailbox_; }  // always the same one
  // Leaves a pose for the next tick. False when no day is loaded.
  bool PlaceByHand(const std::string& aircraft_id, WaitingPose pose);
  [[nodiscard]] DayBoard Board() const;
  // None from the beginning of a change to its status.
  [[nodiscard]] std::optional<DayNumbers> Numbers() const;
  // Of a day that flies itself. For the one reader of the application: takes `passed` and `notes` away.
  DayView Newest();
  // For everybody else: takes nothing.
  [[nodiscard]] DayView Look() const;
  // A connected socket that does not block. It gets one byte after every heartbeat of a day that shows. None: when this
  // returns, nothing more is sent.
  void SetBell(std::optional<std::uintptr_t> socket);
  // Whether the thread writes the text of the aircraft ahead.
  void SetListening(bool somebody) { listening_ = somebody; }
  // A pose waits, or somebody watches the aircraft he flies: the thread calls PumpManual.
  void TellManualWork() { manual_work_ = true; }
  // What the heartbeat cost whoever shows it. Not heard while the day flies itself.
  void NoteHeartbeat(double seconds);

 protected:
  // The clock on the wall, UNIX seconds; a session may have its own.
  [[nodiscard]] virtual double Now() const;
  // Read twice, around the engine.
  [[nodiscard]] virtual double WorkClock() const;
  [[nodiscard]] virtual std::shared_ptr<data::simulation::OperationsHistory> NewHistory() const;
  // The aircraft of this moment, for the recorder.
  virtual void Track(DayRecorder& recorder, std::shared_ptr<const FleetFrame> frame) { recorder.Track(std::move(frame)); }

  // The hooks, called with the day's lock.
  virtual void PumpManual();  // the poses of who flies by hand, and once a second what he is told
  virtual void CollectGarbageQuietly() {}
  virtual void DayOver() {}  // the state is `finished`; it may begin the next day, and puts the numbers itself

  // What PumpManual does for one aircraft, with the lock.
  virtual bool PlacePose(const std::string& aircraft_id, const std::shared_ptr<const WaitingPose>& waiting);
  virtual std::shared_ptr<const foundation::records::Json> AdviceNow(const std::string& aircraft_id);

  // The thread. Nothing that is thrown gets out of it.
  virtual void Fly(double beat_s);
  struct Told {
    std::string name;  // of the exception in Python
    std::string text;
  };
  [[nodiscard]] virtual Told Explain(const std::exception_ptr& problem) const;

  void MustOwn() const;

  // What the recorder and the heartbeats kept, for the tests that begin in the middle of a day.
  std::optional<double> last_track_s_;
  std::int64_t recorded_diagnostic_{0};

 private:
  class Lap;

  [[nodiscard]] double SliceS() const;
  [[nodiscard]] DayView Finish();  // the frame, the numbers, the notes
  // One round of the thread: the heartbeat, its text, the board.
  void FlyOnce(double beat_s);
  DayView Failed(const std::exception_ptr& problem);  // the end of a heartbeat that threw
  void Show(DayView view, std::int64_t day);
  void ForgetView();  // with `board_mutex_`: the screen forgets the day at once
  void Ring();        // with `board_mutex_`
  void FitSpeed(double began_s);
  [[nodiscard]] double Midnight() const;
  // The engine whose flights are forecast. Null while the day does not show.
  [[nodiscard]] engine::simulation::ScenarioEngine* Forecast() const;
  std::shared_ptr<const foundation::records::Json> KeepAdvice(const std::string& aircraft_id);
  [[nodiscard]] std::shared_ptr<const FleetFrame> TakeFrame() const;
  void SetState(DayState state);
  void NamePython(const std::vector<std::string>& parts);
  [[nodiscard]] bool NumbersAreCurrent() const;

  std::shared_ptr<HeartbeatRows> measured_;
  const std::shared_ptr<PilotMailbox> mailbox_ = std::make_shared<PilotMailbox>();  // has a lock of its own
  // The day's lock guards everything down to the board.
  mutable DayLock lock_;
  std::shared_ptr<ScenarioDayEngine> engine_;
  std::shared_ptr<DayRecorder> recorder_;
  std::shared_ptr<data::simulation::OperationsHistory> history_;
  PlaybackCapacity playback_;
  PredictionSamples samples_;
  std::optional<double> midnight_epoch_s_;
  std::optional<std::string> date_;
  double advice_at_{-std::numeric_limits<double>::infinity()};  // when the pilots were told last
  struct Start {
    double wall_s{0.0};
    double time_s{0.0};  // with the part of a step that was not due
  };
  std::optional<Start> anchor_;
  double substep_s_{0.0};      // of the day: passed, but not a whole step yet
  double flown_s_{0.0};        // of the day, since the last heartbeat
  double worked_s_{0.0};       // the engine's work for it
  double last_worked_s_{0.0};  // and for the heartbeat before
  std::optional<double> last_view_at_;
  std::size_t recorded_events_{0};
  std::shared_ptr<const FleetFrame> track_frame_;  // the one Record made in this tick
  double numbers_at_{0.0};
  std::vector<std::string> notes_;
  bool named_python_{false};  // the log knows what of this day is Python
  bool may_cut_{false};     // the thread is in Tick: it ends early when somebody waits for the day
  bool cut_{false};         // it did
  std::string paused_by_;   // Python name of the exception that paused the day, until the clock is set again
  std::string told_;        // the problem that was noted last

  // For a few instructions; nothing is called with it but the send of the bell.
  mutable std::mutex board_mutex_;
  DayBoard board_;  // written with both locks, read with either
  std::optional<DayNumbers> numbers_;
  std::optional<double> heartbeat_cost_s_;
  DayView newest_;  // of the day on the board; no frames while it does not show
  std::optional<std::uintptr_t> bell_;
  std::condition_variable wake_;  // for StopFlying, and for a second caller of it
  bool stopping_{false};
  std::thread thread_;

  // The thread's own.
  std::chrono::steady_clock::time_point last_beat_;
  DayBoard last_board_;                      // as its last heartbeat left it
  std::weak_ptr<const FleetFrame> written_;  // the last one whose text was made

  std::atomic<bool> flying_{false};
  std::atomic<bool> closing_{false};
  std::atomic<bool> listening_{false};
  std::atomic<bool> manual_work_{false};
};

}  // namespace aerodt::solutions::aam::mission
