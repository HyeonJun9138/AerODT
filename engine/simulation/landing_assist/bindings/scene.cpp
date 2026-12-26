#include <type_traits>

#include "aerodt/communication/python/binding.hpp"
#include "aerodt/communication/python/landing_records.hpp"
#include "aerodt/communication/python/number_arrays.hpp"
#include "aerodt/engine/simulation/landing_assist/scene.hpp"
#include "converted_tuple.hpp"

using namespace aerodt::engine::simulation::landing_assist;
using aerodt::communication::python::NumberArray;
using aerodt::communication::python::ToDict;

namespace {

using Row = std::tuple<double, double, double, double, double>;  // t, x, y, z, yaw_deg

[[nodiscard]] std::vector<Keyframe> PathOf(const std::vector<Row>& rows) {
  std::vector<Keyframe> path;
  for (const auto& [t, x, y, z, yaw_deg] : rows) path.push_back({t, x, y, z, yaw_deg});
  return path;
}

// What `pick` takes from each shape: a number, or a row of numbers.
template <typename Shape, typename Pick>
[[nodiscard]] auto Column(const std::vector<Shape>& shapes, Pick&& pick) {
  using Picked = std::invoke_result_t<Pick, const Shape&>;
  const auto count = static_cast<py::ssize_t>(shapes.size());
  if constexpr (std::is_arithmetic_v<Picked>) {
    py::array_t<Picked> column(count);
    for (py::ssize_t i = 0; i < count; ++i) column.mutable_at(i) = pick(shapes[static_cast<std::size_t>(i)]);
    return column;
  } else {
    constexpr std::size_t kWidth = std::tuple_size_v<Picked>;
    py::array_t<double> rows({count, static_cast<py::ssize_t>(kWidth)});
    for (py::ssize_t i = 0; i < count; ++i) {
      const Picked row = pick(shapes[static_cast<std::size_t>(i)]);
      for (std::size_t k = 0; k < kWidth; ++k) rows.mutable_at(i, k) = row[k];
    }
    return rows;
  }
}

template <std::size_t kWidth>
using Numbers = std::array<double, kWidth>;

}  // namespace

