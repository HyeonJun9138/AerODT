// Lets the tests treat a record and a table of records like the dicts they stand for, and a small engine like the day engine.
#include <exception>
#include <future>
#include <optional>
#include <stdexcept>
#include <system_error>

#include "aerodt/communication/python/attributes.hpp"
#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/geodesy_casters.hpp"
#include "aerodt/communication/python/list_view.hpp"
#include "aerodt/communication/python/record_view.hpp"
#include "aerodt/communication/python/replaceable.hpp"
#include "aerodt/communication/python/seat_slot.hpp"

namespace {

using namespace aerodt::communication::python;
using aerodt::foundation::records::IsOneOf;
using aerodt::foundation::records::Json;
using aerodt::foundation::records::OrderedMap;
using aerodt::foundation::records::ProblemKind;

struct SampleCargo {
  double weight_kg{};
};
struct SamplePlace {
  double latitude_deg{};
  double longitude_deg{};
};
struct SampleRecord : std::enable_shared_from_this<SampleRecord> {
  std::string owner;
  double distance_m{};
  std::optional<std::string> slot;
  std::optional<std::string> stand;
  std::optional<std::tuple<double, double, double>> target;
  bool direct{false};
  std::shared_ptr<SamplePlace> place = std::make_shared<SamplePlace>();
  std::shared_ptr<SampleCargo> cargo;
  Json::Record others;
};
using SampleTable = Table<SampleRecord>;

// The rarer members: groups nobody replaces, a part that is there as None, a list that is changed in place.
struct SampleLimits {
  double speed_mps{30.};
};
struct SampleMessage {
  std::string text;
  double time_s{};
};
struct SampleLeg {
  SampleLimits limits;
  std::shared_ptr<SamplePlace> authority;
  std::shared_ptr<std::vector<std::shared_ptr<SampleMessage>>> messages;
};

struct SampleQueue {
  std::shared_ptr<SampleTable> records = std::make_shared<SampleTable>();
  std::shared_ptr<Table<SampleTable>> by_port = std::make_shared<Table<SampleTable>>();
  std::shared_ptr<SampleRecord> first;
};

// A class with attributes, as an aircraft has them.
struct SampleCraft {
  double speed_mps{};
  std::optional<double> heading;
  std::string phase{"parked"};
  int index{};
  bool failed{false};
  std::shared_ptr<SampleRecord> hold;
  std::shared_ptr<const SamplePlace> home = std::make_shared<const SamplePlace>(SamplePlace{37.5, 127.});
  std::shared_ptr<SampleTable> holds = std::make_shared<SampleTable>();
  const double span_m{10.};
};

// What the sample engine asks somebody else: the program's own answer, or a Python object.
class SampleSeat {
 public:
  virtual ~SampleSeat() = default;
  virtual double Advance(const std::shared_ptr<SampleRecord>& record, double seconds) = 0;
  [[nodiscard]] virtual bool IsPython() const { return false; }
};
class NativeSeat : public SampleSeat {
 public:
  double Advance(const std::shared_ptr<SampleRecord>& record, double seconds) override {
    if (record->owner == "lost") throw std::runtime_error("no pilot for lost");
    return record->distance_m * seconds;
  }
};
// The slot owns the Python object; this only points at it (seat_slot.hpp).
class PythonSeat final : public SampleSeat {
 public:
  explicit PythonSeat(py::handle seat) : seat_(seat) {}
  double Advance(const std::shared_ptr<SampleRecord>& record, double seconds) override {
    const py::gil_scoped_acquire lock;
    return CallPython<double>("advance", seat_.attr("advance"), record, seconds);
  }
  [[nodiscard]] bool IsPython() const override { return true; }

