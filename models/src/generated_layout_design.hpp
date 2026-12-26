#pragma once

// How the pads and taxiways of a deck are arranged, in the unrotated design frame: x east, y north. generated_layout.cpp puts
// the platform round it.

#include <cstddef>
#include <optional>
#include <string>
#include <vector>

#include "aerodt/models/deck_service.hpp"
#include "aerodt/models/generated_layout.hpp"
#include "aerodt/models/vertiport_definition.hpp"

namespace aerodt::models {

// Nodes and edges of the taxiways.
struct DeckGraph {
  struct Node {
    std::string id;
    DeckNodeKind kind{DeckNodeKind::kJunction};
    DeckPoint at;
    std::optional<PadRole> role;
  };
  struct Edge {
    std::size_t from{};
    std::size_t to{};
    const char* kind{};
    double length_m{};
  };

  std::vector<Node> nodes;  // the stands, the FATOs, then the junctions as they were found
  std::vector<Edge> edges;
};

// Pads, stubs and straight taxiway lines.
class DeckDesign {
 public:
  // A stand or a FATO.
  struct Pad {
    std::string id;
    DeckNodeKind kind{DeckNodeKind::kGate};
    DeckPoint at;
    std::optional<PadRole> role;
    DeckSide side{DeckSide::kFront};
  };
  enum class Axis { kX, kY };

  // A stand. `along` runs its stub to the nearest taxiway line; without one the caller links the stand itself.
  std::size_t Gate(int number, const DeckPoint& at, std::optional<Axis> along = std::nullopt);
  std::size_t Fato(const FatoDefinition& fato, const DeckPoint& at, std::optional<Axis> along = std::nullopt);
  // A taxiway line along `axis` at the other coordinate `at`. Collinear lines are one line, so a loop edge that falls on a bar
  // the arrangement already has becomes that bar rather than a twin of it.
  void Line(Axis axis, double at, double start, double end);
  // A closed taxiway through explicit points, for layouts that are not laid out on axes. Its points become junctions a link can
  // land on.
  void Ring(std::vector<DeckPoint> points) { rings_.push_back(std::move(points)); }
  // A stub from a stand or FATO straight to a point on a ring.
  void Link(std::size_t pad, const DeckPoint& point, const char* kind) { links_.push_back({pad, point, kind}); }
  // A taxiway loop around the stand block for the FATOs asked for on its back, left and right.
  void Surround(const DeckDimensions& dimensions, double front_at, const std::vector<FatoDefinition>& fatos);

  // Stubs meet the nearest line, lines are split at junctions.
  [[nodiscard]] DeckGraph Graph() const;
  // Where each stand's charging cabinet goes: opposite the way the stand is taxied into, so it never stands on the route. Which
  // way that is comes from the graph, so every arrangement -- including the ring -- places it alike.
  [[nodiscard]] std::vector<DeckPoint> ChargerPoints(const DeckGraph& graph, const DeckDimensions& dimensions) const;

  std::vector<Pad> pads;           // as they were placed
  std::vector<std::size_t> gates;  // which of them, in the order they are reported in
  std::vector<std::size_t> fatos;

 private:
  struct Stub {
    std::size_t pad;
    Axis along;
    const char* kind;
  };
  struct Taxiway {
    Axis axis;
    double at;
    double start;
    double end;
  };
  struct RingLink {
    std::size_t pad;
    DeckPoint point;
    const char* kind;
  };

  std::vector<Stub> stubs_;
  std::vector<Taxiway> lines_;
  // Taxiways that are not axis aligned, and the stubs that reach them.
  std::vector<std::vector<DeckPoint>> rings_;
  std::vector<RingLink> links_;
};

// The FATOs are in the order they were defined, whichever side placed them last.
[[nodiscard]] DeckDesign ArrangeDeck(const VertiportDefinition& definition, const DeckDimensions& dimensions);

}  // namespace aerodt::models