AERODT_PYTHON_BINDING(scene, "site") {
  module.attr("ON_DECK_M") = kOnDeckM;
  module.attr("OBSTACLE_M") = kObstacleM;
  py::dict labels;
  for (const ObjectClass kind : {ObjectClass::kPerson, ObjectClass::kVehicle, ObjectClass::kAircraft, ObjectClass::kDebris,
                                 ObjectClass::kStructure, ObjectClass::kDrone})
    labels[NameOf(kind)] = LabelOf(kind);
  module.attr("LABELS") = labels;

  py::class_<Part>(module, "Part",
                   "A shape in the frame of its object: box (l, w, h), cylinder (radius, h) or sphere (radius,).")
      .def(py::init([](std::string_view kind, std::tuple<double, double, double> offset, const std::vector<double>& size) {
             const auto [x, y, z] = offset;
             return Part{Solid::FromSizes(SolidKindOf(kind), size), {x, y, z}};
           }),
           py::arg("kind"), py::arg("offset"), py::arg("size"))
      .def_property_readonly("kind", [](const Part& self) { return NameOf(self.solid.kind); })
      .def_property_readonly("offset", [](const Part& self) { return std::tuple(self.offset.x, self.offset.y, self.offset.z); })
      .def_property_readonly("size", [](const Part& self) { return py::tuple(py::cast(self.solid.Sizes())); });

  py::class_<SceneObject>(module, "SceneObject")
      .def(py::init([](std::int32_t id, std::string_view klass, std::string label, std::vector<Part> parts,
                       const std::vector<Row>& path, double appear_s, double vanish_s, bool known, std::string source) {
             return SceneObject{
                 id,    ObjectClassOf(klass), std::move(label), std::move(parts), PathOf(path), appear_s, vanish_s,
                 known, std::move(source)};
           }),
           py::arg("id"), py::arg("klass"), py::arg("label"), py::arg("parts"), py::arg("path"), py::arg("appear_s") = -kEver,
           py::arg("vanish_s") = kEver, py::arg("known") = false, py::arg("source") = "")
      .def_readonly("id", &SceneObject::id)
      .def_property_readonly("klass", [](const SceneObject& self) { return NameOf(self.kind); })
      .def_readonly("label", &SceneObject::label)
      .def_property_readonly(
          "parts", [](const SceneObject& self) { return TupleOf(self.parts, [](const Part& part) { return py::cast(part); }); })
      .def_property_readonly("path",
                             [](const SceneObject& self) {
                               return TupleOf(self.path, [](const Keyframe& frame) {
                                 return py::make_tuple(frame.t, frame.x, frame.y, frame.z, frame.yaw_deg);
                               });
                             })
      .def_readonly("appear_s", &SceneObject::appear_s)
      .def_readonly("vanish_s", &SceneObject::vanish_s)
      .def_readonly("known", &SceneObject::known)
      .def_readonly("source", &SceneObject::source)
      .def("present", &SceneObject::PresentAt, py::arg("t"))
      .def(
          "pose",
          [](const SceneObject& self, double t) {
            const auto [x, y, z, yaw_rad, vx, vy] = self.PoseAt(t);
            return std::tuple(x, y, z, yaw_rad, vx, vy);
          },
          py::arg("t"), "x, y, z, yaw (rad), vx, vy at time `t` (linear between keyframes, held at the ends).")
      .def("extent",
           [](const SceneObject& self) {
             const auto [length_m, width_m, top_m] = self.Extent();
             return std::tuple(length_m, width_m, top_m);
           })
      .def_property_readonly("on_deck", &SceneObject::OnDeck);

  py::class_<SceneShapes>(module, "ShapeArrays", "All parts present at one time, in deck coordinates, grouped by kind.")
      .def(py::init<>())
      .def_property_readonly(
          "box_center",
          [](const SceneShapes& self) {
            return Column(self.boxes, [](const BoxShape& box) { return Numbers<3>{box.centre.x, box.centre.y, box.centre.z}; });
          })
      .def_property_readonly(
          "box_half",
          [](const SceneShapes& self) {
            return Column(self.boxes, [](const BoxShape& box) { return Numbers<3>{box.half.x, box.half.y, box.half.z}; });
          })
      .def_property_readonly(
          "box_cos",
          [](const SceneShapes& self) { return Column(self.boxes, [](const BoxShape& box) { return box.yaw_cos; }); })
      .def_property_readonly(
          "box_sin",
          [](const SceneShapes& self) { return Column(self.boxes, [](const BoxShape& box) { return box.yaw_sin; }); })
      .def_property_readonly(
          "box_id",
          [](const SceneShapes& self) { return Column(self.boxes, [](const BoxShape& box) { return box.object_id; }); })
      .def_property_readonly("cyl_xy",
                             [](const SceneShapes& self) {
                               return Column(self.cylinders,
                                             [](const CylinderShape& cylinder) { return Numbers<2>{cylinder.x, cylinder.y}; });
                             })
      .def_property_readonly("cyl_z",
                             [](const SceneShapes& self) {
                               return Column(self.cylinders, [](const CylinderShape& cylinder) {
                                 return Numbers<2>{cylinder.z_min, cylinder.z_max};
                               });
                             })
      .def_property_readonly("cyl_r",
                             [](const SceneShapes& self) {
                               return Column(self.cylinders, [](const CylinderShape& cylinder) { return cylinder.radius_m; });
                             })
      .def_property_readonly("cyl_id",
                             [](const SceneShapes& self) {
                               return Column(self.cylinders, [](const CylinderShape& cylinder) { return cylinder.object_id; });
                             })
      .def_property_readonly("sph_center",
                             [](const SceneShapes& self) {
                               return Column(self.spheres, [](const SphereShape& sphere) {
                                 return Numbers<3>{sphere.centre.x, sphere.centre.y, sphere.centre.z};
                               });
                             })
      .def_property_readonly("sph_r",
                             [](const SceneShapes& self) {
                               return Column(self.spheres, [](const SphereShape& sphere) { return sphere.radius_m; });
                             })
      .def_property_readonly("sph_id", [](const SceneShapes& self) {
        return Column(self.spheres, [](const SphereShape& sphere) { return sphere.object_id; });
      });

  py::class_<DeckScene, std::shared_ptr<DeckScene>>(module, "DeckScene", "The objects of one scenario on one deck.")
      .def(py::init([](std::shared_ptr<DeckSite> site, std::vector<SceneObject> objects) {
             return DeckScene(std::move(site), std::move(objects));
           }),
           py::arg("site"), py::arg("objects"))
      .def_property_readonly("site", [](const DeckScene& self) { return std::const_pointer_cast<DeckSite>(self.Site()); })
      .def_property_readonly("objects",
                             [](const py::object& self) {
                               return TupleOf(self.cast<const DeckScene&>().Objects(), [&self](const SceneObject& item) {
                                 return py::cast(&item, py::return_value_policy::reference_internal, self);
                               });
                             })
      .def_property_readonly("by_id",
                             [](const py::object& self) {
                               py::dict by_id;
                               for (const SceneObject& item : self.cast<const DeckScene&>().Objects())
                                 by_id[py::int_(item.id)] = py::cast(&item, py::return_value_policy::reference_internal, self);
                               return by_id;
                             })
      .def("shapes", &DeckScene::ShapesAt, py::arg("t"))
      .def(
          "truth_grid",
          [](const DeckScene& self, double t, const py::object& grid) {
            const auto centres = py::cast<NumberArray>(grid.attr("centers"));
            if (centres.ndim() != 2 || centres.shape(1) != 2)
              throw std::invalid_argument("the centres of the cells need the shape (n, 2)");
            static_assert(sizeof(DeckSpot) == 2 * sizeof(double));
            const std::span cells(reinterpret_cast<const DeckSpot*>(centres.data()),
                                  static_cast<std::size_t>(centres.shape(0)));
            const TruthGrid truth = self.TruthGridAt(t, cells, grid.attr("cell_m").cast<double>());
            return py::make_tuple(py::array_t<float>(static_cast<py::ssize_t>(truth.height_m.size()), truth.height_m.data()),
                                  py::array_t<std::int32_t>(static_cast<py::ssize_t>(truth.owner.size()), truth.owner.data()));
          },
          py::arg("t"), py::arg("grid"),
          "Top height above the deck (m) and the object id occupying each cell (-1 for none), for objects on the deck.\n\n"
          "`grid` gives `centers` (n, 2) and `cell_m`.")
      .def(
          "truth_objects",
          [](const DeckScene& self, double t) {
            py::list rows;
            for (const TruthObject& item : self.TruthObjectsAt(t)) rows.append(ToDict(item));
            return rows;
          },
          py::arg("t"), "The objects present at `t`, as perception would ideally report them.");

  // ---- makers for the objects scenarios place
  module.def("structure_object", &MakeStructure, py::arg("identifier"), py::arg("structure"));
  module.def(
      "person",
      [](std::int32_t id, const std::vector<Row>& path, double appear_s, double vanish_s, double height) {
        return MakePerson(id, PathOf(path), appear_s, vanish_s, height);
      },
      py::arg("identifier"), py::arg("path"), py::kw_only(), py::arg("appear_s") = -kEver, py::arg("vanish_s") = kEver,
      py::arg("height") = 1.75);
  module.def("ground_vehicle", [](std::int32_t id, const std::vector<Row>& path, double appear_s, double vanish_s) {
    return MakeGroundVehicle(id, PathOf(path), appear_s, vanish_s);
  }, py::arg("identifier"), py::arg("path"), py::kw_only(), py::arg("appear_s") = -kEver, py::arg("vanish_s") = kEver);
  module.def("parked_aircraft", &MakeParkedAircraft, py::arg("identifier"), py::arg("x"), py::arg("y"), py::arg("yaw_deg"));
  module.def(
      "debris",
      [](std::int32_t id, double x, double y, std::tuple<double, double, double> size, double yaw_deg, double appear_s) {
        const auto [length_m, width_m, height_m] = size;
        return MakeDebris(id, x, y, Solid::Box(length_m, width_m, height_m), yaw_deg, appear_s);
      },
      py::arg("identifier"), py::arg("x"), py::arg("y"), py::kw_only(), py::arg("size") = std::tuple(0.55, 0.42, 0.3),
      py::arg("yaw_deg") = 20.0, py::arg("appear_s") = -kEver);
  module.def("drone", [](std::int32_t id, const std::vector<Row>& path, double appear_s, double vanish_s) {
    return MakeDrone(id, PathOf(path), appear_s, vanish_s);
  }, py::arg("identifier"), py::arg("path"), py::kw_only(), py::arg("appear_s") = -kEver, py::arg("vanish_s") = kEver);
}
