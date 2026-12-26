#include "aerodt/solutions/aam/mission/manual_surfaces.hpp"

#include <string>
#include <tuple>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/cockpit_casters.hpp"
#include "aerodt/communication/python/direct_values.hpp"

namespace mission = aerodt::solutions::aam::mission;
using aerodt::communication::python::FieldIf;
using aerodt::communication::python::Key;
using aerodt::communication::python::Real;
using aerodt::communication::python::StartPointOf;
using aerodt::communication::python::Text;
using aerodt::communication::python::ToJson;
using aerodt::foundation::records::Json;

namespace {

// What the page sent. JSON has lists; a tuple is refused like any other value of the wrong kind.
[[nodiscard]] Json FromPage(const py::handle& value) {
  if (py::isinstance<py::tuple>(value)) return Json();
  if (py::isinstance<py::list>(value)) {
    Json::List items;
    for (const py::handle item : py::reinterpret_borrow<py::list>(value)) items.push_back(FromPage(item));
    return Json(std::move(items));
  }
  if (py::isinstance<py::dict>(value)) {
    Json::Record members;
    for (const auto& [name, item] : py::reinterpret_borrow<py::dict>(value)) {
      members.Set(std::string(Text(name)), FromPage(item));
    }
    return Json(std::move(members));
  }
  return ToJson(value);
}

// `[([(north, east), ...], down), ...]`, as the aircraft library and the procedures on the ground take them.
[[nodiscard]] py::list ToDecks(const std::vector<mission::ContactDeck>& decks) {
  py::list rows;
  for (const mission::ContactDeck& deck : decks) {
    py::list outline;
    for (const auto& [north, east] : deck.outline_m) outline.append(std::tuple(north, east));
    rows.append(py::make_tuple(std::move(outline), deck.down_m));
  }
  return rows;
}

[[nodiscard]] py::tuple DepartureSurface(const py::object& plan, const py::object& altitude, const py::object& value) {
  static const Key kRequest("request");
  const py::object point = plan["legs"][py::int_(0)]["path"][py::int_(0)];
  const py::object request = FieldIf(plan, kRequest);
  const Json asked = Json::Object({{"legs", Json::Array({Json::Object({{"path", Json::Array({ToJson(point)})}})})},
                                   {"request", request ? ToJson(request) : Json()}});
  const mission::DepartureSurface surface = mission::FindDepartureSurface(asked, Real(altitude), FromPage(value));
  py::list origin;  // of the numbers as they were written
  origin.append(point[py::int_(0)]);
  origin.append(point[py::int_(1)]);
  origin.append(surface.deck ? value[py::int_(*surface.deck)]["height_m"] : altitude);
  return py::make_tuple(std::move(origin), ToDecks(surface.decks));
}

}  // namespace

AERODT_PYTHON_BINDING(manual_surfaces) {
  module.def(
      "contact_decks",
      [](const py::handle& value, const py::handle& origin) {
        return ToDecks(mission::ReadContactDecks(FromPage(value), StartPointOf(origin)));
      },
      py::arg("value"), py::arg("origin"));
  module.def("departure_surface", &DepartureSurface, py::arg("plan"), py::arg("altitude"), py::arg("value"));
}
