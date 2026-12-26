// The played day as Python sees it: `class ScenarioSession(ReplaceableMethods, PlayedDay, ScenarioObservation)`.
//
// Here is who has which lock. The day's lock comes first, then the one of Python: whoever wants the day gives Python's lock back
// while he waits (DayOwner), because the one he waits for may need it.
#include "aerodt/solutions/aam/mission/played_day.hpp"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <type_traits>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/contract_casters.hpp"
#include "aerodt/communication/python/history_window.hpp"
#include "aerodt/communication/python/live_entities_face.hpp"
#include "aerodt/communication/python/operations_history_face.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/python_thread.hpp"
#include "aerodt/communication/python/replaceable.hpp"
#include "aerodt/communication/python/seat_slot.hpp"
#include "day_panels.hpp"
#include "native_day_engine.hpp"
#include "recorder_face.hpp"
#include "waiting_pose.hpp"

namespace mission = aerodt::solutions::aam::mission;
namespace python = aerodt::communication::python;
using aerodt::data::simulation::OperationsHistory;
using aerodt::engine::contracts::TwinEntity;
using aerodt::engine::contracts::UamPredictionIntent;
using aerodt::engine::simulation::ScenarioEngine;
using aerodt::foundation::records::Json;
using aerodt::foundation::records::Number;
using aerodt::foundation::records::OrNull;
using mission::DayBoard;
using mission::DayRecorder;
using mission::DayState;

namespace {

class SessionFace;

// The only place that takes the day. With the interpreter lock, and with it again afterwards. Python code has the day then: its
// engine looks at its seats again before the next step.
class DayOwner {
 public:
  explicit DayOwner(const SessionFace& session);
  ~DayOwner() { lock_.unlock(); }
  DayOwner(const DayOwner&) = delete;
  DayOwner& operator=(const DayOwner&) = delete;

 private:
  mission::DayLock& lock_;
};

[[nodiscard]] DayState StateOf(const std::string& name) {
  for (const DayState state : {DayState::kIdle, DayState::kReady, DayState::kPlaying, DayState::kPaused, DayState::kFinished})
    if (name == NameOf(state)) return state;
  throw py::value_error("no state of a day: " + name);
}

class SessionFace final : public mission::PlayedDay, public python::HoldsPython {
 public:
  explicit SessionFace(std::vector<mission::PlaybackSpeed> speeds) : PlayedDay(std::move(speeds)) {
    const DayOwner day(*this);
    KeepHistory(nullptr);
  }

  // ---- called by C++, with or without the interpreter lock
  bool Tick(std::optional<double> max_advance_s) override {
    return methods.Call<bool>(kTick, *this, [&] {
      if (day_engine_) day_engine_->KeepRows(TellsRows());
      const WithPython held(*this);
      return PlayedDay::Tick(max_advance_s);
    }, max_advance_s);
  }

  // Holds the interpreter lock, once for a whole piece of work, while something of Python is in reach; question by question it
  // would be waited for each time. And holds the engine, which a hook may put away. Nothing for an engine that is all C++.
  class WithPython {
   public:
    explicit WithPython(const SessionFace& session) {
      if (!session.day_engine_ || !session.day_engine_->AsksPython()) return;
      lock_.emplace();
      engine_ = session.day_engine_;
    }

   private:
    std::optional<py::gil_scoped_acquire> lock_;
    std::shared_ptr<mission::NativeDayEngine> engine_;  // let go of before the lock
  };

  // ---- called by Python, with the interpreter lock
  void SetEngine(const py::object& given) {
    const DayOwner day(*this);
    if (!given.is_none() && !mission::NativeEngineOf(given)) mission::ThrowNoNativeEngine();
    const auto face = given.is_none() ? nullptr : std::make_shared<mission::NativeDayEngine>(given);
    PutOn(face);
    people = std::make_shared<mission::DeckPeople>();
    day_engine_ = face;
    engine.Set(given, face);  // last: it lets go of the engine before
  }
  void SetRecorder(const py::object& given) {
    const DayOwner day(*this);
    auto face = given.is_none() ? nullptr : given.cast<std::shared_ptr<mission::RecorderFace>>();
    RecordWith(face);
    recorder_face_ = face.get();
    recorder.Set(given, std::move(face));
  }
  template <typename Edit>
  void ChangeBoard(Edit&& edit) {
    const DayOwner day(*this);
    DayBoard board = Board();
    edit(board);
    Change(std::move(board));
  }
  // With the interpreter lock.
  [[nodiscard]] std::vector<std::string> AsksOfPython() const {
    if (!day_engine_) return {};
    day_engine_->Engine().LookAtSeats();
    return day_engine_->PythonParts();
  }
  // The name of the plan, and the one of this run of it. Written with the day's lock and Python's, so either is enough to read.
  void Rename(std::string SessionFace::* member, std::string text) {
    const DayOwner day(*this);
    this->*member = std::move(text);
  }

