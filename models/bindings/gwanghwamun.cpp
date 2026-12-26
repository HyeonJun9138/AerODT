#include "aerodt/models/gwanghwamun.hpp"

#include "aerodt/communication/python/binding.hpp"

AERODT_PYTHON_BINDING(gwanghwamun) {
  using aerodt::models::Gwanghwamun;
  static const Gwanghwamun gate;
  module.attr("NAME") = gate.Name();
  module.attr("NORTH") = gate.NorthM();
  module.attr("EAST") = gate.EastM();
  module.attr("HEIGHT") = gate.HeightM();
  module.attr("HALF_WIDTH") = Gwanghwamun::kHalfWidthM;
  module.attr("HALF_DEPTH") = Gwanghwamun::kHalfDepthM;
  module.attr("OVERHANG_X") = Gwanghwamun::kOverhangAlongM;
  module.attr("OVERHANG_Y") = Gwanghwamun::kOverhangAcrossM;
  py::list arches, storeys;
  for (const auto& arch : Gwanghwamun::kArches) arches.append(py::make_tuple(arch.centre_m, arch.spring_m, arch.radius_m));
  for (const auto& storey : Gwanghwamun::kStoreys) {
    storeys.append(py::make_tuple(storey.half_span_m, storey.half_depth_m, storey.floor_m, storey.eaves_m, storey.rise_m));
  }
  module.attr("ARCHES") = py::tuple(arches);
  module.attr("STOREYS") = py::tuple(storeys);
  module.def("touches", [](double north, double east, double bottom, double top, double radius) {
    return gate.Touches(north, east, bottom, top, radius);
  }, py::arg("north"), py::arg("east"), py::arg("bottom"), py::arg("top"), py::arg("radius"));
}
