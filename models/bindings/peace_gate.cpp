#include "aerodt/models/peace_gate.hpp"

#include "aerodt/communication/python/binding.hpp"

AERODT_PYTHON_BINDING(peace_gate) {
  using aerodt::models::PeaceGate;
  static const PeaceGate gate;
  module.attr("NAME") = gate.Name();
  module.attr("NORTH") = gate.NorthM();
  module.attr("EAST") = gate.EastM();
  module.attr("HEIGHT") = gate.HeightM();
  module.attr("C") = gate.Cosine();
  module.attr("S") = gate.Sine();
  module.attr("HALF_LENGTH") = PeaceGate::kHalfLengthM;
  module.attr("HALF_WIDTH") = PeaceGate::kHalfWidthM;
  module.attr("AISLE") = PeaceGate::kAisleM;
  module.attr("PIER_EDGE") = PeaceGate::kPierEdgeM;
  module.attr("SIDE_OPENING") = PeaceGate::kSideOpeningM;
  module.attr("SIDE_CLEARANCE") = PeaceGate::kSideClearanceM;
  module.attr("BEAM_IN") = PeaceGate::kBeamInnerM;
  module.attr("BEAM_OUT") = PeaceGate::kBeamOuterM;
  module.attr("BEAM_BOTTOM") = PeaceGate::kBeamBottomM;
  module.attr("BEAM_TOP") = PeaceGate::kBeamTopM;
  module.attr("HEARTH_RADIUS") = PeaceGate::kHearthRadiusM;
  module.attr("HEARTH_HEIGHT") = PeaceGate::kHearthHeightM;
  module.def("edge", &PeaceGate::Edge, py::arg("y"));
  module.def("soffit", &PeaceGate::Soffit, py::arg("y"));
  module.def("crown", &PeaceGate::Crown, py::arg("y"));
  module.def("touches", [](double north, double east, double bottom, double top, double radius) {
    return gate.Touches(north, east, bottom, top, radius);
  }, py::arg("north"), py::arg("east"), py::arg("bottom"), py::arg("top"), py::arg("radius"));
}