  // Calls `ask(engine)` with the day's lock and without Python's; nothing without a day. The two rows of `lock.<row>` say how
  // long it waited for the day and how long it held it.
  template <typename Ask>
  [[nodiscard]] auto WithEngine(const std::string& row, Ask&& ask)
      -> std::optional<std::invoke_result_t<Ask, ScenarioEngine&>> {
    const py::gil_scoped_release unlocked;
    const bool nested = Lock().OwnedByThisThread();
    const auto asked = std::chrono::steady_clock::now();
    const std::lock_guard day(Lock());
    const auto began = std::chrono::steady_clock::now();
    if (!day_engine_) return std::nullopt;
    auto answer = ask(day_engine_->Engine());
    if (rows && !nested) {
      const auto seconds = [](auto span) { return std::chrono::duration<double>(span).count(); };
      rows->Add("lock." + row + ".wait", seconds(began - asked));
      rows->Add("lock." + row + ".hold", seconds(std::chrono::steady_clock::now() - began));
    }
    return answer;
  }
  // One panel (day_panels.hpp); null when there is nothing to say.
  [[nodiscard]] Json Ask(const std::string& asked, const std::string& id) {
    const mission::Panel panel = mission::PanelOf(asked);
    auto answer = WithEngine(asked, [&](ScenarioEngine& flown) {
      mission::FleetRows fleet(flown);
      if (panel == mission::Panel::kSchedule) {
        History()->Observe(*flown.events);
        return mission::DeckSchedulePanel(fleet, *History(), id);
      }
      Json told = mission::AnswerOf(panel, fleet, *people, id, NameOf(Board().state));
      if (panel == mission::Panel::kPassengers) {
        const std::optional<double> epoch_s = EpochS();
        told.Set("state_time", OrNull(epoch_s));
        told.Set("scenario_id", scenario_id);
      }
      return told;
    });
    return answer ? std::move(*answer) : mission::AnswerWithoutADay(panel);
  }

  std::string scenario_id;
  std::string name;
  std::shared_ptr<mission::DeckPeople> people = std::make_shared<mission::DeckPeople>();  // of the day that is on, never null

  [[nodiscard]] py::object Clock() const { return now_ ? now_ : py::module_::import("time").attr("time"); }
  [[nodiscard]] static bool IsOwnClock(const py::object& clock) { return !clock.is(py::module_::import("time").attr("time")); }
  void SetClock(const py::object& clock) {
    const bool own = IsOwnClock(clock);
    const py::object before = std::exchange(now_, own ? clock : py::object());
    has_own_clock_ = own;
  }
  [[nodiscard]] py::object GetWorkClock() const { return work_clock_ ? work_clock_ : py::none(); }
  void SetWorkClock(const py::object& clock) {
    const py::object before = std::exchange(work_clock_, clock.is_none() ? py::object() : clock);
    has_own_work_clock_ = !clock.is_none();
  }

  // The collector walks these while the day flies: they change with the interpreter lock only.
  int VisitPython(visitproc visit, void* arg) const override {
    if (const int stop = engine.VisitPython(visit, arg)) return stop;
    if (const int stop = recorder.VisitPython(visit, arg)) return stop;
    if (day_engine_) Py_VISIT(day_engine_->Kept());
    Py_VISIT(now_.ptr());
    Py_VISIT(work_clock_.ptr());
    return methods.VisitPython(visit, arg);
  }
  // Python code has the day, or had it.
  void NotePython() const {
    if (day_engine_) day_engine_->LookAgain();
  }
  // Without the day's lock: nobody can reach this day any more, but at the end of the interpreter a thread may be gone that had it.
  void ReleasePython() override {
    Abandon();
    day_engine_.reset();
    recorder_face_ = nullptr;
    engine.ReleasePython();
    recorder.ReleasePython();
    const py::object clock = std::exchange(now_, {}), work_clock = std::exchange(work_clock_, {});
    has_own_clock_ = has_own_work_clock_ = false;
    methods.ReleasePython();
  }

  using PlayedDay::last_track_s_;
  using PlayedDay::recorded_diagnostic_;

  enum Method { kTick, kPumpManual, kPlacePose, kAdviceNow, kCollect, kDayOver };
  python::Replacements methods{"tick", "_pump_manual", "_place_pose", "_advice_now", "_collect_garbage_quietly", "_day_over"};
  python::SeatSlot<mission::NativeDayEngine> engine;
  python::SeatSlot<DayRecorder> recorder;
  std::shared_ptr<mission::HeartbeatRows> rows;

  [[nodiscard]] bool HasOwnClock() const { return has_own_clock_; }

