// The waiting bays for Python: a reservation reads and writes like a dict, candidates are iterators.
#include "aerodt/engine/simulation/holding_queue.hpp"

#include <memory>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/communication/python/attributes.hpp"
#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/geodesy_casters.hpp"
#include "aerodt/communication/python/python_object.hpp"
#include "aerodt/communication/python/record_view.hpp"
#include "aerodt/communication/python/replaceable.hpp"

namespace simulation = aerodt::engine::simulation;
using aerodt::foundation::geodesy::Geodetic;
using simulation::BayCandidate;
using simulation::BayCandidates;
using simulation::BayReservation;
using simulation::BayState;
using simulation::HoldingFloor;
using simulation::HoldingQueue;
using simulation::Separation;
using simulation::TrafficObservation;

namespace pybind11::detail {
// "holding" in Python.
template <>
struct type_caster<BayState> {
  PYBIND11_TYPE_CASTER(BayState, const_name("str"));

  bool load(handle source, bool) {
    if (!source || !PyUnicode_Check(source.ptr())) return false;
    value = simulation::BayStateOf(source.cast<std::string>());
    return true;
  }
  static handle cast(BayState state, return_value_policy, handle) {
    return str(std::string(simulation::NameOf(state))).release();
  }
};
}  // namespace pybind11::detail

namespace {

using namespace aerodt::communication::python;

// ---- observed aircraft: {'owner': ..., 'position': (lat, lon, alt), 'velocity': (north, east, up)}, no velocity is none --

// A whole fleet is handed over with every question, so the rows are read where they are.
[[nodiscard]] TrafficObservation ObservationOf(const py::handle& row) {
  static const Key kOwner("owner"), kPosition("position"), kVelocity("velocity");
  TrafficObservation observation{std::string(Text(Field(row, kOwner))), Field(row, kPosition).cast<Geodetic>(), {}};
  if (const py::object speed = FieldIf(row, kVelocity)) {
    const auto [north, east, up] = speed.cast<Geodetic>();  // three numbers, read the same way
    observation.velocity = {north, east, up};
  }
  return observation;
}

[[nodiscard]] std::vector<TrafficObservation> ObservationsOf(const py::handle& rows) {
  std::vector<TrafficObservation> observations;
  observations.reserve(py::len_hint(rows));
  for (const py::handle row : py::iter(rows)) observations.push_back(ObservationOf(row));
  return observations;
}

[[nodiscard]] py::list RowsOf(std::span<const TrafficObservation> observations) {
  py::list rows;
  for (const auto& [owner, position, velocity] : observations) {
    rows.append(py::dict(py::arg("owner") = owner, py::arg("position") = position,
                         py::arg("velocity") = py::make_tuple(velocity[0], velocity[1], velocity[2])));
  }
  return rows;
}

// ---- candidates: (name, place) one after the other -------------------------------------------------------------------------

[[nodiscard]] py::tuple TupleOf(const BayCandidate& bay) { return py::make_tuple(bay.slot, bay.point); }

[[nodiscard]] std::unique_ptr<BayCandidates> Listed(std::vector<BayCandidate> bays) {
  return std::make_unique<simulation::ListedBays>(std::move(bays));
}

// Anything Python can walk through, drawn only as far as asked.
class WalkedBays final : public BayCandidates {
 public:
  explicit WalkedBays(const py::handle& bays) : walk_(py::iter(bays)) {}
  [[nodiscard]] std::optional<BayCandidate> Next() override {
    if (!walk_) return std::nullopt;
    const auto item = py::reinterpret_steal<py::object>(PyIter_Next(walk_.ptr()));
    if (!item) {
      if (PyErr_Occurred()) throw py::error_already_set();
      return std::nullopt;
    }
    auto [slot, point] = item.cast<std::pair<std::string, Geodetic>>();
    return BayCandidate{std::move(slot), point};
  }
  [[nodiscard]] py::object& Walk() { return walk_; }
  [[nodiscard]] const py::object& Walk() const { return walk_; }

