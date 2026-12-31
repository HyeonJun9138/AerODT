// Language belongs to the home dialog. The outside follows it by name (below); the inside of a workspace follows it
// through the phrasebook layer (interior_language.js).
const preference = 'aerodt.home.language.v1';

export function readHomeLanguage(storage) {
  try {
    return (storage ?? globalThis.localStorage)?.getItem(preference) === 'en' ? 'en' : 'ko';
  } catch {
    return 'ko';
  }
}

export function rememberHomeLanguage(language, storage) {
  try {
    (storage ?? globalThis.localStorage)?.setItem(preference, language);
  } catch { /* The selection still applies for this visit. */ }
}
// Chosen in the settings or in the menu behind the gear: every page follows at once (LANGUAGE_EVENT).
export function setLanguage(language, {document = globalThis.document, storage} = {}) {
  rememberHomeLanguage(language, storage);
  document?.dispatchEvent?.(new (document.defaultView?.CustomEvent ?? globalThis.CustomEvent)(LANGUAGE_EVENT, {detail: {language}}));
}

export const homeWords = {
  ko: {
    title: '제품 선택', workspaces: '작업 선택', language: '언어', back: '메인 화면', backLabel: '메인 화면으로 돌아가기', close: '작업으로 돌아가기',
    light: '밝은 화면으로', dark: '어두운 화면으로', retry: '다시 시도',
    ready: '사용 가능', locked: '잠김', needs_link: '연결 필요', not_installed: '모듈 없음', planned: '준비 중',
    catalogError: '솔루션 목록 수신 실패',
    opening: label => `${label} 여는 중…`, operationsLoading: 'AAM 시뮬레이션 준비 중…',
    environmentError: '버티포트와 항로 수신 실패', serverError: '서버 연결 실패', openError: detail => `열기 실패 (${detail})`,
  },
  en: {
    title: 'Choose a product', workspaces: 'Choose a task', language: 'Language', back: 'Home', backLabel: 'Back to home', close: 'Return to workspace',
    light: 'Switch to light theme', dark: 'Switch to dark theme', retry: 'Try again',
    ready: 'Available', locked: 'Locked', needs_link: 'Connection required', not_installed: 'Module missing', planned: 'Coming soon',
    catalogError: 'Solutions unavailable',
    opening: label => `Opening ${label}…`, operationsLoading: 'Preparing the AAM simulator…',
    environmentError: 'Vertiports and routes unavailable', serverError: 'No connection to the server', openError: detail => `Could not open (${detail})`,
  },
};

// The outside of every workspace (sidebar, the bar, floating panels' own chrome) speaks the home's language:
// the same names as the home cards. What a studio shows inside is the studio's own.
export const flightLabel = Object.freeze({ko:'비행 시뮬레이션', en:'Flight simulation'});
export const shellWords = {
  ko: {
    home: '홈', homeLabel: '홈, 작업 목록', nav: '작업 탐색', credits: '출처', creditsClose: '출처 닫기', close: '닫기',
    fold: '사이드바 접기', unfold: '사이드바 펼치기', domain: '솔루션 바꾸기', soon: '준비 중',
    light: '밝은 화면', dark: '어두운 화면', toLight: '밝은 화면으로', toDark: '어두운 화면으로',
    preparing: '화면 준비 중', loading: label => `${label} 준비 중`, openFailed: label => `${label} 열기 실패`, backTitle: label => `${label} 모드 선택으로`,
    backSolutions: label => `${label} 솔루션 선택으로`,
    closePanel: title => `${title} 닫기`, panels: '패널', windows: '작업 창', screen: '화면 설정',
    // The parts of AAM and the other fields, as the cards, the side bar and the way back name them.
    domains: { aam: 'AAM', flight_design: '설계', drone: flightLabel.ko, uam: '운용', flight_lab: '연구실', satellite: 'Satellite' }, tools: {},
  },
  en: {
    home: 'Home', homeLabel: 'Home, tasks', nav: 'Workspaces', credits: 'Credits', creditsClose: 'Close credits', close: 'Close',
    fold: 'Collapse sidebar', unfold: 'Expand sidebar', domain: 'Switch solution', soon: 'Soon',
    light: 'Light theme', dark: 'Dark theme', toLight: 'Switch to light theme', toDark: 'Switch to dark theme',
    preparing: 'Preparing the page', loading: label => `Preparing ${label}`, openFailed: label => `Could not open ${label}`, backTitle: label => `Back to ${label} modes`,
    backSolutions: label => `Back to ${label} solutions`,
    closePanel: title => `Close ${title}`, panels: 'Panels', windows: 'Work windows', screen: 'Display',
    domains: { aam: 'AAM', flight_design: 'Design', drone: flightLabel.en, uam: 'Operations', flight_lab: 'Research Lab', satellite: 'Satellite' },
    // The map bar's buttons stand for the rail's, which are named in Korean: their English names, by that name.
    tools: { '비행 계획': 'Flight plans', '운항 결과': 'Results', '운용 도구': 'Operations', '운용 환경': 'Environment', '시뮬레이션 설정': 'Simulation Setup', '이해관계자': 'Stakeholders', '운항 분석': 'Operations analysis',
      '컨트롤': 'Controls', '비행 컨트롤': 'Flight controls', '닫기': 'Close', '날씨': 'Weather', '날씨와 시간': 'Weather and time',
      '시각화': 'Visualization', '소리 켜기': 'Turn sound on', '소리 끄기': 'Turn sound off',
      '소리 켜짐': 'Sound on', '소리 꺼짐': 'Sound off',
      '라이브러리': 'Library', '설정': 'Settings', '화면 설정': 'Display Settings', '실시간 위성': 'Live Satellites', '임무계획': 'Mission Planning',
      '예측': 'Prediction', '분석': 'Analysis', '소리': 'Sound' },
  },
};
export function shellLanguage(storage) { return readHomeLanguage(storage); }
// Said when the home's language is changed, so the outside follows at once.
export const LANGUAGE_EVENT = 'aerodt-language';