  // ---- the aircraft that are flown by hand
  void PumpManual() override {
    methods.Call<void>(kPumpManual, *this, [this] { PlayedDay::PumpManual(); });
  }
  bool PlacePose(const std::string& aircraft_id, const std::shared_ptr<const mission::WaitingPose>& waiting) override {
    const auto native = [&] {
      LookNow();
      return PlayedDay::PlacePose(aircraft_id, waiting);
    };
    return methods.Call<bool>(kPlacePose, *this, native, aircraft_id, std::const_pointer_cast<mission::WaitingPose>(waiting));
  }
  std::shared_ptr<const Json> AdviceNow(const std::string& aircraft_id) override {
    const auto native = [&] {
      LookNow();
      return PlayedDay::AdviceNow(aircraft_id);
    };
    return methods.Call<std::shared_ptr<const Json>>(kAdviceNow, *this, native, aircraft_id);
  }

 protected:
  void Fly(double beat_s) override {
    const python::PythonThread known("played-day");
    PlayedDay::Fly(beat_s);
  }
  Told Explain(const std::exception_ptr& problem) const override {
    const py::gil_scoped_acquire lock;
    const auto told = [](const py::error_already_set& error) {
      return Told{error.type().attr("__name__").cast<std::string>(), error.what()};
    };
    try {
      std::rethrow_exception(problem);
    } catch (const py::error_already_set& error) {
      return told(error);
    } catch (const python::PythonProblem& error) {
      return told(error.Original());
    } catch (...) {
      return PlayedDay::Explain(problem);
    }
  }
  double Now() const override {
    if (!has_own_clock_) return PlayedDay::Now();
    const py::gil_scoped_acquire lock;
    return python::CallPython<double>("now", Clock());
  }
  double WorkClock() const override {
    if (!has_own_work_clock_) return PlayedDay::WorkClock();
    const py::gil_scoped_acquire lock;
    const py::object clock = work_clock_;
    return clock ? python::CallPython<double>("work_clock", clock) : PlayedDay::WorkClock();
  }
  std::shared_ptr<OperationsHistory> NewHistory() const override {
    const py::gil_scoped_acquire lock;
    return std::make_shared<python::HistoryFace>();
  }
  void Track(DayRecorder& to, std::shared_ptr<const mission::FleetFrame> frame) override {
    // Asked is what this tick has read, not who listens by now: Python may have put its function there since the tick began.
    if (!day_engine_ || !day_engine_->Rows()) return PlayedDay::Track(to, std::move(frame));
    const py::gil_scoped_acquire lock;
    recorder.Given().attr("track")(frame->TimeS(), day_engine_->Rows());
  }
  void CollectGarbageQuietly() override {
    methods.Call<void>(kCollect, *this, [this] { PlayedDay::CollectGarbageQuietly(); });
  }
  void DayOver() override {
    methods.Call<void>(kDayOver, *this, [this] { PlayedDay::DayOver(); });
  }

 private:
  // Python may have put something of its own on a seat since the last step.
  void LookNow() const {
    if (day_engine_) day_engine_->LookNow();
  }
  // Somebody listens to the tracks with a function of his own, which gets the rows of `states()`.
  [[nodiscard]] bool TellsRows() const {
    return recorder_face_ && recorder_face_->methods.Replaced(mission::RecorderFace::kTrack);
  }