 private:
  py::handle seat_;
};
// Lets Python derive from the native seat.
class NativeSeatFace final : public NativeSeat {
 public:
  double Advance(const std::shared_ptr<SampleRecord>& record, double seconds) override {
    PYBIND11_OVERRIDE_NAME(double, NativeSeat, "advance", Advance, record, seconds);
  }
};

// Lists that belong to an object: values and shared objects.
struct SamplePath {
  std::vector<aerodt::foundation::geodesy::Geodetic> points;
  std::vector<std::shared_ptr<SampleCargo>> cargo;
  double LastAltitude() const { return points.empty() ? 0. : points.back().altitude_m; }
  double TotalWeight() const {
    double total = 0.;
    for (const auto& piece : cargo) total += piece->weight_kg;
    return total;
  }
};

// A part that the engine makes itself, a new one for every day.
class SampleClaims {
 public:
  explicit SampleClaims(int limit) : limit_(limit) {}
  virtual ~SampleClaims() = default;
  [[nodiscard]] virtual int Blockers(const std::string& name) const { return static_cast<int>(name.size()) - limit_; }

 private:
  int limit_;
};
class ReplaceableClaims final : public SampleClaims, public HoldsPython {
 public:
  using SampleClaims::SampleClaims;
  int Blockers(const std::string& name) const override {
    return methods.Call<int>(0, *this, [&] { return SampleClaims::Blockers(name); }, name);
  }
  int VisitPython(visitproc visit, void* arg) const override { return methods.VisitPython(visit, arg); }
  void ReleasePython() override { methods.ReleasePython(); }

  Replacements methods{"blockers"};
};

// A class whose methods call each other, as the day engine's do.
class SampleEngine {
 public:
  virtual ~SampleEngine() = default;
  virtual double Remaining(const std::string& name) const { return static_cast<double>(name.size()); }
  virtual bool Clear(const std::string& name, double limit) const { return Remaining(name) < limit; }
  virtual void Visit(const std::shared_ptr<SampleRecord>& record) { record->distance_m += 1.; }
  virtual void Audit(SampleRecord& record) { record.slot = "audited"; }
  virtual std::shared_ptr<SampleRecord> Fresh(const std::string& name) {
    auto made = std::make_shared<SampleRecord>();
    made->owner = name;
    return made;
  }
  virtual std::shared_ptr<SampleClaims> MakeClaims(int limit) { return std::make_shared<SampleClaims>(limit); }
  void Reset() {
    claims = MakeClaims(2);
    time_s = 0.;
  }
  [[nodiscard]] int Blocked(const std::string& name) const { return claims->Blockers(name); }
  int CountClear(const std::vector<std::string>& names, double limit) const {
    int count = 0;
    for (const auto& name : names) count += Clear(name, limit);
    return count;
  }
  void VisitTwice(const std::shared_ptr<SampleRecord>& record) {
    Visit(record);
    Visit(record);
  }
  void AuditAll() {
    for (const auto& entry : *aircraft) {
      Audit(*entry.second);
      Json::Record event;
      event.Set("kind", Json("audited"));
      event.Set("flight_id", Json(entry.first));
      event.Set("time_s", Json(time_s));
      events->push_back(std::make_shared<const Json>(std::move(event)));
    }
  }
  [[nodiscard]] double Fly(int ticks, double seconds) {
    double total = 0.;
    for (int tick = 0; tick < ticks; ++tick) {
      for (const auto& entry : *aircraft) {
        try {
          total += seat->Advance(entry.second, seconds) + Remaining(entry.first);
        } catch (const std::exception& problem) {
          if (!IsOneOf(problem, {ProblemKind::kRuntime, ProblemKind::kValue, ProblemKind::kSystem})) throw;
          problems.push_back(entry.first + ": " + problem.what());
        }
      }
      time_s += seconds;
    }
    return total;
  }
  [[nodiscard]] double AskOnAnotherThread(const std::string& name) {
    return std::async(std::launch::async, [&] { return Fresh(name)->distance_m; }).get();
  }

