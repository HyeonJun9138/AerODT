#include "replaceable_engine.hpp"  // first: the casters have to be known before anything uses them

#include "aerodt/engine/simulation/manual_altitude.hpp"

#include <cmath>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/pilot_pose.hpp"
#include "aerodt/communication/python/python_record.hpp"
#include "aerodt/foundation/numeric/exact_math.hpp"

namespace python = aerodt::communication::python;

namespace aerodt::engine::simulation {

namespace {

using python::HeightsOf;
using python::NumberOrNothing;

// Of a layout as a dict, whatever is in it: a deck without a place is no deck.
[[nodiscard]] DeckDatum DatumOf(const py::object& layout) {
  DeckDatum deck;
  const Json stored = python::ToJson(layout);
  if (const Json* const frame = stored.Find("frame"); frame && frame->IsRecord()) {
    const auto degrees = [frame](const char* name) {
      const Json* const value = frame->Find(name);
      return value && value->IsNumber() ? std::optional(value->AsReal()) : std::nullopt;
    };
    deck.latitude_deg = degrees("latitude");
    deck.longitude_deg = degrees("longitude");
  }
  if (const Json* const platform = stored.Find("platform")) {
    if (const Json* const corners = platform->Find("corners_m")) {
      for (const Json& corner : corners->AsList())
        deck.radius_m = foundation::numeric::MaxOf(
            deck.radius_m, foundation::numeric::Hypot(corner.At(0).AsReal(), corner.At(1).AsReal()));
    }
  }
  return deck;
}

}  // namespace

AERODT_PYTHON_BINDING(manual_altitude, "scenario_engine", "flight_schedule") {
  module.def("fleet_altitude",
             [](const py::object& layout, const py::object& reference, const py::object& contact_height,
                const py::object& latitude, const py::object& longitude, const py::object& altitude) -> py::object {
               const double height = NumberOrNothing(altitude);
               if (std::isnan(height)) return altitude;
               return py::float_(FleetAltitude(DatumOf(layout), NumberOrNothing(reference), NumberOrNothing(contact_height),
                                               NumberOrNothing(latitude), NumberOrNothing(longitude), height));
             },
             py::arg("layout"), py::arg("reference"), py::arg("contact_height"), py::arg("latitude"), py::arg("longitude"),
             py::arg("altitude"));
  module.def("registered_altitude",
             [](ReplaceableEngine& engine, const py::object& flight, double latitude, double longitude, double altitude,
                const py::object& heights) {
               engine.CheckThread();
               models::FlightRow ends;  // only where it starts and where it goes
               const auto text = [&flight](const char* name) {
                 const py::object value = flight.attr("get")(name);
                 return value.is_none() ? std::string() : value.cast<std::string>();
               };
               ends.origin = text("origin");
               ends.destination = text("destination");
               return RegisteredAltitude(engine, &ends, latitude, longitude, altitude, HeightsOf(heights));
             },
             py::arg("engine"), py::arg("flight"), py::arg("latitude"), py::arg("longitude"), py::arg("altitude"),
             py::arg("heights"));
}

}  // namespace aerodt::engine::simulation