  std::shared_ptr<mission::NativeDayEngine> day_engine_;
  mission::RecorderFace* recorder_face_{nullptr};
  py::object now_;
  py::object work_clock_;
  std::atomic<bool> has_own_clock_{false};
  std::atomic<bool> has_own_work_clock_{false};
};

DayOwner::DayOwner(const SessionFace& session) : lock_(session.Lock()) {
  if (!lock_.try_lock()) {
    const py::gil_scoped_release unlocked;
    lock_.lock();
  }
  session.NotePython();
}

// `with session._lock:`; it keeps its session alive.
struct LockFace {
  py::object session;
  [[nodiscard]] mission::DayLock& Lock() const { return session.cast<SessionFace&>().Lock(); }
  bool Acquire(bool blocking) const {
    mission::DayLock& lock = Lock();
    if (!lock.try_lock()) {
      if (!blocking) return false;
      const py::gil_scoped_release unlocked;
      lock.lock();
    }
    session.cast<SessionFace&>().NotePython();
    return true;
  }
};

[[nodiscard]] py::object EntitiesOf(const std::shared_ptr<const mission::FleetFrame>& frame) {
  return frame ? py::cast(std::make_shared<python::EntitiesFace>(frame)) : py::none();
}

// One heartbeat's (epoch, entities, rate, notes); the first two None while the twin does not show the day.
[[nodiscard]] py::tuple Advance(SessionFace& self) {
  const auto began = std::chrono::steady_clock::now();
  const DayOwner day(self);
  if (self.rows) self.rows->Add("view.lock_wait", std::chrono::duration<double>(std::chrono::steady_clock::now() - began).count());
  mission::DayView view;
  {
    const py::gil_scoped_release unlocked;
    const SessionFace::WithPython held(self);
    view = self.Advance();
  }
  return py::make_tuple(view.frame ? py::object(py::float_(view.frame->EpochS())) : py::none(), EntitiesOf(view.frame),
                        python::ToPython(view.rate), view.notes);
}

// What a day that flies itself has left for the screen. The faces of the entities are made for whoever looks.
[[nodiscard]] py::object ViewOf(const mission::DayView& view) {
  py::list passed;
  for (const auto& frame : view.passed) passed.append(py::make_tuple(frame->EpochS(), EntitiesOf(frame)));
  py::dict fields;
  fields["epoch"] = view.frame ? py::object(py::float_(view.frame->EpochS())) : py::none();
  fields["entities"] = EntitiesOf(view.frame);
  fields["rate"] = view.rate;
  fields["passed"] = std::move(passed);
  fields["problem"] = view.problem;
  fields["notes"] = view.notes;
  return py::module_::import("types").attr("SimpleNamespace")(**fields);
}

[[nodiscard]] bool StartFlying(const py::object& face, double beat_s) {
  auto& self = face.cast<SessionFace&>();
  const auto wanted = py::module_::import("os").attr("environ").attr("get")("AERODT_DAY_THREAD");
  if (self.HasOwnClock() || wanted.equal(py::str("0"))) return false;
  if (self.Flying()) return true;
  python::KeepWhileRunning(face, "stop_flying", python::EndOrder::kGivers);  // before the thread begins
  try {
    self.StartFlying(beat_s);
  } catch (...) {
    python::LetGo(face);
    throw;
  }
  return true;
}

void StopFlying(const py::object& face) {
  auto& self = face.cast<SessionFace&>();
  {
    const py::gil_scoped_release unlocked;
    self.StopFlying();
  }
  if (!self.Flying()) python::LetGo(face);  // somebody may have let it fly again meanwhile
}

// A clock of the caller's: from now on he flies the day, and its thread ends.
void SetClock(const py::object& face, const py::object& clock) {
  auto& self = face.cast<SessionFace&>();
  if (self.Flying() && SessionFace::IsOwnClock(clock)) StopFlying(face);
  self.SetClock(clock);
}

[[nodiscard]] py::dict ToDict(const mission::DayNumbers& numbers) {
  const DayBoard& board = numbers.board;
  py::dict told;
  told["version"] = board.version;
  told["loaded"] = board.loaded;
  told["state"] = NameOf(board.state);
  told["speed"] = board.speed;
  told["requested_speed"] = board.requested_speed;
  told["control_open"] = board.control_open;
  told["next_day_planning"] = board.next_day_pending;
  told["manual_aircraft"] = board.manual_aircraft;
  told["max_speed"] = numbers.max_speed;
  told["capacity_x"] = numbers.capacity_x;
  told["epoch_time"] = numbers.epoch_s;
  told["charging_aircraft"] = numbers.charging_aircraft;
  told["rows"] = numbers.rows;
  told["events"] = numbers.events;
  told["engine"] = numbers.engine ? python::FromJson(*numbers.engine) : py::dict();  // its own for everybody who asks
  return told;
}

// ---- the panels --------------------------------------------------------------------------------

// The text of an answer as it is sent, with the members of `more` behind its own; None when there is nothing to say.
[[nodiscard]] std::optional<std::string> PanelText(SessionFace& self, const std::string& name, const std::string& id,
                                                   const py::object& more) {
  const Json added = more.is_none() ? Json() : python::ToJson(more);
  Json answer = self.Ask(name, id);
  if (answer.IsNull()) return std::nullopt;
  const py::gil_scoped_release unlocked;
  if (!added.IsNull() && answer.IsRecord()) {
    for (const auto& [member, value] : added.AsRecord().Members()) answer.Set(member, value);
  }
  return mission::AnswerText(answer);
}

// `events[max(0, since):][:limit]` of the list of the engine, which forgets its oldest lines.
[[nodiscard]] Json EventsOf(SessionFace& self, std::int64_t since, std::int64_t limit) {
  using aerodt::engine::simulation::LogLine;
  const auto lines = self.WithEngine("events", [&](ScenarioEngine& engine) {
    const auto size = static_cast<std::int64_t>(engine.events->size());
    const std::int64_t first = std::clamp<std::int64_t>(since, 0, size);
    const std::int64_t last = limit >= 0 ? first + std::min(limit, size - first) : std::max(first, size + std::max(limit, -size));
    return std::vector<LogLine>(engine.events->begin() + first, engine.events->begin() + last);
  });
  Json::List rows;
  if (lines) {
    for (const LogLine& line : *lines) rows.push_back(*line);
  }
  return Json(std::move(rows));
}

// What the analysis needs of one moment of the day. A line of the history is never changed once it is there, so its events are
// taken as they are and copied when somebody works with them, without the day.
struct TakenDay {
  mission::RunningDay now;
  std::vector<aerodt::data::simulation::SharedRecord> events;
  std::shared_ptr<python::HistoryFace> history;
};

[[nodiscard]] std::shared_ptr<TakenDay> TakeDay(SessionFace& self) {
  auto taken = self.WithEngine("analysis", [&](ScenarioEngine& engine) {
    self.History()->Observe(*engine.events);
    auto day = std::make_shared<TakenDay>();
    day->now = mission::CaptureDay(engine);
    day->now.scenario_id = self.scenario_id;
    day->now.name = self.name;
    day->now.state = NameOf(self.Board().state);
    day->events = self.History()->Events();
    day->history = std::dynamic_pointer_cast<python::HistoryFace>(self.History());
    return day;
  });
  return taken ? *taken : nullptr;
}

// The document of the day for its analysis, without events.
[[nodiscard]] py::object DocumentOf(const TakenDay& taken) {
  Json document;
  {
    const py::gil_scoped_release unlocked;
    mission::RunningDay now = taken.now;
    now.plans = mission::PlansOf(*now.schedule);
    document = mission::RecordsOf(std::move(now)).ToRecord();
  }
  return python::FromJson(document);
}

// ---- one aircraft flown by a person ----

// Nonsense of a stalled link does not get in: the three have to be numbers.
[[nodiscard]] bool PlaceManual(SessionFace& self, const std::string& aircraft_id, const py::kwargs& pose) {
  if (!self.Board().loaded) return false;
  for (const char* name : {"latitude", "longitude", "altitude"})
    if (!pose.contains(name) || !python::FiniteOrNothing(pose[name])) return false;
  return self.PlaceByHand(aircraft_id, mission::ReadWaitingPose(pose));
}

// Calls `ask()` with the day and without the interpreter lock, as the thread does.
template <typename Ask>
auto WithDay(SessionFace& self, Ask&& ask) {
  const DayOwner owner(self);
  const py::gil_scoped_release unlocked;
  const SessionFace::WithPython held(self);
  return ask();
}

// ---- what a forecast is given ----

[[nodiscard]] py::tuple ToPython(const mission::SampleContext& context) {
  return py::make_tuple(context.generation, context.scenario_id, context.flight_id, context.continuity_id);
}

// With the day's lock and without Python's from the first moment to the last: a browser asks these again and again, and who
// waits for Python with the day in his hands lets it stand meanwhile.
template <typename Ask>
[[nodiscard]] auto WithTheDay(SessionFace& self, const Ask& ask) {
  const py::gil_scoped_release unlocked;
  const std::lock_guard day(self.Lock());
  return ask();
}

[[nodiscard]] py::object PredictionInputOf(SessionFace& self, const py::object& entity_id) {
  const std::string name = py::str(entity_id);
  const std::optional<mission::PredictionInput> input = WithTheDay(self, [&] { return self.InputOf(name); });
  if (!input) return py::none();
  return py::make_tuple(python::ToPython(input->entity), python::ToPython(input->intent));
}

[[nodiscard]] py::object LearnedInputOf(SessionFace& self, const py::object& entity_id, const std::string& scenario_id) {
  const std::string name = py::str(entity_id);
  const std::optional<mission::LearnedInput> learned = WithTheDay(self, [&] { return self.LearnedInputOf(name, scenario_id); });
  if (!learned) return py::none();
  py::dict windows;
  windows["uam_route_mlp_short"] = python::WindowRecord(learned->short_window);
  windows["uam_route_mlp_mid"] = python::WindowRecord(learned->mid_window);
  windows["uam_route_mlp_long"] = python::WindowRecord(learned->long_window);
  py::dict answer;
  answer["entity"] = python::ToPython(learned->input.entity);
  answer["intent"] = python::ToPython(learned->input.intent);
  answer["context"] = ToPython(learned->context);
  answer["windows"] = std::move(windows);
  return answer;
}

// Whether an answer that was worked out from `captured` still belongs to what the aircraft does now.
[[nodiscard]] bool StillHolds(SessionFace& self, const py::dict& captured, const std::string& scenario_id) {
  const auto entity = python::ReadFields(captured["entity"], &TwinEntity::entity_id, &TwinEntity::state_time);
  const py::object intent = captured["intent"];
  auto before = python::ReadFields(intent, &UamPredictionIntent::phase, &UamPredictionIntent::holding, &UamPredictionIntent::target_index);
  if (const py::object waypoints = intent.attr("waypoints"); python::Truthy(waypoints))
    python::Read(waypoints[py::int_(0)], before.waypoints.emplace_back());
  std::optional<mission::SampleContext> context;
  const std::optional<mission::PredictionInput> input = WithTheDay(self, [&] {
    std::optional<mission::PredictionInput> found = self.InputOf(entity.entity_id);
    if (found) context = self.Samples().ContextOf(*found, scenario_id);
    return found;
  });
  if (!input) return false;
  const UamPredictionIntent& now = input->intent;
  const bool same_target = now.waypoints.empty() ? before.waypoints.empty()
                                                 : !before.waypoints.empty() && now.waypoints.front() == before.waypoints.front();
  return same_target && input->entity.state_time.Real() >= entity.state_time.Real() && now.phase == before.phase && now.holding == before.holding &&
         now.target_index == before.target_index && ToPython(*context).equal(captured["context"]);
}

}  // namespace