  std::shared_ptr<SampleTable> aircraft = std::make_shared<SampleTable>();
  std::shared_ptr<SampleSeat> seat = std::make_shared<NativeSeat>();
  std::shared_ptr<SampleClaims> claims;
  std::vector<std::string> problems;
  std::shared_ptr<std::vector<std::shared_ptr<const Json>>> events =
      std::make_shared<std::vector<std::shared_ptr<const Json>>>();  // written once, read by everybody
  double time_s{};
};

class ReplaceableSampleEngine final : public SampleEngine, public HoldsPython {
 public:
  enum Method { kRemaining, kClear, kVisit, kAudit, kFresh };
  double Remaining(const std::string& name) const override {
    return methods.Call<double>(kRemaining, *this, [&] { return SampleEngine::Remaining(name); }, name);
  }
  bool Clear(const std::string& name, double limit) const override {
    const auto native = [&] { return SampleEngine::Clear(name, limit); };
    if (!methods.Any()) return native();
    const py::gil_scoped_acquire lock;  // an argument with a name is an object of Python, made before the call
    return methods.Call<bool>(kClear, *this, native, name, py::arg("limit") = limit);
  }
  void Visit(const std::shared_ptr<SampleRecord>& record) override {
    methods.Call<void>(kVisit, *this, [&] { SampleEngine::Visit(record); }, record);
  }
  void Audit(SampleRecord& record) override {
    methods.Call<void>(kAudit, *this, [&] { SampleEngine::Audit(record); }, record);
  }
  std::shared_ptr<SampleRecord> Fresh(const std::string& name) override {
    return methods.Call<std::shared_ptr<SampleRecord>>(kFresh, *this, [&] { return SampleEngine::Fresh(name); }, name);
  }

  std::shared_ptr<SampleClaims> MakeClaims(int limit) override {
    const py::gil_scoped_acquire lock;
    return own_claims.Make<ReplaceableClaims>(py::cast(this, py::return_value_policy::reference).attr("claims_class"), limit);
  }

  void SetPilots(py::object given) {
    std::shared_ptr<SampleSeat> face;
    if (given.is_none()) {
      face = std::make_shared<NativeSeat>();
    } else if (py::type::of(given).is(py::type::of<NativeSeat>())) {
      face = given.cast<std::shared_ptr<SampleSeat>>();
    } else {
      face = std::make_shared<PythonSeat>(given);
    }
    seat = face;
    pilots.Set(std::move(given), std::move(face));
  }
  double FlyFree(int ticks, double seconds) {
    if (methods.Any() || seat->IsPython()) return Fly(ticks, seconds);
    const py::gil_scoped_release unlocked;
    return Fly(ticks, seconds);
  }

  int VisitPython(visitproc visit, void* arg) const override {
    if (const int stop = methods.VisitPython(visit, arg)) return stop;
    if (const int stop = own_claims.VisitPython(visit, arg)) return stop;
    return pilots.VisitPython(visit, arg);
  }
  void ReleasePython() override {
    methods.ReleasePython();
    own_claims.ReleasePython();
    seat = std::make_shared<NativeSeat>();
    pilots.ReleasePython();
  }

  Replacements methods{"_remaining", "_clear", "_visit", "_audit", "_fresh"};
  SeatSlot<SampleSeat> pilots;
  SeatSlot<SampleClaims> own_claims;
};

// The errors C++ code throws, by name.
void ThrowNamed(const std::string& name) {
  if (name == "runtime_error") throw std::runtime_error("x");
  if (name == "invalid_argument") throw std::invalid_argument("x");
  if (name == "domain_error") throw std::domain_error("x");
  if (name == "zero divisor") throw aerodt::foundation::numeric::ZeroDivision("x");
  if (name == "length_error") throw std::length_error("x");
  if (name == "range_error") throw std::range_error("x");
  if (name == "logic_error") throw std::logic_error("x");
  if (name == "out_of_range") throw std::out_of_range("x");
  if (name == "overflow_error") throw std::overflow_error("x");
  if (name == "system_error") throw std::system_error(std::make_error_code(std::errc::io_error), "x");
  if (name == "missing field") throw aerodt::foundation::records::MissingField("x");
  if (name == "missing key") static_cast<void>(OrderedMap<std::string, int>().At("x"));
  if (name == "no value") static_cast<void>(std::optional<int>().value());
}
std::string KindNamed(const std::string& name) {
  try {
    ThrowNamed(name);
  } catch (const std::exception& problem) {
    switch (aerodt::foundation::records::KindOf(problem)) {
      case ProblemKind::kRuntime: return "RuntimeError";
      case ProblemKind::kValue: return "ValueError";
      case ProblemKind::kSystem: return "OSError";
      case ProblemKind::kMissingKey: return "KeyError";
      case ProblemKind::kOther: return "other";
    }
  }
  return "";
}

}  // namespace

