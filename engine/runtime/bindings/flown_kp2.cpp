#include "aerodt/engine/runtime/flown_kp2.hpp"

#include <memory>
#include <stdexcept>
#include <string>
#include <tuple>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/dict_writer.hpp"
#include "aerodt/communication/python/direct_values.hpp"
#include "aerodt/communication/python/python_wind.hpp"

// What Python sees of a KP-2 in flight, whichever plant is behind it. The plants define the class it flies with
// (runtime_vdt_kp2.cpp); a flight written in C++ takes the same object as a VelocityRuntime.

namespace contracts = aerodt::engine::contracts;
namespace runtime = aerodt::engine::runtime;
using aerodt::communication::python::DictWriter;
using aerodt::communication::python::Items;
using aerodt::communication::python::ObjectOf;
using aerodt::communication::python::Real;
using aerodt::communication::python::WindFieldFrom;
using runtime::FlownKp2;
using runtime::Kp2Observation;
using runtime::WindVelocity;
using runtime::WindProgram;

namespace {

class ScheduledWind final : public contracts::WindField {
 public:
  explicit ScheduledWind(WindProgram program) : program_(std::move(program)) {}
  WindVelocity At(double seconds) const override { return program_.At(seconds); }
 private:
  WindProgram program_;
};

[[nodiscard]] py::tuple TupleOf(const WindVelocity& wind) { return py::make_tuple(wind[0], wind[1], wind[2]); }

[[nodiscard]] WindVelocity WindFrom(const py::handle& given, const char* refusal) {
  const Items parts(given);
  if (parts.Size() != 3) throw std::invalid_argument(refusal);
  return {Real(parts[0]), Real(parts[1]), Real(parts[2])};
}

[[nodiscard]] py::dict RecordOf(const Kp2Observation& observation) {
  DictWriter record;
  observation.WriteTo(record);
  return record.Record();
}

}  // namespace