AERODT_PYTHON_BINDING(played_day, "day_panels", "day_recorder", "live_entities", "operations_history", "pilot_mailbox",
                      "playback_capacity", "scenario_engine") {
  py::class_<LockFace>(module, "DayLock")
      .def("__enter__", [](const LockFace& self) { return self.Acquire(true); })
      .def("__exit__", [](const LockFace& self, const py::args&) { self.Lock().unlock(); })
      .def("acquire", &LockFace::Acquire, py::arg("blocking") = true)
      .def("release", [](const LockFace& self) { self.Lock().unlock(); })
      .def("_is_owned", [](const LockFace& self) { return self.Lock().OwnedByThisThread(); });

  py::class_<SessionFace, std::shared_ptr<SessionFace>> day(module, "PlayedDay", python::CollectsCycles<SessionFace>());
  day.def(py::init([](const py::iterable& speeds) {
        std::vector<mission::PlaybackSpeed> steps;
        for (const auto speed : speeds) python::Read(speed, steps.emplace_back());
        return std::make_shared<SessionFace>(std::move(steps));
      }), py::arg("speeds"))
      .def("_measure", [](SessionFace& self, std::shared_ptr<mission::HeartbeatRows> rows) {
        self.rows = rows;
        self.Measure(std::move(rows));
      }, py::arg("rows"))
      .def_property_readonly("_lock", [](py::object self) { return LockFace{std::move(self)}; });

  day.attr("MAX_ADVANCE_S") = mission::PlayedDay::kMaxAdvanceS;
  day.attr("MANUAL_ADVICE_INTERVAL_S") = mission::PlayedDay::kManualAdviceEveryS;

  // What is read without the day's lock and changed with it.
  day.def_property("engine", [](const SessionFace& self) { return self.engine.Given(); }, &SessionFace::SetEngine)
      .def_property("recorder", [](const SessionFace& self) { return self.recorder.Given(); }, &SessionFace::SetRecorder)
      .def_property("state", [](const SessionFace& self) { return NameOf(self.Board().state); },
                    [](SessionFace& self, const std::string& name) {
                      self.ChangeBoard([state = StateOf(name)](DayBoard& board) { board.state = state; });
                    })
      .def_property("speed", [](const SessionFace& self) { return self.Board().speed; },
                    [](SessionFace& self, const Number& speed) { self.ChangeBoard([&](DayBoard& board) { board.speed = speed; }); })
      .def_property("requested_speed", [](const SessionFace& self) { return self.Board().requested_speed; },
                    [](SessionFace& self, const Number& speed) {
                      self.ChangeBoard([&](DayBoard& board) { board.requested_speed = speed; });
                    })
      .def_property("manual_aircraft", [](const SessionFace& self) { return self.Board().manual_aircraft; },
                    [](SessionFace& self, std::optional<std::string> aircraft_id) {
                      self.ChangeBoard([&](DayBoard& board) { board.manual_aircraft = std::move(aircraft_id); });
                    })
      .def_property("control_open", [](const SessionFace& self) { return self.Board().control_open; },
                    [](SessionFace& self, bool open) { self.ChangeBoard([&](DayBoard& board) { board.control_open = open; }); })
      .def_property("_rollover_pending", [](const SessionFace& self) { return self.Board().next_day_pending; },
                    [](SessionFace& self, bool pending) {
                      self.ChangeBoard([&](DayBoard& board) { board.next_day_pending = pending; });
                    })
      .def_property("_status_version", [](const SessionFace& self) { return self.Board().version; },
                    [](SessionFace& self, std::int64_t version) {
                      self.ChangeBoard([&](DayBoard& board) { board.version = version; });
                    })
      .def_property_readonly("_day_number", [](const SessionFace& self) { return self.Board().day; })
      .def_property("_now", &SessionFace::Clock, &SetClock)
      .def_property("work_clock", &SessionFace::GetWorkClock, &SessionFace::SetWorkClock,
                    "Read before and after the engine flies; None: the steady clock.");

  day.def_property("scenario_id", [](const SessionFace& self) { return self.scenario_id; },
                   [](SessionFace& self, std::string id) { self.Rename(&SessionFace::scenario_id, std::move(id)); })
      .def_property("name", [](const SessionFace& self) { return self.name; },
                    [](SessionFace& self, std::string text) { self.Rename(&SessionFace::name, std::move(text)); })
      .def_readonly("_people", &SessionFace::people);

  // The panels. They take the day's lock and let go of Python's while they wait and work.
  py::class_<TakenDay, std::shared_ptr<TakenDay>>(module, "TakenDay")
      .def("document", &DocumentOf, "NO LOCK. The document of the analysis, its `events` empty.")
      .def("events", [](const TakenDay& self) { return self.history->RowsOf(self.events); },
           "NO LOCK. The rows of the history up to that moment; whoever changes one copies it first.");
  day.def("_panel", [](SessionFace& self, const std::string& name, const std::string& id) {
        return python::FromJson(self.Ask(name, id));
      }, py::arg("name"), py::arg("id") = "")
      .def("panel_text", &PanelText, py::arg("name"), py::arg("id") = "", py::arg("more") = py::none(),
           "The answer of a panel as it is sent to a browser, with the members of `more` behind its own. None: there is nothing.")
      .def("_events", [](SessionFace& self, std::int64_t since, std::int64_t limit) {
        return python::FromJson(EventsOf(self, since, limit));
      }, py::arg("since"), py::arg("limit"))
      .def("_events_text", [](SessionFace& self, std::int64_t since, std::int64_t limit) {
        const Json rows = EventsOf(self, since, limit);
        const py::gil_scoped_release unlocked;
        return mission::AnswerText(rows);
      }, py::arg("since"), py::arg("limit"))
      .def("_take_day", &TakeDay, "What the analysis needs of this moment; None when no day is loaded.");

  // Parts of the day. Whoever asks them has its lock (the session's `playback` and `_operations_history` take it).
  day.def_property_readonly("_pace", &SessionFace::Playback, py::return_value_policy::reference_internal)
      .def_property("_history", [](SessionFace& self) { return std::dynamic_pointer_cast<python::HistoryFace>(self.History()); },
                    [](SessionFace& self, std::shared_ptr<python::HistoryFace> history) {
                      const DayOwner owner(self);
                      self.KeepHistory(std::move(history));
                    })
      .def_property_readonly("_substep_s", [](SessionFace& self) {
        const DayOwner owner(self);
        return self.SubstepS();
      })
      .def_property("_last_record", [](const SessionFace& self) { return self.last_track_s_; },
                    [](SessionFace& self, std::optional<double> time_s) { self.last_track_s_ = time_s; })
      .def_property("_recorded_diagnostic_sequence", [](const SessionFace& self) { return self.recorded_diagnostic_; },
                    [](SessionFace& self, std::int64_t sequence) { self.recorded_diagnostic_ = sequence; });

  // With the day's lock.
  day.def("_set_midnight", [](SessionFace& self, std::optional<double> epoch_s, std::optional<std::string> date) {
        const DayOwner owner(self);
        self.SetMidnight(epoch_s, std::move(date));
      }, py::arg("epoch_s"), py::arg("date") = py::none())
      .def("_begin", [](SessionFace& self) {
        const DayOwner owner(self);
        self.Begin();
      }, "A new day, or the same one from its start: history empty, pace forgotten, nothing recorded or anchored yet.")
      .def("_anchor", [](SessionFace& self, double time_s) {
        const DayOwner owner(self);
        self.Anchor(time_s);
      }, py::arg("time_s"), "From now on the day runs from here.")
      .def("_forget_anchor", [](SessionFace& self) {
        const DayOwner owner(self);
        self.ForgetAnchor();
      })
      .def("_record", [](SessionFace& self) {
        const DayOwner owner(self);
        const SessionFace::WithPython held(self);
        self.Record();
      })
      .def("_put_numbers", [](SessionFace& self) {
        const DayOwner owner(self);
        return ToDict(self.PutNumbers());
      }, "The numbers of a status at this moment, for everybody.")
      .def("_numbers", [](const SessionFace& self) -> std::optional<py::dict> {
        const auto numbers = self.Numbers();
        if (!numbers) return std::nullopt;
        return ToDict(*numbers);
      }, "NO LOCK. The last ones; None from the beginning of a change to its status.")
      .def("_advance", &Advance)
      .def("note_heartbeat", &SessionFace::NoteHeartbeat, py::arg("seconds"),
           "NO LOCK. The wall time of the heartbeat that just showed the day; the next one reads it.");
  // A day that flies itself.
  day.def("start_flying", &StartFlying, py::arg("beat_s"),
          "The day makes a heartbeat every `beat_s` seconds from now on, on a thread of its own. False, and nothing happens, with a "
          "clock of the caller's or with AERODT_DAY_THREAD=0: then advance_view() is the heartbeat.")
      .def("stop_flying", &StopFlying, "Returns when the thread has ended. Not with the day's lock.")
      .def_property_readonly("flying", &SessionFace::Flying)
      .def_property_readonly("_python_parts", &SessionFace::AsksOfPython, "What of its engine asks Python: the names of its methods and seats.")
      .def("newest_view", [](SessionFace& self) { return ViewOf(self.Newest()); },
           "NO LOCK. (epoch, entities, rate, passed, problem, notes) of the last heartbeat; the first two None while the twin does not "
           "show the day. For the one who shows it: `passed` [(epoch, entities), ...] and `notes` are given out once.")
      .def("look_at_view", [](const SessionFace& self) { return ViewOf(self.Look()); }, "NO LOCK. The same, and nothing is taken.")
      .def("set_bell", &SessionFace::SetBell, py::arg("socket"),
           "The number of a connected socket that does not block, or None. It gets a byte after every heartbeat of a day that shows.")
      .def("set_listening", &SessionFace::SetListening, py::arg("somebody"))
      .def("manual_work", &SessionFace::TellManualWork, "A pose waits, or somebody watches the aircraft he flies.");
  // Who flies by hand. The two that a cockpit asks many times a second take no lock of the day.
  day.def("place_manual", &PlaceManual, py::arg("aircraft_id"),
          "NO LOCK. Leaves a pose for the next tick: latitude, longitude, altitude, heading, step, airborne, speed_mps, telemetry, "
          "contact_heights. The newest one wins. False when no day is loaded or it has no place.")
      .def("manual_advice", [](const SessionFace& self, const std::string& aircraft_id) { return self.Mailbox()->AdviceOf(aircraft_id); },
           py::arg("aircraft_id"), "NO LOCK. The last advice that was worked out for this aircraft, or None.")
      .def_property_readonly("_mailbox", [](const SessionFace& self) { return self.Mailbox(); })
      .def("_tell_pilot", [](SessionFace& self, const std::string& aircraft_id) {
        return WithDay(self, [&] { return self.TellPilot(aircraft_id); });
      }, py::arg("aircraft_id"), "The advice of this moment, kept for manual_advice().")
      .def("_forget_manual", [](SessionFace& self) {
        const DayOwner owner(self);
        self.ForgetPilots();
      }, "Nothing posted to a day that is gone may reach the next one.")
      .def("_pump_manual", [](SessionFace& self) {
        WithDay(self, [&] {
          const python::Replacements::Original original(self.methods, SessionFace::kPumpManual);
          self.PumpManual();
        });
      }, "Puts the poses that wait into the fleet, and tells whoever is watched, once a second.")
      .def("_place_pose", [](SessionFace& self, const std::string& aircraft_id, const std::shared_ptr<mission::WaitingPose>& pose) {
        return WithDay(self, [&] {
          const python::Replacements::Original original(self.methods, SessionFace::kPlacePose);
          return self.PlacePose(aircraft_id, pose);
        });
      }, py::arg("aircraft_id"), py::arg("pose").none(false))
      .def("_advice_now", [](SessionFace& self, const std::string& aircraft_id) {
        return WithDay(self, [&] {
          const python::Replacements::Original original(self.methods, SessionFace::kAdviceNow);
          return self.AdviceNow(aircraft_id);
        });
      }, py::arg("aircraft_id"), "What the pilot is told now, with the clock of the day. Writes down what he does without a permission.");
  // What a forecast is given, with the day's lock and without that of Python.
  day.def("prediction_input", &PredictionInputOf, py::arg("entity_id"),
          "(entity, intent) of this moment, read without advancing the day; None for an aircraft it does not have.")
      .def("_learned_prediction_input", &LearnedInputOf, py::arg("entity_id"), py::arg("scenario_id"))
      .def("_prediction_still_holds", &StillHolds, py::arg("captured"), py::arg("scenario_id"))
      .def("_reset_prediction_history", [](SessionFace& self) {
        const DayOwner owner(self);
        self.ForgetSamples();
      });
  python::detail::RememberReplaceable(day, "tick");
  day.def("tick", [](SessionFace& self, std::optional<double> max_advance_s) {
    const DayOwner owner(self);
    const python::Replacements::Original original(self.methods, SessionFace::kTick);
    const py::gil_scoped_release unlocked;
    return self.Tick(max_advance_s);
  }, py::arg("max_advance_s") = py::none(),
  "Move the day to where the clock says it should be. Whether it moved.");
  for (const char* name : {"_pump_manual", "_place_pose", "_advice_now", "_collect_garbage_quietly", "_day_over"})
    python::detail::RememberReplaceable(day, name);
  python::AddReplaceableMethods(day, &SessionFace::methods);
}
