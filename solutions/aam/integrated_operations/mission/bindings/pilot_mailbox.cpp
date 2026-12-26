// The mailbox of the cockpits as Python sees it: two dicts and a set, live. A value that was read is a copy.
#include "aerodt/solutions/aam/mission/pilot_mailbox.hpp"

#include <cmath>
#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/record_casters.hpp"
#include "waiting_pose.hpp"

namespace mission = aerodt::solutions::aam::mission;
namespace python = aerodt::communication::python;
using mission::PilotMailbox;

namespace {

struct Poses {
  std::shared_ptr<PilotMailbox> mailbox;

  [[nodiscard]] std::vector<std::string> Names() const { return mailbox->Waiting(); }
  [[nodiscard]] py::object Of(const std::string& aircraft_id) const {
    const auto waiting = mailbox->PoseOf(aircraft_id);
    return waiting ? py::object(mission::DictOf(*waiting)) : py::object();
  }
  void Drop(const std::string& aircraft_id) const { static_cast<void>(mailbox->Take(aircraft_id)); }
  void Clear() const { mailbox->ForgetPoses(); }
};
struct Told {
  std::shared_ptr<PilotMailbox> mailbox;

  [[nodiscard]] std::vector<std::string> Names() const { return mailbox->Advised(); }
  [[nodiscard]] py::object Of(const std::string& aircraft_id) const {
    if (auto told = mailbox->AdviceOf(aircraft_id)) return py::cast(std::move(told));
    for (const std::string& name : mailbox->Advised())
      if (name == aircraft_id) return py::none();
    return py::object();
  }
  void Drop(const std::string& aircraft_id) const { mailbox->DropAdvice(aircraft_id); }
  void Clear() const { mailbox->ForgetAdvice(); }
};
struct Watched {
  std::shared_ptr<PilotMailbox> mailbox;
};

template <typename Face>
[[nodiscard]] py::dict ToDict(const Face& face) {
  py::dict all;
  for (const std::string& name : face.Names())
    if (const py::object value = face.Of(name)) all[py::str(name)] = value;
  return all;
}

template <typename Face>
py::class_<Face> BindFace(py::module_& module, const char* name) {
  py::class_<Face> type(module, name);
  type.def("__len__", [](const Face& face) { return face.Names().size(); })
      .def("__iter__", [](const Face& face) { return py::iter(py::cast(face.Names())); })
      .def("keys", &Face::Names)
      .def("items", [](const Face& face) { return ToDict(face).attr("items")(); })
      .def("__contains__", [](const Face& face, const std::string& aircraft_id) { return static_cast<bool>(face.Of(aircraft_id)); })
      .def("__getitem__", [](const Face& face, const std::string& aircraft_id) {
        if (py::object value = face.Of(aircraft_id)) return value;
        throw py::key_error(aircraft_id);
      })
      .def("get", [](const Face& face, const std::string& aircraft_id, const py::object& otherwise) {
        const py::object value = face.Of(aircraft_id);
        return value ? value : otherwise;
      }, py::arg("aircraft_id"), py::arg("default") = py::none())
      .def("pop", [](const Face& face, const std::string& aircraft_id, const py::object& otherwise) {
        const py::object value = face.Of(aircraft_id);
        face.Drop(aircraft_id);
        return value ? value : otherwise;
      }, py::arg("aircraft_id"), py::arg("default") = py::none())
      .def("clear", &Face::Clear)
      .def("__eq__", [](const Face& face, const py::dict& other) { return ToDict(face).equal(other); })
      .def("__repr__", [](const Face& face) { return py::repr(ToDict(face)); });
  return type;
}

[[nodiscard]] py::set ToSet(const Watched& face) {
  py::set all;
  for (const std::string& name : face.mailbox->Watched()) all.add(name);
  return all;
}

}  // namespace

AERODT_PYTHON_BINDING(pilot_mailbox) {
  // What `_place_pose` gets: whoever stands in for it hands it on.
  py::class_<mission::WaitingPose, std::shared_ptr<mission::WaitingPose>>(module, "WaitingPose")
      .def_property_readonly("values", &mission::DictOf, "What the cockpit has sent, by the names of place_manual().")
      .def_readonly("usable", &mission::WaitingPose::usable);

  BindFace<Poses>(module, "Poses").def("__setitem__", [](const Poses& face, const std::string& aircraft_id, const py::dict& pose) {
    face.mailbox->Put(aircraft_id, mission::ReadWaitingPose(pose));
  });
  BindFace<Told>(module, "Advice");
  py::class_<Watched>(module, "Watched")
      .def("__len__", [](const Watched& face) { return face.mailbox->Watched().size(); })
      .def("__iter__", [](const Watched& face) { return py::iter(py::cast(face.mailbox->Watched())); })
      .def("__contains__", [](const Watched& face, const std::string& aircraft_id) { return face.mailbox->Watches(aircraft_id); })
      .def("add", [](const Watched& face, const std::string& aircraft_id) { face.mailbox->Watch(aircraft_id); })
      .def("discard", [](const Watched& face, const std::string& aircraft_id) { face.mailbox->Unwatch(aircraft_id); })
      .def("clear", [](const Watched& face) { face.mailbox->ForgetWatched(); })
      .def("__eq__", [](const Watched& face, const py::set& other) { return ToSet(face).equal(other); })
      .def("__repr__", [](const Watched& face) { return py::repr(ToSet(face)); });

  py::class_<PilotMailbox, std::shared_ptr<PilotMailbox>>(module, "PilotMailbox")
      .def(py::init<>())
      .def_property_readonly("poses", [](std::shared_ptr<PilotMailbox> self) { return Poses{std::move(self)}; })
      .def_property_readonly("watched", [](std::shared_ptr<PilotMailbox> self) { return Watched{std::move(self)}; })
      .def_property_readonly("advice", [](std::shared_ptr<PilotMailbox> self) { return Told{std::move(self)}; })
      .def("leave", &PilotMailbox::Leave, py::arg("aircraft_id"),
           "The cockpit has gone, and with it its advice and a pose that still waits. Whether it was watched.");
}