AERODT_PYTHON_BINDING(flown_kp2, "velocity_runtime", "vdt_controller", "vdt_deck") {
  py::class_<WindProgram>(module, "WindProgram")
      .def(py::init([](double north, double east, const std::string& name, double start_s) {
        const auto profile = runtime::GustProfileNamed(name);
        if (!profile) throw std::invalid_argument("wind_profile: unknown wind profile");
        return WindProgram({north, east, 0.}, *profile, start_s);
      }))
      .def("change", &WindProgram::Change)
      .def("encode", &WindProgram::Encode)
      .def_static("field", [](const std::string& wire) -> std::shared_ptr<contracts::WindField> {
        return std::make_shared<ScheduledWind>(WindProgram::Decode(wire));
      })
      .def("record", [](const WindProgram& program, const py::list& rows) {
        for (py::handle row : rows) row["wind_ned_mps"] = TupleOf(program.AtFlight(Real(row["t"])));
      });
  module.attr("CONTROL_DT") = runtime::kKp2ControlStepS;
  module.def("ticks_per_control", &runtime::TicksPerControl, py::arg("dt"),
             "A controller sample must span a whole number of plant ticks in every KP-2 executor.");
  module.def("physics_steps", [](double dt, double remainder_s, double elapsed_s) {
    const auto [count, remainder] = runtime::StepsWithin(dt, remainder_s, elapsed_s);
    return std::tuple(count, remainder);
  }, py::arg("dt"), py::arg("remainder_s"), py::arg("elapsed_s"),
             "Carry partial ticks across publications. Playback rate never changes the integrator.");
  module.def("wind_at", [](const py::object& base_ned, const py::object& profile, double time_s) -> py::object {
    // The given wind itself while nothing changes it.
    const bool named = py::isinstance<py::str>(profile);
    const std::string name = named ? profile.cast<std::string>() : std::string();
    if (name == "steady" || (name != "natural" && time_s <= 4.0)) return base_ned;
    const auto gusts = runtime::GustProfileNamed(name).value_or(runtime::GustProfile::kVeer);
    return TupleOf(runtime::WindAt(WindFrom(base_ned, "바람 벡터를 확인하세요."), gusts, time_s));
  }, py::arg("base_ned"), py::arg("profile"), py::arg("time_s"),
             "Repeatable gusts at the aircraft, specified on the simulation clock.");

  py::class_<runtime::Kp2Wind>(module, "Kp2Wind", "The wind a flight starts in. One that is no wind is refused.")
      .def(py::init([](const py::object& base, const py::object& profile, const py::object& field) {
        runtime::Kp2Wind wind{{}, py::str(profile), WindFieldFrom(field)};  // what is no text names no wind either
        wind.RequireForStart();  // the profile first
        wind.base_mps = WindFrom(base, "북, 동, 하 방향 풍속이 필요합니다.");
        wind.RequireForStart();
        return wind;
      }), py::arg("base_ned"), py::arg("profile"), py::arg("field") = py::none());

  py::class_<FlownKp2, contracts::VelocityRuntime, std::shared_ptr<FlownKp2>>(module, "FlownKp2")
      .def("step", [](FlownKp2& self, double north, double east, double climb, double yaw, double elapsed_s) {
        std::shared_ptr<Kp2Observation> seen;
        {
          const py::gil_scoped_release unlocked;
          seen = self.Fly({north, east, climb, yaw}, elapsed_s);
        }
        return RecordOf(*seen);
      }, py::arg("north"), py::arg("east"), py::arg("climb"), py::arg("yaw"), py::arg("elapsed_s"))
      .def("observe", [](FlownKp2& self) { return RecordOf(*self.Look()); })
      .def("observe_native", [](FlownKp2& self) { return RecordOf(*self.LookNative()); },
           "In the axes of the solver, which an aircraft that left a deck does not share with the site.")
      .def("set_cruise", [](FlownKp2& self, const py::object& enabled) {
        if (!PyBool_Check(enabled.ptr())) throw std::invalid_argument("순항 상태를 확인하세요.");
        self.SetCruise(enabled.is(py::bool_(true)));
      }, py::arg("enabled"))
      .def("change_wind", [](FlownKp2& self, const py::object& base, const py::object& profile, const py::object& field) {
        self.SetWindSetting({WindFrom(base, "바람 벡터를 확인하세요."), py::str(profile), WindFieldFrom(field)});
      }, py::arg("base"), py::arg("profile"), py::arg("field") = py::none())
      .def("update_wind", &FlownKp2::UpdateWind, py::arg("height"))
      .def("depart_deck", &FlownKp2::DepartDeck)
      .def("charge_on_deck", &FlownKp2::ChargeOnDeck, py::arg("soc"))
      .def("_close", &FlownKp2::Close)
      .def("_properties", &FlownKp2::Properties)
      .def_property_readonly("identifier", [](const FlownKp2& self) { return self.Setup().identifier; })
      .def_property_readonly("powertrain", [](const FlownKp2& self) { return runtime::NameOf(self.Setup().powertrain); })
      .def_property_readonly("dt", [](const FlownKp2& self) { return self.Setup().dt_s; })
      .def_property_readonly("datum", [](const FlownKp2& self) { return self.Setup().datum_m; })
      .def_property_readonly("reference_shift", [](const FlownKp2& self) { return self.Setup().reference_shift_chords; })
      .def_property_readonly("tick", &FlownKp2::Tick)
      .def_property_readonly("control_ticks", &FlownKp2::ControlTicks)
      .def_property("base_wind", [](const FlownKp2& self) { return TupleOf(self.WindSetting().base_mps); },
                    [](FlownKp2& self, const py::object& base) { self.SetBaseWind(WindFrom(base, "바람 벡터를 확인하세요.")); })
      .def_property_readonly("wind", [](const FlownKp2& self) { return TupleOf(self.PlantWind()); })
      .def_property_readonly("wind_profile", [](const FlownKp2& self) { return self.WindSetting().profile; })
      .def_property_readonly("wind_field", [](const FlownKp2& self) { return ObjectOf(self.WindSetting().field); })
      .def_property_readonly("local_field", [](const FlownKp2& self) {
        return py::object(py::getattr(ObjectOf(self.WindSetting().field), "at_height", py::none()));
      })
      .def_property("deck_frame", [](const FlownKp2& self) { return self.Deck(); }, &FlownKp2::SetDeck)
      .def_property("raw_keys", [](const FlownKp2& self) { return py::tuple(py::cast(self.raw_keys)); },
                    [](FlownKp2& self, std::vector<std::string> keys) { self.raw_keys = std::move(keys); });
}
