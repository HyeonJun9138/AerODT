// The planner can be the first page in a tab, or be reopened over an existing
// map. In either case it reads the same aircraft, airfields and scene settings.
import {directoryTasks} from '../domains/workspace_tasks.js';
import {getJSON, sendJSON} from '../startup_resources.js';

export const planOptions = () => getJSON('/api/simulation/plans/options');
export const flightNetwork = () => getJSON('/api/simulation/routes');
export const missionScene = look => ({
  choices: {style: look.SCENE_STYLES, time: look.SCENE_TIMES, weather: look.SCENE_WEATHER,
    season: look.SCENE_SEASONS, quality: look.QUALITY_CHOICES},
  normalize: look.sceneLook, defaults: look.DEFAULT_SCENE_LOOK, conditions: look.skyConditions,
});
export function missionInputs(catalog, language, scene) {
  return {
    options: planOptions, network: flightNetwork, scene,
    preview: request => sendJSON('POST', '/api/simulation/plans/preview', request),
    async choices(signal) {
      const {loadFlightChoices} = await import('../../../solutions/aam/flight_simulation/ui/flight_choices.js');
      return loadFlightChoices(directoryTasks(await catalog(), 'drone', language), language, signal);
    },
    async aircraft(signal, options = planOptions()) {
      const {plannedAircraft} = await import('../../../solutions/aam/integrated_operations/ui/planning/single_flight_aircraft.js');
      return plannedAircraft(await options, language);
    },
  };
}
