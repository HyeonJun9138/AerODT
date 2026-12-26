#include "aerodt/solutions/satellite/mission_simulation/cluster_functions.hpp"

#include <algorithm>
#include <optional>
#include <stdexcept>
#include <tuple>

namespace aerodt::solutions::satellite::mission_simulation {
namespace {

using engine::contracts::sdc::Command;
using engine::contracts::sdc::DatumState;
using engine::contracts::sdc::LinkKind;
using engine::contracts::sdc::OperatingFunction;
using engine::contracts::sdc::Priority;
using engine::contracts::sdc::SatelliteView;
using engine::contracts::sdc::SceneDescription;
using engine::contracts::sdc::Verdict;
using foundation::records::MissingField;

using Path = std::vector<std::string>;

[[nodiscard]] const std::string& FirstHop(const Path& path) {
  if (path.size() < 2) throw std::out_of_range("list index out of range");
  return path[1];
}

[[nodiscard]] Verdict Judge(const SatelliteView::Datum& datum, const ClusterRules& rules) {
  if (!datum.scene) throw MissingField("scene");
  const SceneDescription& scene = *datum.scene;
  if (!scene.cloud_fraction) throw MissingField("cloud_fraction");
  if (!scene.objects) throw MissingField("objects");
  Verdict verdict{*scene.cloud_fraction < ClusterFunctions::kKeepBelowCloud, scene.cloud_fraction, scene.objects, std::nullopt};
  if (rules.watch.contains(datum.target_id)) {
    verdict.keep = true;
    verdict.alert = rules.urgent ? Priority::kUrgent : Priority::kNormal;
  }
  return verdict;
}

}  // namespace

std::vector<Command> ClusterFunctions::Decide(const SatelliteView& view) {
  static const SatelliteView::Routes kNoRoutes;
  const std::string& me = view.satellite.id;
  const SatelliteView::Routes& routes = view.routes ? *view.routes : kNoRoutes;
  const auto links = view.LinksUp();
  const SatelliteView::Link* ground = nullptr;  // the cleanest link down, by name among equals
  for (const auto& [to, link] : links) {
    if (link->kind != LinkKind::kGround) continue;
    if (!ground || std::tuple(link->loss.Real(), std::string_view(link->to)) <
                       std::tuple(ground->loss.Real(), std::string_view(ground->to)))
      ground = link;
  }
  // Where data for the ground go next: from A to B, from the others straight to D; when that
  // link is down, the first hop of the route the run gives, unless told to wait for it.
  const auto next_hop = [&]() -> std::optional<std::string> {
    const std::string preferred(me == kImaging ? kRelay : kDownlink);
    if (links.Contains(preferred)) return preferred;
    const Path* const round = rules_.reroute ? routes.Find(std::string(kDownlink)) : nullptr;
    if (round) return FirstHop(*round);
    return std::nullopt;
  };

  std::vector<Command> commands;
  // Storage placement: release what was not selected.
  for (const auto& datum : view.data) {
    if (datum.state == DatumState::kRejected && !datum.moving && !datum.copying)
      commands.push_back(Command::Drop(OperatingFunction::kStoragePlacement, datum.id));
  }
  // Observation analysis: one scene at a time, oldest first.
  const auto raw =
      std::find_if(view.data.begin(), view.data.end(), [](const auto& datum) { return datum.state == DatumState::kRaw; });
  if (raw != view.data.end() && !view.resources.compute_busy)
    commands.push_back(Command::Analyse(OperatingFunction::kObservationAnalysis, raw->id, Judge(*raw, rules_)));
  for (const auto& datum : view.data) {
    if (datum.state != DatumState::kKept || datum.moving || datum.copying) continue;
    if (!datum.delivered) {
      // Transmission control.
      if (me == kDownlink) {
        if (ground) commands.push_back(Command::Send(OperatingFunction::kTransmissionControl, datum.id, ground->to));
        continue;
      }
      const auto hop = next_hop();
      if (!hop) continue;  // stored and carried until a way opens
      if (me != kImaging || datum.priority == Priority::kUrgent) {
        commands.push_back(Command::Send(OperatingFunction::kTransmissionControl, datum.id, *hop));
      } else if (datum.replicas.empty()) {
        // The original stays here; once a copy is on its way the relays take it on, and if
        // the one carrying it fails it is no longer listed, so it is sent again.
        commands.push_back(Command::Replicate(OperatingFunction::kTransmissionControl, datum.id, *hop));
      }
      continue;
    }
    if (!rules_.rereplicate) continue;
    // Storage placement: keep what reached the ground on three living satellites.
    std::set<std::string_view> living(datum.replicas.begin(), datum.replicas.end());
    living.insert(me);
    const auto keeper = std::find_if(kKeepers.begin(), kKeepers.end(), [&](std::string_view name) {
      return !living.contains(name) && routes.Contains(std::string(name));
    });
    if (living.size() >= kHolders || keeper == kKeepers.end()) continue;
    const Path& path = routes.At(std::string(*keeper));
    // A holder on my way to it is nearer and makes the copy. Two holders both next to it
    // would both copy; the run keeps the first to arrive.
    const std::string& first = FirstHop(path);
    if (std::none_of(path.begin() + 1, path.end() - 1, [&](const std::string& hop) { return living.contains(hop); }))
      commands.push_back(Command::Replicate(OperatingFunction::kStoragePlacement, datum.id, first));
  }
  return commands;
}

}  // namespace aerodt::solutions::satellite::mission_simulation