// Only display copy is translated here. The catalogue supplies membership, order and availability.
const englishCards = {
  'uam/flight_design': ['Design', 'Airframe, flight model, controller and verification flights.'],
  'uam/flight_design/shape': ['Airframe design', 'Airframe shape and parts.'],
  'uam/flight_design/model': ['6-DOF model', 'Aerodynamic coefficients and the flight model.'],
  'uam/flight_design/control': ['Controller tuning', 'Tune the controller gains and compare.'],
  'uam/flight_design/check': ['Verification flight', 'Test flights by condition and their results.'],
  'uam/flight_map': ['Flight simulation', 'Planned flights between two vertiports and their records.'],
  'uam/flight_map/plan': ['New flight', 'Aircraft, start, destination and weather of one flight.'],
  'uam/flight_map/records': ['Flight records', 'Flight replay and record comparison.'],
  'uam/flight_map/flight': ['Planned flight', 'A planned flight on the map.'],
  'uam/flight_lab': ['Research Lab', 'Virtual wind tunnel and thrust test.'],
  'uam/flight_lab/tunnel': ['Virtual wind tunnel', 'Aerodynamic tests, fan and thrust, flight and wind.'],
  'uam/flight_lab/thrust': ['Thrust test', 'Thrust, torque and power of a rotor and its motor.'],
  'uam/design_analysis': ['OpsSim', 'Design and analyze routes, vertiports, and flight operations.'],
  'uam/flight_test_twin': ['VehicleTwin', 'Configure and fly a KP-2 model or monitor a linked aircraft.'],
  'uam/flight_test_twin/vdt': ['Flight Simulation', 'Fly a KP-2 by hand, run automatic flight tests and tune its controller.'],
  'uam/operations_twin': ['OperationalTwin', 'Align fleet observations with an operations server or review cabin camera views.'],
  'uam/learning_lab': ['AILabs', 'Train prediction models and role policies using recorded data.'],
  'uam/design_analysis/vertiport': ['VertiSim', 'Design a vertiport and analyze air and ground movements.'],
  'uam/design_analysis/routes': ['TrafficSim', 'Plan routes, configure a fleet, and analyze traffic.'],
  'uam/design_analysis/infrastructure': ['CommSim', 'Place ground stations and analyze radio coverage at flight altitude.'],
  'uam/design_analysis/psu': ['PSUSim', 'Set traffic management rules and compare their effects across scenarios.'],
  'uam/flight_test_twin/link_test': ['Synchronization Setup', 'Link the aircraft and check, part by part, that it moves as it reports.'],
  'uam/flight_test_twin/monitor': ['Live Monitoring', 'Watch the linked aircraft on the map with its instruments.'],
  'uam/flight_test_twin/residual': ['Model Comparison', 'Compare measured states with model predictions and inspect the residuals.'],
  'uam/flight_test_twin/history': ['Reception Records', 'Review reception history and run records from test flights.'],
  'uam/operations_twin/sources': ['Received data', 'Reception, estimation models, sensor calibration and library'],
  'uam/operations_twin/twinning': ['Operational Twinning', 'Connect an operations system and align what it reports into the current state.'],
  'satellite/orbit_sim': ['OrbitSim', 'Design orbits and constellations, then simulate operations to verify them.'],
  'satellite/satellite_twin': ['SatelliteTwin', 'Connect engineering models and operate simulated and real computing together.'],
  'satellite/orbit_sim/orbit': ['Orbit Design', 'Lay out a constellation and analyze contacts, revisit, and eclipse.'],
  'satellite/orbit_sim/scenario': ['Operating Scenarios', 'Play the nominal and off-nominal operating scenarios step by step on the globe.'],
  'satellite/orbit_sim/operations': ['Integrated Operations Simulation', 'Operate the whole constellation in simulation and judge the requirements.'],
  'satellite/orbit_sim/isdc_concept': ['ISDC Satellite Node', 'Structure and DT, operating scenarios, SW behaviour and SW sequences.'],
  'satellite/satellite_twin/sync': ['Synchronization Setup', 'Connect one engineering model and inject states to check its answers.'],
  'satellite/satellite_twin/hybrid': ['Hybrid Operations', 'Operate the constellation in real time, part by engineering models and part simulated.'],
  'uam/design_analysis/operations': ['Virtual Integrated Operations', 'Combine aircraft, route, and vertiport designs to simulate and evaluate UAM operations.'],
  'uam/design_analysis/operations_watch': ['Live operations status', 'Monitor a representative day of AAM operations at the current time.'],
  'drone/flight_sim': [flightLabel.en, 'Free and planned flights of one aircraft.'],
  'drone/ai_labs': ['AI Labs', 'Onboard camera perception trials for drones.'],
  'drone/ai_labs/reality_view': ['Drone Reality View', 'Fly the camera quad and inspect four fisheye views, a stitched overhead view and the estimated 3D scene.'],
  'drone/flight_sim/fly': ['Multi-Rotor Sim', 'Take off vertically in a quadcopter, hexacopter, pusher VTOL, or KP‑2 Mini.'],
  'drone/flight_sim/conventional': ['Conventional Sim', 'Take off toward the Han River at Gwangnaru in a KP‑2 Mini, high-wing trainer, or motor glider.'],
  'uam/operations_twin/landing_assist': ['Landing Assist', 'Rebuild the surroundings and blind spots on the cabin display, and train and verify the perception model.'],
  'uam/learning_lab/dataset': ['Training Data', 'Build training sets from run records.'],
  'uam/learning_lab/training': ['Policy Training', 'Train role policies, starting from rule imitation.'],
  'uam/learning_lab/evaluate': ['Model Evaluation', 'Evaluate trained models on fixed scenarios.'],
  'uam/learning_lab/models': ['AI Models', ''],
  'satellite/satellite_observation': ['Satellite Watch', 'See where satellites are and how they orbit.'],
  'satellite/satellite_observation/live': ['Live Satellites', ''],
  'satellite/satellite_observation/simulation': ['Mission Planning', ''],
  'satellite/satellite_observation/prediction': ['Prediction', ''],
  'satellite/satellite_observation/analysis': ['Analysis', ''],
  // Each home domain's own Library (solutions/library/<home domain>).
  'library/cinema': ['Cinema', 'Capture 3D models and create flight films.'],
  'library/cinema/viewer': ['Cinema', 'Capture stills, record the scene and export a complete flight.'],
  'library/uam': ['Library', '3D models of AAM aircraft, airliners, people, and facilities.'],
  'library/drone': ['Library', '3D models of drones.'],
  'library/satellite': ['Library', '3D models of satellites and space stations.'],
  'library/uam/viewer': ['3D Models', 'Turn a model under studio lighting and save stills and films.'],
  'library/drone/viewer': ['3D Models', 'Turn a model under studio lighting and save stills and films.'],
  'library/satellite/viewer': ['3D Models', 'Turn a model under studio lighting and save stills and films.'],
};

export function homeCardText(language, solution, item) {
  const source = item ?? solution;
  // Keep labels consistent with the picker when the catalogue comes from an older server.
  if(!item&&language==='ko'&&solution.domain==='drone'&&solution.id==='flight_sim')
    return [flightLabel.ko,source.line??''];
  if(!item&&language==='ko'&&solution.domain==='uam'&&solution.id==='operations_twin')
    return [source.label,'운항 서버와 기체 상태 동기화, 착륙 영상 분석'];
  if(!item&&solution.domain==='library'&&['uam','drone','satellite'].includes(solution.id))
    return [language==='en'?'Model Library':'모델 라이브러리',language==='en'?englishCards['library/'+solution.id][1]:source.line??''];
  if (language === 'en') {
    const key = `${solution.domain}/${solution.id}` + (item ? `/${item.id}` : '');
    if (englishCards[key]) return englishCards[key];
  }
  return [source.label, source.line ?? ''];
}