AERODT_PYTHON_BINDING(record_view_checks) {
  RecordClass<SamplePlace>(module, "SamplePlace")
      .Field("latitude_deg", &SamplePlace::latitude_deg)
      .Field("longitude_deg", &SamplePlace::longitude_deg);
  py::class_<SampleCargo, std::shared_ptr<SampleCargo>>(module, "SampleCargo")
      .def(py::init([](double weight_kg) { return SampleCargo{weight_kg}; }))
      .def_readwrite("weight_kg", &SampleCargo::weight_kg);
  RecordClass<SampleRecord>(module, "SampleRecord")
      .Field("owner", &SampleRecord::owner)
      .Field("distance_m", &SampleRecord::distance_m)
      .Optional("slot", &SampleRecord::slot)
      .Nullable("stand", &SampleRecord::stand)
      .Optional("target", &SampleRecord::target)
      .Flag("direct", &SampleRecord::direct)
      .Shared("place", &SampleRecord::place)
      .Shared("cargo", &SampleRecord::cargo)
      .Others(&SampleRecord::others);
  BindTable<SampleRecord>(module, "SampleTable");
  RecordClass<SampleLimits>(module, "SampleLimits").Field("speed_mps", &SampleLimits::speed_mps);
  RecordClass<SampleMessage>(module, "SampleMessage")
      .Field("text", &SampleMessage::text)
      .Field("time_s", &SampleMessage::time_s);
  BindList<std::shared_ptr<SampleMessage>>(module, "SampleMessageList");
  RecordClass<SampleLeg>(module, "SampleLeg")
      .Part("limits", &SampleLeg::limits)
      .SharedOrNone("authority", &SampleLeg::authority)
      .List("messages", &SampleLeg::messages);
  module.def("allowed_speed", [](const SampleLeg& leg) { return leg.limits.speed_mps; });
  BindTable<SampleTable>(module, "SamplePorts");
  py::class_<SampleQueue>(module, "SampleQueue")
      .def(py::init<>())
      .def_readwrite("by_port", &SampleQueue::by_port)
      .def_readwrite("records", &SampleQueue::records)
      .def_readwrite("first", &SampleQueue::first)
      .def("lengthen", [](SampleQueue& self, double by) {
        for (auto& entry : *self.records) entry.second->distance_m += by;
      });
  py::class_<SampleCraft, std::shared_ptr<SampleCraft>> craft(module, "SampleCraft");
  craft.def(py::init<>()).def("slower", [](SampleCraft& self, double by) { self.speed_mps -= by; });
  DefineAttribute(craft, "speed_mps", &SampleCraft::speed_mps);
  DefineAttribute(craft, "heading", &SampleCraft::heading);
  DefineAttribute(craft, "phase", &SampleCraft::phase);
  DefineAttribute(craft, "index", &SampleCraft::index);
  DefineAttribute(craft, "failed", &SampleCraft::failed);
  DefineAttribute(craft, "hold", &SampleCraft::hold);
  DefineAttribute(craft, "home", &SampleCraft::home, Access::kRead);
  DefineAttribute(craft, "holds", &SampleCraft::holds);
  DefineAttribute(craft, "span_m", &SampleCraft::span_m);
  module.def("forget_dead_faces", &ForgetDeadFaces);
  module.def("faces_kept", &FacesKept);

  module.def("walk_and_erase", [](const std::vector<std::string>& names, const std::vector<std::string>& erased_before) {
    OrderedMap<std::string, int> map;
    for (const auto& name : names) map.Set(name, 1);
    for (const auto& name : erased_before) map.Erase(name);
    std::vector<std::string> walked;
    for (const auto& entry : map) {
      const std::string name = entry.first;
      walked.push_back(name);
      map.Erase(name);
    }
    return walked;
  });
  module.def("throw_error", &ThrowNamed);
  module.def("kind_of_error", &KindNamed);
  module.def("look_up", [](const std::string& name) { return OrderedMap<std::string, int>().At(name); });
  // An answer that failed, asked for as often as anybody likes: calling what this returns throws the one kept error again.
  module.def("keep_error", [](const py::object& function) {
    std::exception_ptr kept;
    try {
      CallPython<void>("function", function);
    } catch (...) {
      kept = std::current_exception();
    }
    return py::cpp_function([kept] {
      if (kept) std::rethrow_exception(kept);
    });
  });

  py::class_<SampleSeat, std::shared_ptr<SampleSeat>>(module, "SampleSeat");
  py::class_<NativeSeat, SampleSeat, NativeSeatFace, std::shared_ptr<NativeSeat>>(module, "NativeSeat")
      .def(py::init<>())
      .def("advance", &NativeSeat::Advance);

  BindList<aerodt::foundation::geodesy::Geodetic>(module, "SamplePlaceList");
  BindList<std::shared_ptr<SampleCargo>>(module, "SampleCargoList");
  BindList<std::shared_ptr<const Json>>(module, "SampleEventList");
  py::class_<SamplePath, std::shared_ptr<SamplePath>>(module, "SamplePath")
      .def(py::init<>())
      .def_property("points", ReadList(&SamplePath::points), WriteList(&SamplePath::points))
      .def_property("cargo", ReadList(&SamplePath::cargo), WriteList(&SamplePath::cargo))
      .def("last_altitude", &SamplePath::LastAltitude)
      .def("total_weight", &SamplePath::TotalWeight);

  py::class_<ReplaceableClaims, std::shared_ptr<ReplaceableClaims>> claims(module, "SampleClaims",
                                                                          CollectsCycles<ReplaceableClaims>());
  claims.def(py::init<int>());
  DefineReplaceable(claims, &ReplaceableClaims::methods, "blockers", &SampleClaims::Blockers);
  AddReplaceableMethods(claims, &ReplaceableClaims::methods);

  py::class_<ReplaceableSampleEngine> engine(module, "SampleEngine", CollectsCycles<ReplaceableSampleEngine>());
  engine.def(py::init<>())
      .def("reset", &ReplaceableSampleEngine::Reset)
      .def("blocked", &ReplaceableSampleEngine::Blocked)
      .def_property_readonly("claims", [](const ReplaceableSampleEngine& self) { return self.own_claims.Given(); })
      .def("count_clear", &ReplaceableSampleEngine::CountClear, py::call_guard<py::gil_scoped_release>())
      .def("visit_twice", &ReplaceableSampleEngine::VisitTwice)
      .def("audit_all", &ReplaceableSampleEngine::AuditAll)
      .def("fly", &ReplaceableSampleEngine::FlyFree, py::arg("ticks") = 1, py::arg("seconds") = 1.)
      .def("ask_on_another_thread", &ReplaceableSampleEngine::AskOnAnotherThread, py::call_guard<py::gil_scoped_release>())
      .def_property("pilots", [](const ReplaceableSampleEngine& self) { return self.pilots.Given(); },
                    &ReplaceableSampleEngine::SetPilots);
  DefineAttribute(engine, "aircraft", &ReplaceableSampleEngine::aircraft);
  DefineCopy(engine, "problems", &ReplaceableSampleEngine::problems, Access::kRead);
  DefineAttribute(engine, "time_s", &ReplaceableSampleEngine::time_s);
  DefineList(engine, "events", &ReplaceableSampleEngine::events);
  const auto methods = &ReplaceableSampleEngine::methods;
  DefineReplaceable(engine, methods, "_remaining", &SampleEngine::Remaining);
  DefineReplaceable(engine, methods, "_clear", &SampleEngine::Clear, py::arg("name"), py::arg("limit"));
  DefineReplaceable(engine, methods, "_visit", &SampleEngine::Visit);
  DefineReplaceable(engine, methods, "_audit", &SampleEngine::Audit);
  DefineReplaceable(engine, methods, "_fresh", &SampleEngine::Fresh);
  AddReplaceableMethods(engine, methods);
}