 private:
  py::object walk_;
};

// The candidates none of `owners` is in the way of.
class UnblockedBays final : public BayCandidates, public HoldsPython {
 public:
  UnblockedBays(std::shared_ptr<const HoldingQueue> queue, const py::handle& bays, const Geodetic& rejoin,
                const Separation& separation, std::vector<std::string> owners)
      : queue_(std::move(queue)), bays_(bays), rejoin_(rejoin), separation_(separation), owners_(std::move(owners)) {}
  [[nodiscard]] std::optional<BayCandidate> Next() override {
    return queue_->NextUnblocked(bays_, rejoin_, separation_, owners_);
  }

  int VisitPython(visitproc visit, void* arg) const override {
    Py_VISIT(bays_.Walk().ptr());
    return 0;
  }
  void ReleasePython() override { const py::object gone = std::move(bays_.Walk()); }

 private:
  std::shared_ptr<const HoldingQueue> queue_;
  WalkedBays bays_;
  Geodetic rejoin_;
  Separation separation_;
  std::vector<std::string> owners_;
};

// What makes Python walk through them.
template <typename Bays, typename... Options>
void DefineWalk(py::class_<Bays, Options...>& type) {
  type.def("__iter__", [](const py::object& self) { return self; }).def("__next__", [](Bays& self) {
    const auto bay = self.Next();
    if (!bay) throw py::stop_iteration();
    return TupleOf(*bay);
  });
}

// ---- questions Python answers ----------------------------------------------------------------------------------------------

[[nodiscard]] HoldingFloor FloorOf(const py::object& floor) {
  return [floor](double latitude, double longitude, double radius_m, std::optional<double> open_ground_margin_m) {
    const py::object height =
        open_ground_margin_m ? floor(latitude, longitude, radius_m, py::arg("open_ground_margin_m") = *open_ground_margin_m)
                             : floor(latitude, longitude, radius_m);
    return height.cast<double>();
  };
}

[[nodiscard]] HoldingQueue::Allowed AllowedBy(const py::object& allowed) {
  return [allowed](const Geodetic& point) { return Truthy(allowed(point)); };
}

// A dict (its keys) or a list of flight ids.
[[nodiscard]] std::vector<std::string> OwnersOf(const py::handle& given) {
  std::vector<std::string> owners;
  owners.reserve(py::len_hint(given));
  for (const py::handle owner : py::iter(given)) owners.push_back(owner.cast<std::string>());
  return owners;
}

// None and the empty dict are no claim and no observation.
[[nodiscard]] std::shared_ptr<BayReservation> ClaimOf(const py::object& given) {
  if (!Truthy(given)) return nullptr;
  return given.cast<std::shared_ptr<BayReservation>>();
}
[[nodiscard]] std::optional<TrafficObservation> SeenOf(const py::object& given) {
  if (given.is_none()) return std::nullopt;
  return ObservationOf(given);
}
[[nodiscard]] const TrafficObservation* PointerTo(const std::optional<TrafficObservation>& seen) {
  return seen ? &*seen : nullptr;
}

[[nodiscard]] std::int64_t RankOf(const py::object& given) {
  return PyBool_Check(given.ptr()) ? 0 : py::int_(given).cast<std::int64_t>();
}

class ReplaceableHoldingQueue final : public HoldingQueue, public HoldsPython {
 public:
  enum Method { kTransferClear };

  [[nodiscard]] bool TransferClear(const std::string& owner, const Geodetic& position, const Geodetic& target,
                                   std::span<const TrafficObservation> observations, const Separation& separation,
                                   double lookahead_s) const override {
    const auto native = [&] {
      return HoldingQueue::TransferClear(owner, position, target, observations, separation, lookahead_s);
    };
    if (!methods.Any()) return native();
    const py::gil_scoped_acquire lock;
    return methods.Call<bool>(kTransferClear, *this, native, owner, position, target, RowsOf(observations),
                              separation.horizontal_m, separation.vertical_m, lookahead_s);
  }

