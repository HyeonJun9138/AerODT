#include <array>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/models/generated_layout.hpp"
#include "aerodt/models/vertiport_definition.hpp"

namespace models = aerodt::models;
using aerodt::foundation::records::Json;

namespace {

[[nodiscard]] py::tuple Pair(const models::RoomPoint& point) { return py::make_tuple(point.along_m, point.depth_m); }

// A table of the program as Python has it: a tuple, so that nobody changes it.
template <typename Items, typename Write>
[[nodiscard]] py::tuple TupleOf(const Items& items, Write&& write) {
  py::tuple tuple(items.size());
  for (std::size_t i = 0; i < items.size(); ++i) tuple[i] = write(items[i]);
  return tuple;
}

void DefineConstants(py::module_& module) {
  const Json options = models::DefinitionOptions();
  py::dict patterns;
  for (const models::DeckPatternOption& option : models::DeckPatternOptions())
    patterns[py::str(std::string(option.id))] =
        py::dict(py::arg("label") = option.label, py::arg("description") = option.description);
  std::vector<std::string_view> sided;
  for (const models::DeckPatternOption& option : models::DeckPatternOptions())
    if (option.sided) sided.push_back(option.id);
  module.attr("PATTERNS") = patterns;
  module.attr("SIDED_PATTERNS") = TupleOf(sided, [](std::string_view id) { return py::cast(id); });
  module.attr("FATO_ROLES") = TupleOf(models::kPadRoles, [](models::PadRole role) { return py::cast(models::NameOf(role)); });
  module.attr("FATO_SIDES") =
      TupleOf(models::DeckSideOptions(), [](const models::DeckSideOption& option) { return py::cast(option.id); });
  module.attr("VEHICLE_CLASSES") = options.At("vehicle_classes");
  module.attr("LIGHTING") = models::DeckLighting();
  module.attr("MAX_GATES") = models::kMaxGates;
  module.attr("MAX_FATOS") = models::kMaxFatos;
  module.attr("DEFAULT_GROUP") = models::kDefaultGroup;
  module.attr("GROUP_MAX_LENGTH") = models::kGroupMaxLength;
  module.attr("VEHICLE_D_RANGE") = py::make_tuple(models::kVehicleDRangeM.low, models::kVehicleDRangeM.high);
  module.attr("PLATFORM_HEIGHT_RANGE") = py::make_tuple(models::kPlatformHeightRangeM.low, models::kPlatformHeightRangeM.high);
  module.attr("DEFAULT_TERMINAL_HEIGHT_M") = models::kDefaultTerminalHeightM;
  module.attr("TERMINAL_STOREY_M") = models::kTerminalStoreyM;
  module.attr("BARRIER_INSET_M") = models::kBarrierInsetM;
  module.attr("BOARDING_HEIGHT_M") = models::kBoardingHeightM;
  module.attr("LOUNGE_SIZE_M") = Pair(models::kLoungeSizeM);
  module.attr("LOUNGE_HEIGHT_M") = models::kLoungeHeightM;
  module.attr("LOUNGE_DOOR_M") = py::make_tuple(models::kLoungeDoorAtM, models::kLoungeDoorWidthM);
  module.attr("LOUNGE_STAIR_M") = TupleOf(models::kLoungeStairM, &Pair);
  module.attr("LOUNGE_STAIR_DROP_M") = models::kLoungeStairDropM;
  module.attr("LOUNGE_QUEUE_M") = TupleOf(models::LoungeQueueM(), &Pair);
  module.attr("LOUNGE_SEATS_M") = TupleOf(models::LoungeSeatsM(), [](const models::RoomSeat& seat) {
    return py::make_tuple(seat.at.along_m, seat.at.depth_m, seat.faces_front ? "front" : "row");
  });
}

}  // namespace

AERODT_PYTHON_BINDING(vertiport_layout) {
  DefineConstants(module);
  module.def("describe_options", &models::DefinitionOptions);
  module.def(
      "carrier_count", [](int gates, const Json& configured) { return models::CarrierCount(gates, configured); },
      py::arg("gates"), py::arg("configured") = Json());
  module.def(
      "dimensions_for",
      [](double vehicle_d_m, std::optional<double> undercarriage_m) {
        return models::DimensionsFor(vehicle_d_m, undercarriage_m).ToRecord();
      },
      py::arg("vehicle_d_m"), py::arg("undercarriage_m") = py::none());
  module.def(
      "rotate",
      [](const std::array<double, 2>& point, double heading_deg) {
        const models::EastNorth turned = models::Rotated({point[0], point[1]}, heading_deg);
        return std::pair(turned.east_m, turned.north_m);
      },
      py::arg("point"), py::arg("heading_deg"));
  module.def(
      "validate_definition", [](const Json& raw) { return models::VertiportDefinition::Validated(raw).ToRecord(); },
      py::arg("raw"));
  module.def(
      "generate_layout",
      [](const Json& definition) {
        Json layout;
        {
          const py::gil_scoped_release release;
          layout = models::GenerateLayout(models::VertiportDefinition::FromRecord(definition)).ToRecord();
        }
        return layout;
      },
      py::arg("definition"));
  // Stored definitions, validated again and compiled, as the JSON text of the whole list.
  module.def(
      "layouts_text",
      [](const std::vector<Json>& rows) {
        const py::gil_scoped_release release;
        return models::LayoutsText(rows);
      },
      py::arg("rows"));
  // The storey under corners that are given, as the vertiport studio asks for it.
  module.def(
      "storey_under",
      [](const std::vector<std::array<double, 2>>& corners, const std::vector<Json>& boarding_points, double platform_height_m,
         double heading_deg) {
        std::vector<models::EastNorth> edge;
        for (const auto& [east, north] : corners) edge.push_back({east, north});
        std::vector<models::DeckBoardingPoint> points;
        for (const Json& point : boarding_points) points.push_back(models::DeckBoardingPoint::FromRecord(point));
        const auto storey = models::StoreyUnder(edge, points, platform_height_m, heading_deg);
        return storey ? storey->ToRecord() : Json();
      },
      py::arg("corners"), py::arg("boarding_points"), py::arg("platform_height_m"), py::arg("heading_deg"));
  // A layout record read and written again: what C++ code that starts from a record sees of it.
  module.def(
      "reread", [](const Json& layout) { return models::GeneratedLayout::FromRecord(layout).ToRecord(); }, py::arg("layout"));
}
