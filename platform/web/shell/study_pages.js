// Both the lightweight frame and a running operation open these same
// studios. Import just the page the user chose, including on a deep link.
export const studyModules = {
  vertiport: () => import('../../../solutions/aam/integrated_operations/ui/vertiport_studio/vertiport_studio.js'),
  routes: () => import('../../../solutions/aam/integrated_operations/ui/route_studio/route_studio.js'),
  psu: () => import('../../../solutions/aam/integrated_operations/ui/psu_lab/psu_lab.js'),
  orbit_design: () => import('../../../solutions/satellite/orbit_design/ui/orbit_design_studio.js'),
  sdc_operations: () => import('../../../solutions/satellite/verification/ui/sdc/operations/sdc_operations_studio.js'),
  odt_scenario: () => import('../../../solutions/satellite/verification/ui/odt/scenario/odt_scenario_studio.js'),
};
export const studyPages = {
  vertiport: host => studyModules.vertiport().then(({VertiportStudio}) => new VertiportStudio({document,window,host}).start()),
  routes: host => studyModules.routes().then(({RouteStudio}) => new RouteStudio({document,window,host}).start()),
  psu: host => studyModules.psu().then(({PsuLab}) => new PsuLab({document,window,host}).start()),
  orbit_design: host => studyModules.orbit_design().then(({OrbitDesignStudio}) => new OrbitDesignStudio({document,window,host}).start()),
  sdc_operations: host => studyModules.sdc_operations().then(({SdcOperationsStudio}) => new SdcOperationsStudio({document,window,host}).start()),
  odt_scenario: host => studyModules.odt_scenario().then(({OdtScenarioStudio}) => new OdtScenarioStudio({document,window,host}).start()),
};

// Keep the live page in this document. The caller awaits its host and retains
// the original arguments. Flight commands never go in a URL or storage.
let waiting = null;
export function takeStudio() {
  const result = waiting;
  waiting = null;
  return result;
}
export function connectWorkspace(firstStudio, load, signal) {
  if (signal?.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const release = () => {
      if (waiting === ticket) waiting = null;
      signal?.removeEventListener('abort', cancel);
    };
    const ticket = waiting = {...firstStudio,
      resolve(actions) { release(); resolve(actions); },
      reject(error) { release(); reject(error); },
    };
    const cancel = () => ticket.reject(signal.reason);
    signal?.addEventListener('abort', cancel, {once: true});
    try { Promise.resolve(load()).catch(ticket.reject); } catch (error) { ticket.reject(error); }
  });
}