  // As Python asks: the queue's own answer, also while a test has put another in its place.
  [[nodiscard]] bool OwnTransferClear(const std::string& owner, const Geodetic& position, const Geodetic& target,
                                      const py::object& observations, double horizontal, double vertical,
                                      double lookahead) const {
    return HoldingQueue::TransferClear(owner, position, target, ObservationsOf(observations), {horizontal, vertical},
                                       lookahead);
  }

  int VisitPython(visitproc visit, void* arg) const override { return methods.VisitPython(visit, arg); }
  void ReleasePython() override { methods.ReleasePython(); }

  Replacements methods{"transfer_clear"};
};

using Queue = ReplaceableHoldingQueue;

}  // namespace

AERODT_PYTHON_BINDING(holding_queue) {
  module.attr("BROAD_PHASE_MARGIN_M") = simulation::kBroadPhaseMarginM;

  RecordClass<BayReservation>(module, "BayReservation")
      .Field("owner", &BayReservation::owner)
      .Field("port", &BayReservation::port)
      .Field("slot", &BayReservation::slot)
      .Field("target", &BayReservation::target)
      .Field("rejoin", &BayReservation::rejoin)
      .Field("state", &BayReservation::state)
      .Field("assigned_s", &BayReservation::assigned_s)
      .Nullable("move_start", &BayReservation::move_start)
      .Flag("planned_route", &BayReservation::planned_route)
      .Optional("direct", &BayReservation::direct)
      .Flag("manual", &BayReservation::manual)
      .Optional("final_gate", &BayReservation::final_gate)
      .Optional("previous_target", &BayReservation::previous_target)
      .Optional("retargeted_s", &BayReservation::retargeted_s)
      .Flag("bay_passed", &BayReservation::bay_passed)
      .Optional("return_hold", &BayReservation::return_hold)
      .Optional("settled_target", &BayReservation::settled_target)
      .Optional("movement_target", &BayReservation::movement_target)
      .Optional("retry_s", &BayReservation::retry_s)
      .Optional("via", &BayReservation::via);
  // The queue walks through its reservations without asking whether there is one.
  BindTable<BayReservation>(module, "BayTable")
      .def(
          "__setitem__",
          [](const HoldingQueue::Reservations&, const std::string&, const py::none&) {
            throw py::type_error("a reservation is a record, not None");
          },
          py::prepend());

  py::class_<BayCandidates> candidates(module, "BayCandidates");
  DefineWalk(candidates);
  py::class_<UnblockedBays> unblocked(module, "UnblockedBays", CollectsCycles<UnblockedBays>());
  DefineWalk(unblocked);

  module.def("relative", [](const Geodetic& origin, const Geodetic& point) {
    const auto [north, east, up] = simulation::Relative(origin, point);
    return py::make_tuple(north, east, up);
  }, py::arg("origin"), py::arg("point"));
  module.def("nearby", [](const Geodetic& a, const Geodetic& b, double horizontal, double vertical) {
    return simulation::Nearby(a, b, {horizontal, vertical});
  }, py::arg("a"), py::arg("b"), py::arg("horizontal"), py::arg("vertical"));
  module.def(
      "clip_height",
      [](const simulation::LocalOffset& a, const simulation::LocalOffset& b, double low, double high) -> py::object {
        const auto part = simulation::ClipHeight(a, b, low, high);
        if (!part) return py::none();
        const auto place = [](const simulation::LocalOffset& at) { return py::make_tuple(at[0], at[1], at[2]); };
        return py::make_tuple(place(part->first), place(part->second));
      },
      py::arg("a"), py::arg("b"), py::arg("low"), py::arg("high"));
  module.def(
      "blocks_leg",
      [](const Geodetic& point, const Geodetic& start, const Geodetic& end, double horizontal, double vertical) {
        return simulation::BlocksLeg(point, start, end, {horizontal, vertical});
      },
      py::arg("point"), py::arg("start"), py::arg("end"), py::arg("horizontal"), py::arg("vertical"));

  module.def("settled_return", [](const BayReservation& claim, const py::object& observation) {
    return simulation::SettledReturn(claim, ObservationOf(observation));
  }, py::arg("claim"), py::arg("observation"));
  module.def(
      "paused_return_yields",
      [](const py::object& own, const py::object& own_observation, const BayReservation& other, const py::object& observation,
         double horizontal, double vertical) {
        const auto claim = ClaimOf(own);
        const auto seen = SeenOf(own_observation);
        return simulation::PausedReturnYields(claim.get(), PointerTo(seen), other, ObservationOf(observation),
                                              {horizontal, vertical});
      },
      py::arg("own"), py::arg("own_observation"), py::arg("other"), py::arg("observation"), py::arg("horizontal"),
      py::arg("vertical"));
  module.def(
      "vacates_paused_corridor",
      [](const py::object& own, const py::object& own_observation, const BayReservation& other, const py::object& observation,
         const Geodetic& position, const Geodetic& target, double horizontal) {
        const auto claim = ClaimOf(own);
        const auto seen = SeenOf(own_observation);
        return simulation::VacatesPausedCorridor(claim.get(), PointerTo(seen), other, ObservationOf(observation), position,
                                                 target, horizontal);
      },
      py::arg("own"), py::arg("own_observation"), py::arg("other"), py::arg("observation"), py::arg("position"),
      py::arg("target"), py::arg("horizontal"));

  module.def("positions", [](const Geodetic& anchor, const Geodetic& inbound, double horizontal, double vertical) {
    return Listed(simulation::Positions(anchor, inbound, {horizontal, vertical}));
  }, py::arg("anchor"), py::arg("inbound"), py::arg("horizontal") = 120.0, py::arg("vertical") = 45.0);
  module.def("fato_positions", [](const Geodetic& anchor, const py::object& rank, double horizontal) {
    return Listed(simulation::FatoPositions(anchor, RankOf(rank), horizontal));
  }, py::arg("anchor"), py::arg("rank"), py::arg("horizontal") = 120.0);
  const auto required_bay_height = [](const Geodetic& fixed, const Geodetic& bay, const py::object& floor, double side_m) {
    return simulation::RequiredBayHeight(fixed, bay, FloorOf(floor), side_m);
  };
  module.def("required_bay_height", required_bay_height, py::arg("fixed"), py::arg("bay"), py::arg("floor"), py::arg("side_m"));
  // (ring, bearing, place at a whole metre, detour) of each site.
  module.def(
      "surveyed_sites",
      [](const Geodetic& anchor, const Geodetic& entry, const Geodetic& rejoin, double inner, double outer, double side_m,
         const py::object& floor) {
        py::list sites;
        for (const auto& [ring, bearing, point, detour] :
             simulation::SurveyedSites({anchor, entry, rejoin, inner, outer, side_m}, FloorOf(floor))) {
          sites.append(py::make_tuple(
              ring, bearing,
              py::make_tuple(point.latitude_deg, point.longitude_deg, static_cast<std::int64_t>(point.altitude_m)), detour));
        }
        return sites;
      },
      py::arg("anchor"), py::arg("entry"), py::arg("rejoin"), py::arg("inner"), py::arg("outer"), py::arg("side_m"),
      py::arg("floor"));

  // What the traffic manager in C++ takes and shares: the queue that Python made, whatever its class is there.
  py::class_<HoldingQueue, std::shared_ptr<HoldingQueue>>(module, "HoldingQueueBase");
  py::class_<Queue, HoldingQueue, std::shared_ptr<Queue>> queue(module, "HoldingQueue", CollectsCycles<Queue>());
  DefineAttribute(queue, "reservations", &HoldingQueue::reservations);
  queue.def(py::init<>())
      .def_static("required_bay_height", required_bay_height, py::arg("fixed"), py::arg("bay"), py::arg("floor"),
                  py::arg("side_m"))
      .def(
          "surveyed_candidates",
          [](Queue& self, const std::string& port, const std::string& fato, const Geodetic& anchor, const Geodetic& entry,
             const Geodetic& rejoin, std::int64_t rank, double inner, double outer, double side_m, const py::object& floor) {
            return Listed(
                self.SurveyedCandidates(port, fato, {anchor, entry, rejoin, inner, outer, side_m}, rank, FloorOf(floor)));
          },
          py::arg("port"), py::arg("fato"), py::arg("anchor"), py::arg("entry"), py::arg("rejoin"), py::arg("rank"),
          py::arg("inner"), py::arg("outer"), py::arg("side_m"), py::arg("floor"))
      .def(
          "reserve",
          [](Queue& self, const std::string& owner, const std::string& port, const py::object& candidates,
             const Geodetic& rejoin, double now, double horizontal, double vertical, const py::object& allowed) {
            WalkedBays bays(candidates);
            return self.Reserve(owner, port, bays, rejoin, now, {horizontal, vertical}, AllowedBy(allowed));
          },
          py::arg("owner"), py::arg("port"), py::arg("candidates"), py::arg("rejoin"), py::arg("now"), py::arg("horizontal"),
          py::arg("vertical"), py::arg("allowed"))
      .def(
          "conflicts",
          [](const Queue& self, const Geodetic& target, const Geodetic& rejoin, double horizontal, double vertical,
             const py::object& owners) { return self.Conflicts(target, rejoin, {horizontal, vertical}, OwnersOf(owners)); },
          py::arg("target"), py::arg("rejoin"), py::arg("horizontal"), py::arg("vertical"), py::arg("owners"))
      .def(
          "unblocked",
          [](const std::shared_ptr<Queue>& self, const py::object& candidates, const Geodetic& rejoin, double horizontal,
             double vertical, const py::object& owners) {
            return std::make_unique<UnblockedBays>(self, candidates, rejoin, Separation{horizontal, vertical},
                                                   OwnersOf(owners));
          },
          py::arg("candidates"), py::arg("rejoin"), py::arg("horizontal"), py::arg("vertical"), py::arg("owners"))
      .def(
          "reserve_free",
          [](Queue& self, const std::string& owner, const std::string& port, const std::string& name, const Geodetic& target,
             const Geodetic& rejoin, double now) { return self.ReserveFree(owner, port, {name, target}, rejoin, now); },
          py::arg("owner"), py::arg("port"), py::arg("name"), py::arg("target"), py::arg("rejoin"), py::arg("now"))
      .def(
          "retarget",
          [](Queue& self, const std::string& owner, const std::string& port, const py::object& candidates,
             const Geodetic& rejoin, double now, double horizontal, double vertical, const py::object& allowed) {
            WalkedBays bays(candidates);
            return self.Retarget(owner, port, bays, rejoin, now, {horizontal, vertical}, AllowedBy(allowed));
          },
          py::arg("owner"), py::arg("port"), py::arg("candidates"), py::arg("rejoin"), py::arg("now"), py::arg("horizontal"),
          py::arg("vertical"), py::arg("allowed"))
      .def("release", [](Queue& self, const std::string& owner) { return self.Release(owner); }, py::arg("owner"));
  DefineReplaceable(queue, &Queue::methods, "transfer_clear", &Queue::OwnTransferClear, py::arg("owner"), py::arg("position"),
                    py::arg("target"), py::arg("observations"), py::arg("horizontal"), py::arg("vertical"),
                    py::arg("lookahead"));
  AddReplaceableMethods(queue, &Queue::methods);
}
