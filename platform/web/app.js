import {updateReadout,updateAttribute} from './dom_builder.js';
import {afterPaint} from './after_paint.js';
import {arriveAtManualAircraft} from '../../solutions/aam/integrated_operations/ui/cockpit/manual_assignment_arrival.js';
import {CockpitEntryScreen} from '../../solutions/aam/integrated_operations/ui/cockpit/cockpit_entry_screen.js';
import {ManualFlightSession} from '../../solutions/aam/integrated_operations/ui/cockpit/manual_flight_session.js';
import {createAnalysisReader} from '../../solutions/aam/integrated_operations/ui/analysis/operations_requests.js';
import {AircraftCameraPanel} from './aircraft_camera_panel.js';
import {AirframeCamera} from '/visualization/airframe_camera.js';
import {createPanel} from './panel_instances.js';
import {installWindowLaunchers} from './window_launchers.js';
import {SelectionWindows} from './selection_windows.js';
import {WindowWorkspace} from './window_workspace.js';
import {ReplayPresentation} from './replay_presentation.js';
import {TrajectoryLayer} from '/visualization/trajectory_layer.js';
import {assignedHoldingBay,HoldingBayLayer} from '/visualization/holding_bay_layer.js';
import {loadCockpitProfiles} from '../../solutions/aam/integrated_operations/ui/cockpit/cockpit_profiles.js';
import {DeckWalk} from '../../solutions/aam/integrated_operations/ui/cockpit/deck_walk.js';
import {CockpitCamera,SEAT} from '/visualization/cockpit_camera.js';
import {FrameCadence} from '/visualization/frame_cadence.js';
import {applyPanelState} from '/visualization/kp2_optics.js';
import {screenCorners,screenTransform} from '/visualization/cockpit_projection.js';
import {CockpitStick} from '/visualization/cockpit_stick.js';
import {CockpitThrottle} from '/visualization/cockpit_throttle.js';
import {RiskRadarSelection} from '../../solutions/aam/integrated_operations/ui/prediction/risk_selection.js';
import {SelectedEntityAudio} from '/visualization/selected_entity_audio.js';
import * as soundCues from '/visualization/sound_cues.js';
import {InterfaceSound} from './shell/sound/interface_sound.js';
import {soundCue} from './shell/sound/cue.js';
import {soundSettingsOf} from './shell/sound/sound_settings.js';
import {EntitySoundControls,sceneSoundSample} from '../../solutions/aam/integrated_operations/ui/audio/entity_sound_controls.js';
import {RiskRadar} from '../../solutions/aam/integrated_operations/ui/prediction/risk_radar.js';
import {readOperating} from '../../solutions/aam/integrated_operations/ui/operations/operating_client.js';
import {OperatingEnvironment} from '../../solutions/aam/integrated_operations/ui/operations/operating_environment.js';
import {DestinationLoading} from './destination_loading.js';
import {overTheMap} from './over_the_map.js';
import {OperationsFocus} from '../../solutions/aam/integrated_operations/ui/operations/operations_focus.js';
import {LiveGlobe,defaultFlightTrack,defaultTrajectory} from '/visualization/globe.js';
import {FOLLOW_STYLE_KEY} from '/visualization/chase_follow.js';
import {viewKey} from '/visualization/flight_views.js';
import {LANGUAGE_EVENT} from './shell/home_language.js';
import {interiorLanguageState,interiorText} from './shell/interior_language.js';
import {validateSnapshot} from '/communication/tracking_client.js';
import {WorkerTrackingClient} from '/communication/worker_tracking_client.js';
import {ViewReporter,postView} from '/communication/view_report.js';
import {LoadingPhases,smoothProgress} from './loading.js';
import {LoadingScreen} from './loading_screen.js';
import {HomeScreen,modeItems} from './shell/home_screen.js';
import {cinemaCatalog,oldCollection,partOf,sameField} from './shell/home_domain.js';
import {DESIGN_EVENT,wantedDesign,wantedPick} from './shell/flight_lab_link.js';
import {holdsItself,roomFor,showRoom} from './shell/design_rooms.js';
import {StageRail} from './shell/stage_rail.js';
import {iconNode} from './shell/icons.js';
import {PlannedPages} from './shell/planned_page.js';
import {StudioShell} from './shell/studio_shell.js';
import {AppSidebar} from './shell/app_sidebar.js';
import {changesAtOnce, fadeView, viewCue, viewVeil} from './shell/view_change.js';
import {skyReadout, weatherReadout} from './shell/weather_card.js';
import {ModeLoadingEntry} from './shell/mode_loading_entry.js';
import {MapRest,firstMapView,markWorkspace} from './shell/map_rest.js';
import {DomainCarousel,domainState,loadDomainStyle} from './shell/domain_carousel.js';
import {DOMAIN_CARDS,SOLUTION_CARDS} from './shell/domain_carousel.js';
import {HomeTransitions} from './shell/home_transitions.js';
import {DOMAIN_LOADING_WORDS,domainTasks,holdDomainLoading} from './shell/domain_loading.js';
import {loadSolutions,moduleLabeller} from './shell/solution_client.js';
import {parseRoute,formatRoute,writeRoute,requiresSharedGlobe,recoverPageOnReturn} from './shell/route.js';
import {WorkspaceLoading} from './shell/workspace_loading.js';
import {directoryTasks,isolateScheduledTraffic,workspaceTasks,workspaceLabel,researchTask} from './domains/workspace_tasks.js';
import {carriedResearch,requestResearch,researchOpen} from './shell/research_access.js';
import {currentTheme,toggleTheme} from './design_system/theme.js';
import {prepareDomainEntry} from './domains/domain_entry.js';
import {DOMAINS,scopeSnapshot,scopedLibraryApi} from './domains/domain_catalog.js';
import {SatelliteWorkspace,earthView} from '../../solutions/satellite/operations/ui/workspace.js';
import {SatelliteMapTools} from '../../solutions/satellite/operations/ui/satellite_map_tools.js';
import {preloadSpaceAssets} from '../../solutions/satellite/operations/ui/space_preload.js';
import {startStartupResources,loadStartupEngine,loadStartupStylesheet} from './startup_resources.js';
import {SelectionPanel} from './selection_panel.js';
import {AircraftDashboard} from './aircraft_dashboard.js';
import {FocusMode} from './focus_mode.js';
import {NoticeFeed,formatUtcClock,formatKstClock} from './hud.js';
import {WorkPanel} from './work_panel.js';
import {MainWorkspace,mapCentreX} from './main_workspace.js';
import {ensureShellStyles} from './stylesheet_coherence.js';
import {OperationsAnalysis} from '../../solutions/aam/integrated_operations/ui/analysis/operations_analysis.js';
import {PredictionPanel} from '../../solutions/aam/integrated_operations/ui/prediction/prediction_panel.js';
import {SimulationPanel} from '../../solutions/aam/integrated_operations/ui/planning/simulation_panel.js';
import {LibraryPanel} from './library_panel.js';
import {browserDisplaySettings} from './browser_display_settings.js';
import {LiveTwinningPanel} from '../../solutions/aam/integrated_operations/ui/live_twinning/live_twinning_panel.js';
import {StakeholderPanel} from '../../solutions/aam/integrated_operations/ui/operations/stakeholder_panel.js';
import {AiModelLibrary} from './ai_model_library.js';
import {VertiportPanel} from '../../solutions/aam/integrated_operations/ui/operations/vertiport_panel.js';
import {OperationsSession} from '../../solutions/aam/integrated_operations/ui/operations/operations_session.js';
import {RoleBadge} from '../../solutions/aam/integrated_operations/ui/operations/role_mode.js';
import {PsuPanel} from '../../solutions/aam/integrated_operations/ui/operations/psu_panel.js';
import {DecisionPanel} from '../../solutions/aam/integrated_operations/ui/operations/decision_panel.js';
import {DeckDetail} from '../../solutions/aam/integrated_operations/ui/operations/deck_detail.js';
import {IntruderInjector} from './intruder_injection.js';
import {PerceptionTracks} from './camera_perception.js';
import {ModelLibrary} from './model_library.js';
import {rotateLayout} from '/visualization/vertiport_paint.js';
import {facadePlan} from '/visualization/vertiport_shell.js';
import {cladHeight,podiumHeight} from '/visualization/vertiport_base.js';
import {paintThumbnail} from '/visualization/vertiport_thumbnail.js';
import {PlaceMenu} from './place_menu.js';
import {RoutePanel} from '../../solutions/aam/integrated_operations/ui/planning/route_panel.js';
import {EditorLocationHint} from '../../solutions/aam/integrated_operations/ui/planning/editor_location_hint.js';
import {loadCityBoundaries} from '../../solutions/aam/integrated_operations/ui/planning/city_boundaries.js';
import {PlanPanel} from '../../solutions/aam/integrated_operations/ui/planning/plan_panel.js';
import {SingleFlightBar} from '../../solutions/aam/integrated_operations/ui/planning/single_flight_bar.js';
import {flightTiles} from '../../solutions/aam/integrated_operations/ui/planning/flight_tiles.js';
import {DemandPanel} from '../../solutions/aam/integrated_operations/ui/planning/demand_panel.js';
import {ScenarioControl} from '../../solutions/aam/integrated_operations/ui/operations/scenario_control.js';
import {ScenarioStrip} from '../../solutions/aam/integrated_operations/ui/operations/scenario_strip.js';
import {ScenarioVertiportMonitor} from '../../solutions/aam/integrated_operations/ui/operations/scenario_stakeholders.js';
import {ManualAssignmentPanel} from '../../solutions/aam/integrated_operations/ui/cockpit/manual_assignment_panel.js';
import {DemandSummary} from '../../solutions/aam/integrated_operations/ui/planning/demand_summary.js';
import {SchedulingProgress,runScheduleJob} from '../../solutions/aam/integrated_operations/ui/planning/scheduling_progress.js';
import {closeScheduleReview} from '../../solutions/aam/integrated_operations/ui/planning/schedule_review.js';
import {PilotPanel} from '../../solutions/aam/integrated_operations/ui/operations/pilot_panel.js';
import {labelSizeSetting} from './label_size.js';
import {displayQualitySetting} from './display_settings.js';
import {lookWords,sceneLookSetting,weatherDialog} from './scene_look_settings.js';
import {viewSettingsOf} from './view_settings.js';
import {buildingRows,offerViewSettings,openViewSettings} from './view_settings_window.js';
import {SCENE_STYLES,QUALITY_CHOICES,qualityGrade,SCENE_TIMES,SCENE_WEATHER,SCENE_SEASONS,DEFAULT_SCENE_LOOK,sceneLook,departureSample,lookStation,skyConditions} from '/visualization/scene_look.js';
import {settleGrade} from '/visualization/detail_grades.js';
import {flightWeatherSetting} from '../../solutions/aam/integrated_operations/ui/integrated_operations/flight_weather.js';
import {performanceSettings} from './performance_settings.js';
import {performanceProfile} from '/visualization/performance_profile.js';
import {handheld,HANDHELD} from '/visualization/memory_class.js';
import {providerSetting} from './provider_settings.js';
import {ChangeWatch} from './change_watch.js';
import {RouteCard} from '../../solutions/aam/integrated_operations/ui/planning/route_card.js';
import {UamDisplayMenu} from '../../solutions/aam/integrated_operations/ui/planning/uam_display_menu.js';
import {OperationsMapTools,OPERATIONS_TOOLS} from '../../solutions/aam/integrated_operations/ui/integrated_operations/workspace_tools.js';
import {UamPredictionControls} from '../../solutions/aam/integrated_operations/ui/prediction/uam_prediction_controls.js';
await ensureShellStyles(document);
import {startWorkspace, workspaceUrl} from './shell/simulation_workspace.js';

await startWorkspace(window);
const $ = id => document.getElementById(id);
recoverPageOnReturn(window);
// The top bar mirrors the rail, so give both the shared glyphs before the first render.
for(const slot of document.querySelectorAll('svg[data-shell-icon]')){
  slot.replaceWith(iconNode(document,slot.dataset.shellIcon,{className:'icon',size:18}));
}
// The interface's own sounds, the same in every domain (shell/sound). Nothing is opened until
// something is pressed; the aircraft and the field are each domain's own to start.
// One set of sound settings for the page (shell/sound/sound_settings.js): the interface, the map, the drone field
// and the studios all read it, and the sidebar's 소리 row changes it in every domain.
const soundSettings=soundSettingsOf(document);
const interfaceSound=new InterfaceSound({document,window,cues:soundCues,settings:soundSettings}).start();
window.addEventListener('pagehide',()=>interfaceSound.destroy(),{once:true});
const notices=new NoticeFeed();
function notify(channel,status,message) {
  if(!notices.update(channel,status,message))return;
  // A notice that changed is heard once. Flows with a sound of their own (a schedule, an applied
  // plan, manual flight) and the background data sources are not announced a second time here.
  if(!/^(plan|demand|scenario|manual-flight|source)\b/.test(String(channel))){
    if(status==='error')soundCue('ntf.error');
    else if(status==='warning'||status==='warn'||status==='stale')soundCue('ntf.caution');
  }
  $('notices').replaceChildren(...notices.entries.map(entry=>{
    const li=document.createElement('li'),time=document.createElement('time'),text=document.createElement('span');
    li.dataset.status=entry.status;time.dateTime=new Date(entry.time).toISOString();time.textContent=time.dateTime.slice(11,19);
    text.textContent=entry.message;text.title=entry.message;li.append(time,text);return li;
  }));
}
// While a scheduled day is on the map the twin is not at "now", and a clock
// that says otherwise is the one thing on screen that would be lying. It is
// assigned once the console exists and answers null whenever the twin is back
// on the live clock.
let twinClockMillis=()=>null;
// What the tag beside the clock says for each mode. 'live' has no tag: the
// plain operator view is the one that needs no announcing.
const CLOCK_MODES={scenario:'시뮬레이션',psu:'PSU',vertiport:'버티포트'};
let operationsWatch=null;
// Round to the same second as the daily timetable. Keep the unrounded
// instant in the time element for machine readers.
function paintClock() {
  // A saved flight can be scrubbed without changing the scheduled day or the
  // live sky. Its elapsed time follows the same sample as the playback bar.
  const flight=document.getElementById('flight-console');
  const elapsed=Number(flight?.dataset?.elapsed);
  const single=Number.isFinite(elapsed);
  const replayed=single?null:operationsWatch?operationsWatch.millis():twinClockMillis();
  const time=replayed ?? Date.now();
  const element=$('state-time');
  const source=single?'flight':replayed!=null?'scenario':'live';
  const second=single?elapsed:replayed!=null&&!operationsWatch?Math.round(time/1000):Math.floor(time/1000);
  // The HUD shows seconds. The replay can still seek or change modes inside one second.
  if(second!==paintClock.second||element.dataset.source!==source){
    paintClock.second=second;
    if(single){
      updateReadout(element,flight.dataset.elapsedLabel);
      element.dateTime=`PT${elapsed}S`;
    }else{
      updateReadout(element,replayed!=null?formatKstClock(second*1000):formatUtcClock(time));
      element.dateTime=new Date(time).toISOString();
    }
    if(element.dataset.source!==source)element.setAttribute?.('aria-label',single?'비행 경과 시간':replayed!=null?'운항 시각 (KST)':'현재 UTC 시간');
    if(element.dataset.source!==source)element.dataset.source=source;
  }
  // The mode is said in a word as well as in colour: a ring around the clock is
  // only a decoration until something on screen names what it means.
  //
  // Holding a stakeholder seat wins the ring over a replayed day. Both change
  // what the screen is, but a seat changes what it answers as.
  const clock=$('clock'),tag=$('clock-mode');
  const role=$('role-badge')?.dataset.role || '';
  // One flight says its state and time in its console, so it wears no ring here; with every panel put away (시야 집중)
  // the clock says them, quietly. Its console exists only while it is showing, which is the same thing being asked.
  const mode=CLOCK_MODES[role] ? role : flight ? 'flight' : replayed!=null ? 'scenario' : 'live';
  if(clock.dataset.mode!==mode)clock.dataset.mode=mode;
  // While its day has no connection the tag says that, in the dress of everything that waits (destination_loading.css).
  const waiting=operationsWatch?.waiting??'';
  if((clock.dataset.waiting??'')!==waiting){if(waiting)clock.dataset.waiting=waiting;else delete clock.dataset.waiting;}
  const label=operationsWatch?operationsWatch.clockLabel():mode==='flight'?'비행 재생':mode==='scenario' && replayed!=null?'다수 비행':CLOCK_MODES[mode]??'';
  if(tag.textContent!==label)tag.textContent=label;
  if(tag.hidden!==(mode==='live'&&!waiting))tag.hidden=mode==='live'&&!waiting;
}
paintClock();$('copyright-year').textContent=String(new Date().getUTCFullYear());
// True while the home screen or a studio covers the whole map and the map rests behind it
// (shell/map_rest.js): the map's own clock, polling and readouts wait with it.
let mapRested=false;
const clockInterval=setInterval(()=>{if(!mapRested)paintClock();},100);
window.addEventListener('pagehide',()=>clearInterval(clockInterval),{once:true});
let transportStatus='connecting';
function connectionStatus(status,message) {
  $('transport-status').dataset.status=status;$('transport-status').textContent=message;
  if(status!==transportStatus)notify('transport',status,message);
  transportStatus=status;
  if(!operationsMap.active)livePanel.setTransport(status);
  workWindows?.setTransport(status);
}
const startRoute=parseRoute(location.hash);
const deferGlobe=!requiresSharedGlobe(startRoute);
const phases = new LoadingPhases(deferGlobe?['library','imagery','assets','snapshot']:
  ['library','imagery','terrain','globe','assets','snapshot','display'],{library:15,imagery:15,terrain:15,globe:15,assets:10,snapshot:20,display:10});
const startupController=new AbortController();
const loadingScreen=new LoadingScreen({root:$('loading'),progress:$('loading-progress'),status:$('loading-step'),retry:$('retry')});
// How home moves; on a page opened for a change of domain it carries the arrival from the first paint.
const homeTransitions=new HomeTransitions({document});
// The two sheets home is drawn with are asked for now: the loading screen leaves only once they are here.
loadDomainStyle(document);homeTransitions.prepare();
// Aircraft are requested for the area on screen, not the whole globe.
const viewReporter=new ViewReporter({send:postView()});
let shownProgress=0,lastProgress=performance.now(),bootFinished=false,progressFrame;
function paintProgress(now) {
  if(bootFinished)return;
  shownProgress=smoothProgress(shownProgress,phases.percent,now-lastProgress);lastProgress=now;
  loadingScreen.paint(shownProgress,phases.percent);
  if(!bootFinished)progressFrame=requestAnimationFrame(paintProgress);
}
progressFrame=requestAnimationFrame(paintProgress);
window.addEventListener('pagehide',()=>{startupController.abort();bootFinished=true;cancelAnimationFrame(progressFrame);loadingScreen.destroy();},{once:true});
function report(key, message) {phases.complete(key);loadingScreen.setStatus(message);}
function warning(message) {notify('warning',message,message);}
function loadCesium() {
  return startupResources.engine;
}
async function getJSON(url,{signal,method='GET',headers,body,timeoutMs=12000}={}) {
  const controller=new AbortController(),abort=()=>controller.abort(signal?.reason);
  const timer=setTimeout(()=>controller.abort(),timeoutMs);
  signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
  try {
    const response=await fetch(url,{signal:controller.signal,cache:'no-store',method,headers,body});
    if(!response.ok)throw Object.assign(new Error(`HTTP ${response.status}`),{status:response.status});
    return await response.json();
  } finally {clearTimeout(timer);signal?.removeEventListener('abort',abort);}
}
// Engine, catalogue and first state overlap with each other and shell setup.
// The home screen's catalogue is asked for alongside everything else at startup.
const requestSolutions=()=>loadSolutions(url=>getJSON(url,{signal:startupController.signal}),{signal:startupController.signal});
const solutionCatalog=requestSolutions();
solutionCatalog.catch(()=>{});
const startupResources=startStartupResources({signal:startupController.signal,loadJSON:getJSON,
  loadEngine:options=>Promise.all([loadStartupEngine({document,...options}),loadStartupStylesheet({document,...options})])});
// The seat of the map is fetched beside the engine: its fifteen modules do not hold up the cards of home.
const cockpitSeat=import('../../solutions/aam/integrated_operations/ui/cockpit/cockpit_view.js');
cockpitSeat.catch(()=>{});
$('retry').onclick=()=>location.reload();
// The application shell does not wait for the map: the work-area rail, the
// target chips and the settings panel are usable even in limited mode.
const workPanel=new WorkPanel({root:$('drawer'),title:$('drawer-title'),body:$('drawer-body'),
  owner:document.body,buttons:{live:$('mode-live'),simulation:$('mode-simulation'),library:$('mode-library'),stakeholders:$('mode-stakeholders'),analysis:$('mode-analysis')}});
const windowWorkspace=new WindowWorkspace({document,window,notify:message=>notify('window-layout','warning',message)}).start();
window.addEventListener('pagehide',()=>windowWorkspace.destroy(),{once:true});
const mainWorkspace=new MainWorkspace({document,window}).start();
window.addEventListener('pagehide',()=>mainWorkspace.destroy(),{once:true});
// The map is created later; the shell only forwards to it once it exists.
let liveGlobe=null,workWindows=null;
let activeDomain=null;
// 재연결 in the live window: the server asks a source it had stopped asking once more (communication/web/library_routes.py).
const satelliteWorkspace=new SatelliteWorkspace({document,workspace:windowWorkspace,
  retry:id=>sendJSON('POST',`/api/library/sources/${encodeURIComponent(id)}/retry`,{}).catch(error=>{notify('satellite:retry','error','재연결 요청 실패');throw error;})});
window.addEventListener('pagehide',()=>satelliteWorkspace.destroy(),{once:true});
let operationsAnalysis=null;
let riskRadar=null,riskSelection=null;
// Obstacles the operator asks for. Held by the shell because the snapshot they
// are added to is the shell's, and read by the camera panel that launches them.
const intruders=new IntruderInjector();
// What the camera's detector has placed in the world: joins the snapshot the
// same way, so the map and the risk panel list it as perception.
const perception=new PerceptionTracks();
function openRiskSettings(){
  if(operationsMap.active)return;
  const panel=workWindows.open('live').controller.panel;
  void panel.ready.then(()=>panel.openSettings('ai_models','risk_prediction'));
}
// What the traffic radar can be opened for. The same list the detail window
// shows its own button for, so the strip, the drawer and the window agree.
const RADAR_KINDS=['uam','aircraft','helicopter','drone'];
function openRiskRadar(id){
  const entities=riskRadar?.snapshot?.entities??[];
  const key=id||riskRadar?.entityId||liveGlobe?.selected;
  const entity=entities.find(e=>e.entity_id===key)||entities.find(e=>e.entity_id===`physical:${key}`)||entities.find(e=>e.entity_id===`scenario:${key}`);
  if(!entity){
    // Two different misses: nothing chosen, or something chosen that the live
    // traffic wire does not carry — a replayed flight is drawn from a record.
    notify('risk:selection','waiting',key
      ?'실시간 교통 수신에 없는 비행, 주변 레이더 불가'
      :'비행체 미선택, 주변 레이더 불가');
    return;
  }
  riskSelection.open(entity);
}
async function sendJSON(method,url,body,headers={},timeoutMs=12000) {
  const response=await fetch(url,{method,headers:{'content-type':'application/json',...headers},body:JSON.stringify(body),signal:AbortSignal.timeout(timeoutMs)});
  const data=await response.json().catch(()=>null);
  if(!response.ok)throw Object.assign(new Error(data?.message || `HTTP ${response.status}`),{data,status:response.status});
  return data;
}
const getOperatingJSON=url=>readOperating(getJSON,url);
let operatingEnvironment=null;
const simulationApi={
  editState:()=>getJSON('/api/simulation/vertiports/edit-state'),
  heightPreview:(id,values)=>liveGlobe?.previewVertiportHeights(id,values),
  heightConflicts:reports=>liveGlobe?.showVertiportHeightConflicts(reports),
  checkHeights:async(id,heights)=>{
    const request=await liveGlobe?.routeConflictRequest(null,{vertiportId:id,heights});
    const links=request?.links??[];if(!links.length)return {links:{}};
    const reports={};
    for(let i=0;i<links.length;i+=8){const answer=await routeApi.conflicts({links:links.slice(i,i+8),cleared:request.cleared??[]});Object.assign(reports,answer.links??{});}
    return {links:reports};
  },
  list:()=>getJSON('/api/simulation/vertiports'),
  // The wire wraps one record; the panels want the record.
  get:async id=>(await getJSON(`/api/simulation/vertiports/${encodeURIComponent(id)}`))?.vertiport ?? null,
  options:()=>getJSON('/api/simulation/vertiports/options'),
  preview:definition=>sendJSON('POST','/api/simulation/vertiports/preview',definition),
  create:definition=>sendJSON('POST','/api/simulation/vertiports',definition),
  update:(id,definition)=>sendJSON('PUT',`/api/simulation/vertiports/${encodeURIComponent(id)}`,definition),
  remove:async id=>{const response=await fetch(`/api/simulation/vertiports/${encodeURIComponent(id)}`,{method:'DELETE',signal:AbortSignal.timeout(12000)});
    if(!response.ok && response.status!==404)throw new Error(`HTTP ${response.status}`);},
};
const routeApi={
  network:()=>getJSON('/api/simulation/routes'),
  options:()=>getJSON('/api/simulation/routes/options'),
  place:(latitude,longitude,options)=>getJSON(`/api/simulation/routes/place?latitude=${encodeURIComponent(latitude.toFixed(6))}&longitude=${encodeURIComponent(longitude.toFixed(6))}`,options),
  createNode:definition=>sendJSON('POST','/api/simulation/routes/nodes',definition),
  updateNode:(id,definition)=>sendJSON('PUT',`/api/simulation/routes/nodes/${encodeURIComponent(id)}`,definition),
  removeNode:async id=>{const response=await fetch(`/api/simulation/routes/nodes/${encodeURIComponent(id)}`,{method:'DELETE',signal:AbortSignal.timeout(12000)});
    if(!response.ok && response.status!==404)throw new Error(`HTTP ${response.status}`);},
  createLink:definition=>sendJSON('POST','/api/simulation/routes/links',definition),
  updateLink:(id,definition)=>sendJSON('PUT',`/api/simulation/routes/links/${encodeURIComponent(id)}`,definition),
  removeLink:async id=>{const response=await fetch(`/api/simulation/routes/links/${encodeURIComponent(id)}`,{method:'DELETE',signal:AbortSignal.timeout(12000)});
    if(!response.ok && response.status!==404)throw new Error(`HTTP ${response.status}`);},
  // A batch of links against the buildings under them: the server may have to
  // fetch the cells first, so this one waits longer than a form save.
  conflicts:async body=>{
    const response=await fetch('/api/simulation/routes/conflicts',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(90000)});
    const data=await response.json().catch(()=>null);
    if(!response.ok)throw Object.assign(new Error(data?.message || `HTTP ${response.status}`),{data,status:response.status});
    return data;
  },
};
// Chips open display menus; opening one never changes layer visibility.
let uamStorage;try{uamStorage=window.localStorage;}catch{}
const displayMenus=[];
const openDisplayMenu=current=>{
  for(const menu of displayMenus)if(menu!==current)menu.open(false);
  if(current===uamMenu&&operationsMap.active)showOnlyOperationTool('map');
};
const uamMenu=new UamDisplayMenu({button:$('layer-uam'),mount:$('layers'),storage:uamStorage,
  onChange:state=>{if(activeDomain==='uam'){
    liveGlobe?.setUamDisplay(state);liveGlobe?.setScenarioPassengers(state.all&&state.passengers);
  }},onOpen:openDisplayMenu});
const uamPredictionControls=new UamPredictionControls({
  onChange:async(name,value)=>{
    await livePanel.ready;
    if(!livePanel.values?.uam_prediction)return false;
    const answer=await libraryApi.apply({sources:{uam_prediction:{[name]:value}}});
    if(!answer.values?.uam_prediction)return false;
    libraryPanel.onDisplay('uam_prediction',answer.values.uam_prediction);
    return true;
  },
  onSettings:()=>{
    uamMenu.open(false);
    const panel=workWindows.open('live').controller.panel;
    void panel.ready.then(()=>panel.openSettings('ai_models','uam_prediction'));
  }
});
uamMenu.root.append(uamPredictionControls.root);

displayMenus.push(uamMenu);
const entityMenus=Object.fromEntries([['aircraft','항공기'],['satellite','위성']].map(([kind,title])=>{
  // Satellites carry no standing names (render_policy.js): the pointer names the one it is on.
  const satellite=kind==='satellite';
  const menu=new UamDisplayMenu({button:$(`layer-${kind}`),mount:$('layers'),storage:uamStorage,id:kind,title,
    defaults:{all:true,labels:true,models:true},items:satellite?[['models','3D 모델']]:[['labels','이름표'],['models','3D 모델']],
    onChange:state=>{if(DOMAINS[activeDomain]?.kinds.includes(kind))liveGlobe?.setEntityDisplay(kind,state);},onOpen:openDisplayMenu});
  // No line of small print under the switches (DESIGN.md 글): what the switch does when off is on hover.
  menu.rows.get('models')?.setAttribute('title',satellite?'끄면 점으로 표시, 이름은 점에 마우스를 올리면 표시':'끄면 점과 아이콘으로 표시');
  displayMenus.push(menu);return [kind,menu];
}));
window.addEventListener('pagehide',()=>displayMenus.forEach(menu=>menu.destroy()),{once:true});
// The placement tools open on the map where the operator right-clicks, so they
// sit over the page rather than inside the work panel.
const placeMenu=new PlaceMenu({mount:document.body,
  // What a deck this tall becomes: the base storey the colonnade stands in,
  // and the clad storeys above it — the building the map actually draws.
  describeHeight:metres=>{const base=podiumHeight(metres),storeys=facadePlan(cladHeight(metres)).storeys;
    if(base>0)return storeys?`기단 ${base} m + 외벽 ${storeys}층`:`기단 ${base} m`;
    return storeys?`외벽 ${storeys}층`:'외벽 없음 (판만)';},
  onChange:(name,value)=>simulationPanel.toolChanged(name,value),
  onPlace:()=>simulationPanel.placeWithTools(),onResume:()=>simulationPanel.resumeTools()});
// Cards open on the map where the operator clicked, like the placement tools:
// one for the route editor, one for the vertiport a click landed on.
const routeCard=new RouteCard({mount:document.body});
const vertiportCard=new RouteCard({mount:document.body});
const routePanel=createPanel(RoutePanel,{api:routeApi,prefetchPlaceNames:false,notify:(status,message)=>notify(`route:${message}`,status,message),card:routeCard,
  onNetwork:(network,segments)=>{if(operatingEnvironment?.source==='scenario')void liveGlobe?.showRoutes(network,segments);else void operatingEnvironment?.refresh();},
  onSelect:(id,blocked)=>liveGlobe?.selectRouteNode(id,blocked),onPreviewLink:(from,to)=>liveGlobe?.previewRouteLink(from,to),onEditing:editor=>liveGlobe?.setRouteEditor(editor),onFocus:id=>liveGlobe?.flyToRouteNode(id),
  onMoveNode:(id,pose)=>liveGlobe?.moveRouteNode(id,pose),
  groundAt:async point=>{const heights=await liveGlobe?.groundHeights([point]);return Number.isFinite(heights?.[0])?heights[0]:null;},
  positionOf:id=>liveGlobe?.routePosition(id) ?? null,screenOf:place=>liveGlobe?.screenOf(place) ?? null,
  // The building check: the map says where each link stands and what the ground
  // does under it; the server measures; the map draws what it said.
  conflictRequest:ids=>liveGlobe?.routeConflictRequest(ids) ?? null,onConflicts:reports=>liveGlobe?.showRouteConflicts(reports)});
// One test flight, built from the vertiports and the route network and played
// back on the map: the panel samples the plan and the map only moves.
let flightWeather=null;
const departure=()=>flightWeather?.departure()??{};
const planApi={
  options:()=>getJSON('/api/simulation/plans/options'),
  prepare:definition=>sendJSON('POST','/api/simulation/plans',definition),
  // Flying is the Digital Layer's; the run it produces is the Data Layer's.
  // The page asks for one and reads its states back — the same shape a live
  // flight would take, so simulation mode and live mode look alike here.
  // A KP-2A VDT batch and its state series can take tens of seconds.
  fly:definition=>sendJSON('POST','/api/simulation/runs',definition,{},300000),
  runs:signal=>getJSON('/api/simulation/runs',{signal}),
  run:id=>getJSON(`/api/simulation/runs/${encodeURIComponent(id)}`),
  states:runId=>getJSON(`/api/simulation/runs/${encodeURIComponent(runId)}/states`,{timeoutMs:60000}),
};
// The multi-flight setup: which vertiports, how much demand between which of
// them, when the day runs, which seed and what stands on the decks. The
// generator that turns it into flights is being written separately; until it
// answers, the setup is still collected and can be saved to a file.
// Building a day takes long enough that one request would time out, so it is
// three: start it, ask how it is going, and read what it made. While it runs the
// whole screen goes behind one word that fills as the run does.
let activeDemandSummary=null;
const schedulingProgress=new SchedulingProgress({document,mount:document.body,onCompact:()=>{
  activeDemandSummary?.close();activeDemandSummary=null;
}});
const scheduleBase='/api/simulation/plans/multi';
const reviewPath=id=>`${scheduleBase}/review/${encodeURIComponent(id)}`;
let prepareMultiView, scheduleCover;
// A queued publish and an instant publish share the same entry screen.
// The review handles publish errors and retries without stacking a second dialog.
const runScheduling=(request,reviewId)=>{
  const cover=reviewId && scheduleCover;
  const progress=cover?{
    open:message=>cover.progress(null,message),
    set:({message})=>cover.progress(null,message),
    setStages(){},close(){},fail(){},
  }:schedulingProgress;
  return runScheduleJob({base:scheduleBase,request,reviewId,getJSON,sendJSON,progress});
};
const demandApi={
  list:simulationApi.list,
  network:routeApi.network,
  catalog:()=>{
    const value=operatingEnvironment?.value;
    return value?.source==='scenario' && value.revision===operatingEnvironment.revision &&
      value.network && Array.isArray(value.vertiports)?value:null;
  },
  // How much of a day each deck carries before anybody changes it, from the
  // travel-demand shares we were given.
  demandDefaults:()=>getJSON('/api/simulation/demand/defaults'),
  capacity:async request=>(await runScheduling({...request,capacity_only:true})).summary,
  generate:async request=>{
    const state=await runScheduling(request);
    return {review_id:state.review_id,flights:state.summary?.flights ?? 0,summary:state.summary,notes:state.notes ?? []};
  },
  review:id=>getJSON(reviewPath(id),{timeoutMs:60000}),
  reviewFile:id=>`${reviewPath(id)}/file`,
  applyReview:async id=>(await runScheduling(null,id)).applied,
};
// A day somebody else planned, read from a file. The server holds the day and
// the clock; this hands the file over and asks for the controls.
const consoleHeaders={'X-AeroDT-Console':Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-')};
// A reload may lose its final keepalive. Explicitly resuming the same day
// exchanges the previous tab ID once. A new page never adopts an opener's ID.
const reloadHeaders={...consoleHeaders};
try{
  const key='aerodt.scenario.console';
  const previous=sessionStorage.getItem(key);
  if(previous&&performance.getEntriesByType('navigation')[0]?.type==='reload')
    reloadHeaders['X-AeroDT-Previous-Console']=previous;
  sessionStorage.setItem(key,consoleHeaders['X-AeroDT-Console']);
}catch{}
const scenarioApi={
  example:()=>sendJSON('POST','/api/simulation/scenario/example',{}),
  describe:()=>getJSON('/api/simulation/scenario'),
  status:()=>getJSON('/api/simulation/scenario/status'),
  control:(body,id)=>sendJSON('POST','/api/simulation/scenario/control',{...body,scenario_id:id},
    body.action==='open_control'&&id?reloadHeaders:consoleHeaders),
  renew:()=>sendJSON('POST','/api/simulation/scenario/control',{action:'renew_control'},consoleHeaders),
  vertiport:id=>getJSON(`/api/simulation/scenario/vertiports/${encodeURIComponent(id)}`),
  aircraft:id=>operationsWatch?operationsWatch.aircraft(id):getJSON(`/api/simulation/scenario/aircraft/${encodeURIComponent(id)}`),
  // Throw the day away. Closing the console hands the twin back; this is the
  // separate act of saying the day itself is finished with.
  unload:async id=>{const response=await fetch('/api/simulation/scenario',{method:'DELETE',
    headers:{...consoleHeaders,'X-AeroDT-Scenario':id},signal:AbortSignal.timeout(30000)});
    if(!response.ok)throw new Error(`HTTP ${response.status}`);return response.json();},
};
const operatingReads={
  schedule:(id,signal)=>readOperating(url=>getJSON(url,{signal}),`/api/operations/context/vertiports/${encodeURIComponent(id)}/schedule`),
  status:()=>getOperatingJSON('/api/operations/context/status'),
  vertiport:id=>getOperatingJSON(`/api/operations/context/vertiports/${encodeURIComponent(id)}`),
  aircraft:id=>getOperatingJSON(`/api/operations/context/aircraft/${encodeURIComponent(id)}`),
};
const operatingApi={
  schedule:id=>operationsWatch?operationsWatch.schedule(id):operatingReads.schedule(id),
  status:()=>operationsWatch?operationsWatch.status():operatingReads.status(),
  vertiport:id=>operationsWatch?operationsWatch.deck(id):operatingReads.vertiport(id),
  aircraft:id=>operationsWatch?operationsWatch.aircraft(id):operatingReads.aircraft(id),
  list:()=>getOperatingJSON('/api/operations/context/environment'),
  get:async id=>(await getOperatingJSON('/api/operations/context/environment')).vertiports?.find(p=>p.id===id)??null,
};
// How fast a UAM is flown. The pilot sets it; the whole dashboard builds to it.
const operatingProfileApi={
  operations:()=>getOperatingJSON('/api/operations/context/pilots'),
  read:()=>getOperatingJSON('/api/operations/context/profile'),
  write:values=>sendJSON('PUT','/api/simulation/operating-profile',{values}),
  reset:()=>sendJSON('POST','/api/simulation/operating-profile/reset',{}),
};
const pilotPanel=createPanel(PilotPanel,{api:operatingProfileApi,document,onRisk:id=>openRiskRadar(id),
  onOpen:()=>{focusMode.set(false);},
  onDecisions:()=>void decisionPanel.open('pilot'),
  notify:(status,message)=>notify(`pilot:${message}`,status,message)});
// The console for that day. It is created once and drawn only when the operator
// opens it, so nothing of it exists on a session that never loads a plan.
// Its day at the foot of the map, and who is at each vertiport.
const scenarioStrip=new ScenarioStrip({document,layer:()=>liveGlobe?.vertiportLayer,
  api:{decks:()=>getJSON('/api/simulation/scenario/vertiports'),schedule:operatingReads.schedule}});
const scenarioControl=new ScenarioControl({api:scenarioApi,mount:document.body,
  departure,onStatus:status=>{flightWeather?.setScenario(status);scenarioStrip.setStatus(status);},
  onInspectFlight:id=>workWindows.open('analysis')?.controller.panel.openFailedFlight(id),
  displayClock:()=>{
    const samples=liveGlobe?.entityScene?.samples;
    return samples?.hasClockRate?samples.clockTime(performance.now())*1000:null;
  },
  notify:(status,message)=>notify(`scenario:${message}`,status,message),
  onFocusMode:()=>focusMode.set(true),
  onCapture:name=>liveGlobe?.captureImage(name) ?? false,
  // The files of a single flight are named by their time; those of a day by the day's.
  fileName:()=>singleFlightBar?.shown?'aerodt_flight_'+new Date(Date.now()-new Date().getTimezoneOffset()*6e4).toISOString().slice(0,19).replace(/[-:]/g,'').replace('T','_'):'',
  onRecord:(action,name)=>action==='start'?(liveGlobe?.startRecording(name) ?? false):(liveGlobe?.stopRecording() ?? false),
  // While a day is on the map the live traffic is not, so the layer chips would
  // be reporting on something that is not there.
  onOpen:()=>{document.body.setAttribute('data-scenario','open');liveGlobe?.ownSource?.('scenario');
    syncReplayDisplay(planPanel,planPanel.plan);liveGlobe?.setScenarioPassengers?.(true);paintClock();},
  // The day stops being the twin's state the moment the console closes, so it
  // stops being on the map then too rather than whenever the wire catches up.
  // Closing is done with the day, not a pause: the twin goes back to the live
  // clock, the aircraft come off the map, and the plan is thrown away so
  // nothing on screen goes on offering a replay that is over. Pausing is what
  // keeps a day.
  onClose:()=>{document.body.removeAttribute('data-scenario');flightWeather?.setScenario(null);scenarioStrip.close();
    if(missionId?.startsWith('scenario:'))stopMission();
    liveGlobe?.dropSource?.('scenario');
    liveGlobe?.setScenarioPassengers?.(false);paintClock();
    void planPanel.setReplayVisible(!acceptsSchedule());
    syncReplayDisplay(planPanel,planPanel.displayedPlan);demandPanel.forgetPlan();demandSummary.close();}});
twinClockMillis=()=>scenarioControl.clockMillis();
// Being handed one aircraft of the running day. The panel only chooses; the
// session that follows is the same manual flight as any other, told which
// airframe it is instead of which saved plan.
// Up from the moment the day hands an airframe over until the seat is ready, so
// the socket handshake, the model load and the camera being placed all happen
// behind one surface instead of in front of the operator.
const cockpitEntry=new CockpitEntryScreen({document,window});
const vertiportName=id=>liveGlobe?.vertiportLayer?.records?.get?.(id)?.name??id;
const manualAssignment=new ManualAssignmentPanel({
 api:{
  offers:()=>getJSON('/api/simulation/scenario/manual/offers'),
  assign:body=>sendJSON('POST','/api/simulation/scenario/manual/assign',body),
  release:body=>sendJSON('POST','/api/simulation/scenario/manual/release',body)},
 notify:(status,message)=>notify('manual-assign',status,message),
 place:vertiportName,
 onAssigned:async assignment=>{
  const {flight,aircraft_id}=assignment,named=id=>id&&interiorText(vertiportName(id));
  const flown=[...(liveGlobe?.items?.values()??[])].find(({entity})=>String(entity?.entity_id).endsWith(aircraft_id))?.entity;
  cockpitEntry.show({...assignment,asset_id:assignment.asset_id??flown?.visual_asset_id,
   flight:{...flight,origin:named(flight?.origin),destination:named(flight?.destination)}});
  try{
   // A stand-in plan with the one thing the page needs before the socket opens:
   // where the aircraft is standing. The day sends the real one back on ready.
   const height=Number.isFinite(assignment.altitude_m)?assignment.altitude_m:0;
   await manualFlight.start({aircraft_id:assignment.aircraft_id,
    plan:{control_mode:'manual',legs:[{path:[[assignment.longitude,assignment.latitude,height]]}],
     totals:{battery_start_pct:100},
     vehicle:{passengers:assignment.flight?.passengers??0,capacity:assignment.seats??4}}});
  }catch(error){
   // The screen clears itself after saying this, so no failure can leave the
   // map covered -- and the notice below is still where the message lives.
   cockpitEntry.fail(error.message);
   notify('manual-assign','warning',error.message);
   manualAssignment.forget();
   void sendJSON('POST','/api/simulation/scenario/manual/release',{aircraft_id:assignment.aircraft_id}).catch(()=>{});
  }
 },
 onReleased:()=>manualFlight.stop(false)});
scenarioControl.setManualPanel(manualAssignment);
let operationsPanel=null,analysisRecording='current';
const acceptsSchedule=()=>operationsPanel!=='single';
const showScheduledTraffic=()=>!isolateScheduledTraffic(operationsPanel,false,analysisRecording);
const offerScenario=()=>scenarioControl.offerResume(()=>showScheduledTraffic()&&activeDomain==='uam'&&!planPanel.displayedPlan&&!manualFlight.running);
window.addEventListener('pagehide',()=>{
  if(scenarioControl.isOpen&&!scenarioControl.closing)void fetch('/api/simulation/scenario/control',{method:'POST',keepalive:true,
    headers:{'content-type':'application/json',...consoleHeaders},body:JSON.stringify({action:'release_control'})}).catch(()=>{});
  scenarioControl.destroy();
});
// Vertiport lists in both planning tools point to the visible strip of map.
// When there is no strip, lend the full map to the user without losing the form.
function focusPlanVertiport(record,{opening=false}={}){
  if(!liveGlobe)return;
  // A covered entry needs only the final camera's tiles and model budget.
  if(opening && scheduleCover?.active){
    liveGlobe.flyToVertiport(record.layout?.frame ?? record,520,{instant:true});
    return;
  }
  const panel=mainWorkspace.root;
  const r=panel&&!panel.hidden&&panel.dataset.mode==='side'?panel.getBoundingClientRect():null;
  if(!r&&mainWorkspace.active?.kind==='work-simulation'){
    const origin=mainWorkspace.active.node.shadowRoot?.activeElement??document.activeElement;
    mainWorkspace.showMapAction({kind:'vertiport',title:record.name||record.id,label:'목록으로',
      restore:()=>origin?.isConnected&&origin.focus?.({preventScroll:true})});
  }
  const viewport=liveGlobe.viewer.canvas.getBoundingClientRect();
  const screenX=mapCentreX(viewport,mainWorkspace.rail?.getBoundingClientRect?.(),r);
  liveGlobe.flyToVertiport(record.layout?.frame ?? record,520,{screenX});
}
function selectPlanArea(scrap){
  if(!scrap){
    liveGlobe?.cancelScrap();
    if(mainWorkspace.mapAction?.kind==='area')mainWorkspace.finishMapAction(false);
    return;
  }
  const title=()=>`버티포트 ${scrap.selected().length}곳 선택`;
  const sync=()=>{
    if(mainWorkspace.mapAction?.kind==='area')mainWorkspace.setMapActionTitle(title());
  };
  liveGlobe?.beginScrap({...scrap,onScrap:ids=>{scrap.onScrap(ids);sync();},onToggle:id=>{scrap.onToggle(id);sync();}});
  mainWorkspace.showMapAction({kind:'area',title:title(),label:'선택 완료',hint:'드래그로 여러 곳 선택, 한 곳씩 누르면 추가 또는 해제',
    onEnd:scrap.finish,restore:scrap.restore});
}
// The two clicks edit the same form as the lists. Leave the map camera
// available and return to the original form on completion or Escape.
function pickFlightRoute(request){
  const kind='flight-route';
  if(!request){
    if(mainWorkspace.mapAction?.kind===kind)mainWorkspace.finishMapAction(false);
    return false;
  }
  const globe=liveGlobe;
  if(!globe?.vertiportLayer?.visible || !globe.vertiportLayer.records.size)return false;
  const opened=mainWorkspace.showMapAction({kind,title:request.title,label:'취소',
    hint:'출발지를 다시 누르면 처음부터 선택',restore:request.restore,
    onEnd:()=>{globe.setFlightPortPicker(null);request.finish();}});
  if(!opened)return false;
  globe.setFlightPortPicker({records:()=>globe.vertiportLayer.records.values(),
    onToggle:id=>{
      const next=request.pick(id);
      if(next===null)mainWorkspace.finishMapAction();
      else mainWorkspace.setMapActionTitle(next);
    }});
  return true;
}
// Check the day as a whole before building its timetable.
const demandSummary=createPanel(DemandSummary,{document,mount:document.body,
  notify:(status,message)=>notify(`demand:${message}`,status,message)});
window.addEventListener('pagehide',()=>demandSummary.destroy(),{once:true});
const demandPanel=createPanel(DemandPanel,{api:demandApi,notify:(status,message)=>notify(`demand:${message}`,status,message),
  plans:scenarioApi,
  onSummary:(view,actions)=>(activeDemandSummary=demandSummary.open(view,actions)),
  canReview:()=>activeDomain==='uam',
  onReviewReady:show=>schedulingProgress.presentReview(show),
  withFlightView:enter=>prepareMultiView(enter),
  controlOpen:()=>Boolean(scenarioControl.isOpen || scenarioControl.openPending || scenarioControl.closePending),
  applyBlocked:()=>activeDomain!=='uam' ? 'UAM 화면에서 운항 모드 전환 재시도 필요'
    :planPanel.displayedPlan||planPanel.building ? '열려 있는 비행 종료 후 적용 가능'
    :manualFlight.running ? '수동 비행 종료 후 적용 가능' : '',
  onReviewEdit:()=>{
    const controller=workWindows.open('simulation','multi').controller;
    return controller.plan.demandPanel;
  },
  // Loading a day does not hand the map over to it: it only tells the map how
  // big each cabin is drawn, so the fleet is the right size the moment the
  // operator does hand it over.
  onPlanLoaded:(answer,manual)=>{liveGlobe?.setModelSpans(answer?.schedule?.model_spans);
    if(!manualFlight.running&&manual!==undefined){manualAssignment.setRequest(manual);
      if(scenarioControl.isOpen)void scenarioControl.refresh();}},
  onManualRequest:request=>{
    if(manualFlight.running)return;
    manualAssignment.setRequest(request);
    if(scenarioControl.isOpen)void scenarioControl.refresh();
  },
  // The plan says whether one aircraft of this day is to be flown by hand, and
  // which kind from where. The console only reports whether that flight has
  // come round yet.
  onControlPanel:async(plan,manual)=>{
    const blocked=message=>{
      notify('scenario','warning',message);
      if(schedulingProgress.isOpen)schedulingProgress.fail('운항 모드 전환 실패',message);
      return null;
    };
    if(activeDomain!=='uam')return blocked('UAM 화면에서 운항 모드 전환 재시도 필요');
    // The other direction of the same rule: a single flight already on screen
    // has the globe, and a day opening beside it would put two sets of aircraft
    // on one map. Said by name, with what to do about it.
    if(planPanel.displayedPlan){
      return blocked('현재 비행 종료 후 다수 비행 시작 가능');
    }
    manualAssignment.setRequest(manual);
    const status=await scenarioControl.open(plan.scenario_id);
    if(!status)return blocked('계획 저장 완료, 서버 연결 확인 후 운항 모드 전환 재시도');
    // Keep the draft available from Simulation, while giving the map and the
    // operation console the full view. This is presentation, not flight play.
    if(mainWorkspace.active?.kind==='work-simulation')mainWorkspace.minimize();
    schedulingProgress.close();
    return status;
  },
  onPairs:(pairs,options)=>liveGlobe?.showDemandPairs(pairs,options),
  onDemandEditor:editor=>liveGlobe?.setDemandEditor(editor),
  onQuiet:active=>liveGlobe?.setDemandFocus(active),
  onScrap:selectPlanArea,onFocus:focusPlanVertiport});
// 시야 집중 모드: one switch, offered by both consoles and by the round control
// beside the clock, so the state can never disagree with itself.
const focusMode=new FocusMode({document,onChange:on=>{
  aircraftDashboard?.setFocusMode(on);
  // Entering focus mode starts following whatever is selected, but never
  // re-frames a cockpit or external camera that is already riding with it: that reads as the view
  // running away from the thing being watched.
  if(on&&liveGlobe&&!liveGlobe.cockpit?.active&&!liveGlobe.tracking&&!liveGlobe.approaching)liveGlobe.focus(true);
}}).attach();
window.addEventListener('pagehide',()=>focusMode.destroy(),{once:true});
let replayPresentation=null,replayTrajectory=null;
// Entering manual flight takes the workspace apart: the dashboard is minimised,
// the plan and Simulation windows are put away, the flight is picked. Leaving
// has to put back exactly what it moved and nothing else -- a window the
// operator had already minimised themselves stays that way.
let manualStowed=[],manualWorkspaceTask=null,manualDashboardWasOpen=false,manualScenarioWasOpen=false,manualFleetActive=false;
// The bay the service reserved for this pilot, drawn on the map. Built once the
// globe exists, which is after this session object is; a hold that arrives
// before then is drawn on the next sample, a frame later.
let holdingBay=null;
const holdingBayLayer=()=>{
  if(!holdingBay&&liveGlobe?.C&&liveGlobe?.viewer)
    holdingBay=new HoldingBayLayer(liveGlobe.C,liveGlobe.viewer,
      {read:()=>manualFlight.readPsu()?.hold,aircraft:()=>manualFlight.sample});
  return holdingBay;
};
// Being the person rather than the aircraft. It exists from the start and
// does nothing until the ground procedure says the pilot has stepped out.
let deckWalk=null;
const manualFlight=new ManualFlightSession({
 onFrame:now=>deckWalk?.sync(now),
 onSound:kind=>document.dispatchEvent(new CustomEvent('aerodt:sound-cue',{detail:{kind}})),
 onClear:()=>{holdingBay?.clear();liveGlobe?.entityScene?.setManualSample(null,null);},
 contactDecks:async()=>{await liveGlobe?.portsReady;return liveGlobe?.vertiportLayer?.contactDecks()??[];},
  // One airframe of the running day is drawn by the day itself -- the pose goes
  // to the server and comes back with the fleet. Drawing the single-flight
  // preview as well would put two of the same aircraft in the same place.
  onSample:sample=>{manualFlight.sample=sample;holdingBayLayer()?.update();if(manualFlight.twin){liveGlobe?.entityScene?.setManualSample(`scenario:${manualFlight.twin}`,sample,manualFlight.plan);return;}liveGlobe?.moveFlight(sample);planPanel.acceptManualSample(sample);},
  onTelemetry:sample=>!manualFlight.twin&&replayPresentation?.update({plan:planPanel.plan,run:{run_id:manualFlight.run_id??'manual'},sample}),
 onReady:async()=>{
   manualFleetActive=Boolean(manualFlight.twin);
   manualDashboardWasOpen=aircraftDashboard?.minimised===false;
   manualScenarioWasOpen=Boolean(scenarioControl.isOpen&&!scenarioControl.minimised);
   if(manualScenarioWasOpen)scenarioControl.setMinimised(true);
   manualWorkspaceTask=mainWorkspace.active?.node??null;
   if(manualWorkspaceTask)mainWorkspace.minimize();
   manualStowed=[];
   for(const entry of windowWorkspace.entries.values())
     if((entry.node.contains(planPanel.formSlot)||entry.title.textContent==='Simulation')&&!entry.minimized){
       manualStowed.push(entry.node);windowWorkspace.minimize(entry);
     }

   // Glide in, then settle. The glide takes a second or two and ends in the
   // follow camera's own place, so the settle only re-establishes the follow
   // anchor, with no motion left to make. The aircraft is parked at this point,
   // so aiming at the sample that has arrived by the end keeps the framing honest.
   // An airframe of the day is an ordinary scenario entity, and the cockpit
   // already knows how to enter one of those. The single-flight preview is for
   // a flight of its own; using it here would draw a second aircraft.
   if(manualFlight.twin){
     const aircraftId=manualFlight.twin,generation=manualFlight.generation;
     try{
       await arriveAtManualAircraft({aircraftId,getGlobe:()=>liveGlobe,
         isCurrent:()=>manualFlight.running&&manualFlight.generation===generation&&manualFlight.twin===aircraftId,
         onProgress:text=>{manualFlight.panel.setStatus('preparing','준비 중',text);cockpitEntry.advance(text);}});
     }catch(error){cockpitEntry.fail(error.message);throw error;}
     // Only once the seat is taken: what is behind the screen is the cockpit.
     cockpitEntry.hide();
     aircraftDashboard?.setMinimised(true);manualFlight.panel.mountDashboard(aircraftDashboard);
     return;
   }
   if(manualFlight.sample){
     await liveGlobe?.flyToFlightSmoothly(manualFlight.sample);
     liveGlobe?.flyToFlight(manualFlight.sample);
   }
   // As long as a model may wait for its programs (entity_scene.js). The map is told of the page that still covers it.
   const deadline=performance.now()+60000,globe=liveGlobe,cover=mapForFlight?1:0;
   globe?.coverMap(cover);
   try{
     while(performance.now()<deadline){
       if(liveGlobe?.cockpit?.singleUsable()){
         if(!liveGlobe.cockpit.enterSingle())throw new Error('조종석 진입 불가, 3D 시점과 기체 모델 확인 필요');
         replayPresentation?.pick();
         // Folded in the seat, whole outside it, where there are no instruments. On a phone the sticks need the place.
         if(!matchMedia('(max-width: 640px), (pointer: coarse) and (max-height: 500px)').matches)aircraftDashboard?.setSeated(true);
         aircraftDashboard?.setMinimised(true);manualFlight.panel.mountDashboard(aircraftDashboard);
         return;
       }
       await new Promise(resolve=>setTimeout(resolve,100));
     }
   }finally{globe?.coverMap(-cover);}
   throw new Error('조종석 모델 준비 시간 초과, 수동 세션 종료');
 },
 // 종료 ends the whole thing, because a manual flight is the single flight:
 // there is no recording left to scrub afterwards. Leaving any of this behind
 // was what read as the mode not ending -- a dead strip over a workspace whose
 // windows were still put away.
 onExit:()=>{
   liveGlobe?.cockpit?.exit();
   manualFlight.panel.close();
   const wasFleet=manualFleetActive;manualFleetActive=false;
   liveGlobe?.entityScene?.setManualSample(null,null);
   manualFlight.sample=null;
   for(const node of manualStowed)windowWorkspace.reveal(node);
   manualStowed=[];
   if(manualWorkspaceTask)mainWorkspace.reveal(manualWorkspaceTask);
   manualWorkspaceTask=null;
   if(manualDashboardWasOpen)aircraftDashboard?.setMinimised(false);
   manualDashboardWasOpen=false;
   if(manualScenarioWasOpen&&scenarioControl.isOpen)scenarioControl.setMinimised(false);
   manualScenarioWasOpen=false;
   // The day handed the airframe back when the socket closed; the panel that
   // chose it follows rather than holding a stale assignment.
   manualAssignment.setRequest({want:false});
   for(const row of [{controller:{plan:{demandPanel}}},...workWindows.retained])row.controller?.plan?.demandPanel?.manualOver();
   if(!wasFleet){planPanel.clearFlight();leaveFlight();}
 },notify:message=>notify('manual-flight','warning',message),
 // The head switch on a stick looks around; the rest of it flies the aircraft
 // and never reaches here. A device unplugged mid-flight is worth saying out
 // loud -- the aircraft keeps its throttle and stops turning, which on its own
 // reads as the controls having gone dead.
 // The switch says where it is pushed; the globe turns the view on its own
 // render loop, because that is where the frames are.
 onLook:(x,y,speed,zoom)=>liveGlobe?.setLook(x,y,speed,zoom),
 onAction:(action,amount)=>{
   if(action==='find_aircraft'){
     const g=liveGlobe;if(!g)return;
     if(g.operationsView&&g.cockpit?.active&&(manualFlight.twin?g.cockpit.entityId===`scenario:${manualFlight.twin}`:g.cockpit.single)){
       g.cockpit.requestExterior();return;
     }
     if(manualFlight.twin){
       const id=`scenario:${manualFlight.twin}`;
       if(!g.items.has(id)){notify('manual-flight','warning','내 기체 위치 수신 중, 잠시 후 재시도');return;}
       g.select(id);g.focus(true);
     // Finding my own aircraft flies the camera to it, so leaving the cockpit
     // must not put the camera back at the vertiport first and fly in from there.
     }else if(manualFlight.sample){g.cockpit?.exit(false,true);g.flyToFlight(manualFlight.sample);g.followFlight(manualFlight.sample);replayPresentation?.pick();}
   }
   else if(action==='view_reset')liveGlobe?.resetLook();
   else if(action==='device_lost')notify('manual-flight','warning','조이스틱 연결 끊김, 스로틀 유지, 조종 입력 중립');
   else if(action==='device_absent')notify('manual-flight','warning','조이스틱 미감지, 설정 창에서 스틱 버튼 한 번 누르기 (사유는 설정 창에 표시)');
 }
});
window.addEventListener('pagehide',()=>manualFlight.destroy(),{once:true});
// One single flight on the map takes the map's bar as a flight room does (single_flight_bar.js): made with the
// sidebar, told here whenever the flight on the map changes. The names are the single flight list's own.
let singleFlightBar=null,fleetBar=null;
// The views of the aircraft in the middle of the map: the seat, the chase camera, its own camera, a standing eye and
// the overhead one (/visualization/flight_views.js). The bar, the summary strip, the keys 1 to 5 and the menu of the
// map's camera all ask here, for the one flight of the map as for one aircraft of a day.
const mapViews=(()=>{
  const single=()=>Boolean(planPanel.displayedPlan&&(replayPresentation?.selected||singleFlightBar?.shown));
  const followed=()=>single()?planPanel.following:Boolean(liveGlobe?.detailsTracked?.());
  const follow=()=>{
    if(followed())return;
    if(single())planPanel.setFollowing(true);else liveGlobe?.focusDetail(true);
  };
  const views=()=>{
    const globe=liveGlobe,item=globe?.items?.get(globe.selected);
    if(!globe||globe.is2D()||!(single()||item?.entity?.kind==='uam'))return [];
    const seat=single()?globe.cockpit?.singleEligible():globe.cockpit?.eligible(item);
    return [...(seat||globe.cockpit?.active?['pilot']:[]),'chase','fpv',...(globe.vertiportLayer?.records?.size?['ground']:[]),'top'];
  };
  const currentView=()=>liveGlobe?.cockpit?.active?'pilot':!followed()?'map':liveGlobe?.watchView?.view??'chase';
  const veil=viewVeil(document);$('globe').append(veil);
  // On a low screen in the seat the console takes its one row, so that the instruments can be read over it.
  let folded=false;
  const seatConsole=seated=>{
    const controls=planPanel.controls,low=innerHeight<=500;
    if(seated&&low&&controls?.root&&!controls.collapsed){controls.setCollapsed(true);folded=true;}
    else if(!seated&&folded){folded=false;controls?.setCollapsed(false);}
  };
  const view=id=>{
    const globe=liveGlobe;
    if(!globe||(id!=='map'&&!views().includes(id)))return false;
    if(id==='pilot'){
      if(globe.cockpit?.active)return true;
      if(single()){
        planPanel.setFollowing(true);
        if(globe.cockpit?.requestEntry(performance.now(),{single:true})){seatConsole(true);return true;}
      }else if(!$('cockpit-view').disabled){$('cockpit-view').click();return true;}
      notify('flight-view','warning','현재 기체 조종석 열기 불가');
      return false;
    }
    const seated=globe.cockpit?.active,from=currentView();
    // Out of the seat to behind the aircraft the cockpit is heard by itself (cockpit_view.js requestExterior).
    if(from!==id&&(!seated||(id!=='chase'&&id!=='map')))soundCue(...viewCue(from,id));
    if(changesAtOnce(from,id))fadeView(veil);
    if(id==='chase'){
      globe.watchView.end();
      // Out of the seat the camera goes out behind the aircraft and follows it: nothing else may take it there.
      if(seated)globe.cockpit.requestExterior(undefined,{track:true});
      if(!seated||single())follow();
    }else if(id==='map'){
      globe.watchView.end();
      if(seated)globe.cockpit.requestExterior(undefined,{track:false});
      if(single())planPanel.setFollowing(false);else globe.stopTracking();
    }else{
      // The seat is left at once: the next picture is another camera's, there is no way to fly between the two.
      if(seated)globe.cockpit.exit(false,true);
      if(single()&&seated)planPanel.setFollowing(false);
      follow();
      globe.watchView.show(id);
    }
    seatConsole(false);
    aircraftDashboard?.paintFollowStyle?.();
    if(manualFlight.running)manualFlight.panel.focusControls();
    return true;
  };
  const chase=way=>{
    const applied=liveGlobe?.setFollowStyle(way);
    if(!applied)return;
    try{localStorage.setItem(FOLLOW_STYLE_KEY,applied);}catch{}
    if(currentView()!=='chase')view('chase');
    aircraftDashboard?.paintFollowStyle?.();
  };
  // P, C and V act on whatever flies on the map: a flight by hand, a flight that flies itself or a day, whose console
  // has the same three buttons.
  const pause=()=>{
    if(manualFlight.running)manualFlight.control(manualFlight.panel.input.active?'pause':'resume');
    else if(single())planPanel.toggle();
    else scenarioControl.togglePlay();
  };
  const photo=()=>scenarioControl.capture(),film=()=>scenarioControl.toggleRecording(),filmed=()=>scenarioControl.filmed;
  const pressed={KeyP:pause,KeyC:photo,KeyV:film};
  // A slider keeps only the keys that move it: the flight goes on being flown after its time was dragged.
  const typing=({target,code})=>target?.isContentEditable||/^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName??'')
    &&(target.type!=='range'||/^(Arrow|Page|Home$|End$)/.test(code));
  const covered=()=>!operationsMap.active||mapRested||cockpitEntry.visible||document.querySelector('dialog[open]');
  // What can be set in the view in sight; the flight room answers the same questions of its own (drone_studio.js viewAdjust).
  const glassInSight=()=>liveGlobe?.watchView?.view==='ground'?liveGlobe.watchView.glass:null;
  const cabin=()=>liveGlobe?.cockpit,seatButtons={pilot:'pilotButton',overhead:'overheadButton',cabin:'rearButton',seat:'seatButton'};
  const adjust={
    read(){
      const angle=cabin()?.active?null:liveGlobe?.followCameraHeight?.(),glass=glassInSight()?.row;
      return cabin()?.active?cabin().adjustments():angle?{sides:true,angle}:glass?{lens:glass}:null;
    },
    from(side){if(!liveGlobe?.viewAircraftFrom(side))notify('view','warning','기체 방향 확인 후 시점 변경 가능');},
    angle:steps=>liveGlobe?.adjustFollowHeight(steps),eye:steps=>liveGlobe?.adjustFollowHeight(steps),
    look:id=>cabin()?.panel[seatButtons[id]]?.click(),near:id=>cabin()?.previewSeat(id==='seat'?null:id),
    panel:id=>cabin()?.camera.lookAtPanel(id),units:id=>cabin()?.panel.setUnits(id),people:()=>cabin()?.panel.occupantsButton?.click(),
    lens(steps){
      const camera=cabin()?.camera,glass=glassInSight();
      if(glass)glass.steps(steps);else camera?.setLens(steps?camera.fov+steps*SEAT.step:SEAT.fov);
    },
  };
  return {followed,actions:{views,view,currentView,chase,chaseWay:()=>liveGlobe?.followStyle,adjust,photo,film,filmed},
    // The keys of a flight, where one or an aircraft of a day stands on the map and nothing is being written.
    key(event){
      if(event.defaultPrevented||event.repeat||event.ctrlKey||event.altKey||event.metaKey||typing(event)||covered())return;
      const flown=manualFlight.running;
      if(event.shiftKey&&!flown)return;
      const act=pressed[event.code];
      if(act){if(flown||single()||scenarioControl.isOpen){event.preventDefault();act();}return;}
      const id=viewKey(event.code,views());
      if(id){event.preventDefault();view(id);}
      // Home: straight ahead again, in the seat and behind the aircraft.
      else if(event.code==='Home'&&(liveGlobe?.cockpit?.active||followed())){event.preventDefault();liveGlobe.resetLook();}
    },
    // Taking off and landing with Space is the flight room's. A pilot who reaches for it here must not press the button
    // or the switch used last, or scroll a window.
    space(event){
      if(event.code!=='Space'||!manualFlight.running||typing(event)||covered())return;
      event.preventDefault();event.stopPropagation();
    }};
})();
document.addEventListener('keydown',mapViews.key);
for(const kind of ['keydown','keyup'])document.addEventListener(kind,mapViews.space,true);
const singleFlightNames=new Map(),replayNames=new Map();
// The page the flight on the map was opened from, and the map being made ready for it meanwhile.
let flightCameFrom='flight_plan',mapForFlight=null;
// A flight that was closed leaves its map for that page (set once the pages are there).
let leaveFlight=()=>{};
// The aircraft of the flight on the map by its name on the shelf: what the bar, the strip and the label over it say.
const flownName=(plan,run)=>replayNames.get(run?.run_id)??singleFlightNames.get(plan?.request?.visual_asset_id)??'';
function syncSingleFlightBar(owner,plan){
  if(!singleFlightBar)return;
  const shown=plan&&owner===planPanel&&owner.displayedPlan===plan?plan:null;
  if(!shown){singleFlightBar.hide();return;}
  const en=document.documentElement.lang==='en',from=interiorText(shown.departure?.name??''),to=interiorText(shown.arrival?.name??'');
  const named=flownName(shown,owner.run),name=named||(shown.vehicle?.label??'');
  liveGlobe?.flightLayer?.setFlightName(named);
  singleFlightBar.show({replay:flightCameFrom==='flight_records',
    name,route:from&&to?(en?`${from} to ${to}`:`${from} 출발, ${to} 도착`):''});
}
// Only the display changes. A scheduled day in another console keeps its
// connection, samples and clock. Physical traffic and manual flights stay live.
function syncReplayDisplay(owner,plan){
  const recorded=Boolean(plan&&owner?.recorded&&!owner.replayHidden);
  document.body.toggleAttribute('data-recorded-flight',recorded);
  syncSingleFlightBar(owner,plan);
  // A change of editor never sends a command to an active day. Hide its
  // traffic locally, unless the operator is still controlling or recording it.
  const attendingDay=scenarioControl.isOpen&&(manualFlight.running||scenarioControl.recording);
  const isolate=isolateScheduledTraffic(operationsPanel,recorded,analysisRecording)&&!attendingDay;
  if(isolate&&liveGlobe?.items?.get(liveGlobe.selected)?.entity?.source==='scenario')liveGlobe.select(null);
  liveGlobe?.setSingleReplay?.(isolate);
  if(scenarioControl.setAside(isolate))paintClock();
}
// The frame's name, address and side bar follow the task the map's window shows (set once the home is there).
let followPanel=()=>{};
// 비행 기록, asked for from the analysis of a day (set with the pages).
let openRecords=()=>{};
function selectOperationsPanel(panel){
  if(!operationsMap.active||!['single','multi','analysis'].includes(panel))return;
  const previous=operationsPanel;
  operationsPanel=panel;
  document.body.dataset.operationsPanel=panel;
  followPanel(panel);
  void planPanel.setReplayVisible(!acceptsSchedule());
  syncScheduleContext(previous!==panel);
}
function selectAnalysisRecording(source){
  if(analysisRecording===source)return;
  analysisRecording=source;
  if(operationsMap.active&&operationsPanel==='analysis')syncScheduleContext(true);
}
function syncScheduleContext(offer){
  syncReplayDisplay(planPanel,planPanel.displayedPlan);
  if(showScheduledTraffic()){
    if(offer)void offerScenario();
  }else if(!scenarioControl.unloadId)scenarioControl.removeRecovery();
}
// The ground under a flight, for its height over it (flight_readouts.js); nothing while the terrain there is not loaded.
function groundAt(longitude,latitude){
  const globe=liveGlobe?.viewer?.scene.globe;
  if(!globe||!Number.isFinite(longitude)||!Number.isFinite(latitude))return null;
  return globe.getHeight(globalThis.Cesium.Cartographic.fromDegrees(longitude,latitude))??null;
}
let planPanel=createPanel(PlanPanel,{api:planApi,groundAt:at=>groundAt(at?.longitude,at?.latitude),demandPanel,departure,onManual:args=>manualFlight.start(args),onManualStop:()=>manualFlight.stop(false),onDismiss:()=>singleFlightBar?.actions.back(),twinBusy:()=>scenarioControl.isOpen?'다수 비행 종료 후 새 비행과 기록 재생 가능':null,notify:(status,message)=>notify(`plan:${message}`,status,message),
  onPickFlightRoute:pickFlightRoute,
  onFlightEndpoints:pair=>{
    const en=document.documentElement.lang==='en';
    liveGlobe?.setFlightEndpoints(pair?{...pair,departure:en?'From':'출발',arrival:en?'To':'도착',translate:interiorText}:null);
  },
  onPlan:plan=>{liveGlobe?.showFlightPlan(plan);if(!plan)liveGlobe?.clearHover();flightWeather?.setSingle(plan);syncReplayDisplay(planPanel,plan);if(!plan)replayPresentation?.update(null);},
  onSample:sample=>{liveGlobe?.moveFlight(sample);replayPresentation?.update({plan:planPanel.plan,run:planPanel.run,sample});},
  onFocus:sample=>liveGlobe?.flyToFlight(sample),
  onFollow:(sample,options)=>{if(sample)liveGlobe?.followFlight(sample,options);else liveGlobe?.releaseFlight();},
  onFocusMode:()=>focusMode.set(true),
  onCockpit:()=>{if(!liveGlobe?.cockpit?.requestEntry(performance.now(),{single:true}))notify('single-cockpit','warning','현재 기체 조종석 열기 불가');},
  // The designed heights are stood on the terrain and the decks the map has,
  // so the flight follows the route exactly as it was drawn.
  groundHeights:async(points,{signal}={})=>{
    await mapForFlight;
    return liveGlobe?liveGlobe.groundHeights(points,{failed:null,signal}):null;
  },
  requireTerrain:true,
  // A record shown again on the open map has no cover over it, a flight started from its page does (flightOnMap).
  waitForScene:async({signal})=>{
    const globe=liveGlobe,flight=globe.flightLayer,generation=flight.modelLoadGeneration,cover=mapForFlight?1:0;
    globe.coverMap(cover);
    try{await flight.waitForFrame({signal});}finally{globe.coverMap(-cover);}
    await globe.waitForActiveView({signal,inView:!mapForFlight,isCurrent:()=>globe===liveGlobe&&flight.plan&&
      generation===flight.modelLoadGeneration});
  },
  deckTop:id=>liveGlobe?.deckTopOf(id) ?? null});
window.addEventListener('pagehide',()=>planPanel.destroy(),{once:true});
let savedVertiportCount=0;
function countSavedPorts(records){savedVertiportCount=records.length;uamMenu.setCount(`버티포트 ${records.length.toLocaleString()}곳`);}
let simulationPanel=createPanel(SimulationPanel,{domainOnly:'uam',api:simulationApi,notify:(status,message)=>notify(`simulation:${message}`,status,message),routePanel,planPanel,
  card:vertiportCard,onVertiportEditor:editor=>liveGlobe?.setVertiportEditor(editor),
  screenOf:place=>liveGlobe?.screenOf(place) ?? null,
  onShow:records=>{countSavedPorts(records);if(operatingEnvironment?.source==='scenario')void liveGlobe?.showVertiports(records);else void operatingEnvironment?.refresh();},
  onPreview:(layout,name)=>void liveGlobe?.previewVertiport(layout,name),
  onFocus:focusPlanVertiport,
  drawThumbnail:(layout,name,canvas)=>paintThumbnail(layout,name,canvas),
  onFollow:(layout,name,pose)=>liveGlobe?.followVertiport(layout,name,pose),
  onFollowMove:pose=>liveGlobe?.moveVertiportPreview(pose),rotateLayout,
  onEditing:id=>liveGlobe?.dimVertiport(id),
  pickLocation:options=>liveGlobe?liveGlobe.pickGroundOnce(options):Promise.resolve(null),
  cancelPick:()=>liveGlobe?.cancelGroundPick(),placeMenu,
  resumePick:()=>liveGlobe?.resumeGroundPick(),commitPick:pose=>liveGlobe?.commitGroundPick(pose)});
// The server is one machine with one set of files and several people may have
// this open. The page asks where the stored simulation data stands and reloads
// what it shows when the answer moves; it never asks for the data itself.
const changeWatch=new ChangeWatch({read:()=>getOperatingJSON('/api/operations/context/revision'),
  onChange:async()=>{await operatingEnvironment.refresh();await simulationPanel.refresh();await routePanel.refresh();}});
operatingEnvironment=new OperatingEnvironment({readRevision:()=>getOperatingJSON('/api/operations/context/revision'),read:()=>getOperatingJSON('/api/operations/context/environment'),globe:()=>liveGlobe,
  onChange:()=>{syncReplayDisplay(planPanel,planPanel.plan);if(vertiportPanel.side||vertiportPanel.console)void vertiportPanel.refresh();pilotPanel.described=null;if(pilotPanel.console)void pilotPanel.load();if(decisionPanel.root)void decisionPanel.load();}});
const operationEnvironmentTimer=setInterval(()=>{if(activeDomain==='uam'&&!document.hidden&&!mapRested)void operatingEnvironment.refresh();},2000);
window.addEventListener('pagehide',()=>{clearInterval(operationEnvironmentTimer);operatingEnvironment.close();},{once:true});
// It watches the stored data, not the map, so it starts with the shell and
// keeps working even when the globe never finishes loading.
const watchWhileVisible=()=>{if(activeDomain!=='uam'||document.hidden||mapRested)changeWatch.stop();else changeWatch.start();};
document.addEventListener('visibilitychange',watchWhileVisible);
window.addEventListener('pagehide',()=>{document.removeEventListener('visibilitychange',watchWhileVisible);changeWatch.stop();},{once:true});
watchWhileVisible();
// The data library: source state and the acquisition settings the operator owns.
const browserDisplay=browserDisplaySettings({onStorageError:()=>{
  $('display-storage-note').textContent='브라우저 저장 불가, 현재 탭에만 적용';
},api:{
  describe:()=>getJSON('/api/library/sources'),
  apply:patch=>sendJSON('PUT','/api/library/sources',patch),
  // What can be downloaded, and with what in it right now. The files
  // themselves are plain links the browser saves; nothing passes through here.
  exports:()=>getJSON('/api/library/exports'),
}});
const libraryApi=scopedLibraryApi(browserDisplay.api,()=>activeDomain);
const modelLibrary=new ModelLibrary({allowedKinds:['aircraft','person'],el:(...args)=>libraryPanel.el(...args),
  // The shelf can ask for the inventory itself, so a map that fails to start
  // no longer leaves the Library with nothing and no way to retry.
  load:()=>getJSON('/api/visual-assets')});
// Library forms and map controls share this browser's display preferences.
const providerRows={
  terrain:providerSetting({document,id:'terrain-provider',label:'지형 자료',description:'보정 DEM: 공항, 수면, 완만한 지면의 요철 완화 (범위 밖은 Cesium)',
    apply:value=>libraryPanel.setField('terrain','provider',value)}),
  imagery:providerSetting({document,id:'imagery-provider',label:'지도 영상',description:'기본 위성사진은 광역에서 세계 영상, 가까이서 브이월드',
    apply:value=>libraryPanel.setField('imagery','provider',value)}),
  buildings:providerSetting({document,id:'building-provider',label:'건물 자료',description:'3D 건물 공급자 (브이월드 건물은 국내만)',
    apply:value=>libraryPanel.setField('buildings','provider',value)}),
};
// What a person chooses about the map is its kind (the three rows above) and how strongly the buildings are drawn.
// The buildings' detail follows the 화질 choice (scene_look.js QUALITY_GRADES); their distance, tint, brightness and
// the height correction of the V-World city are the system's own values and are not offered (2026-12-17, the owner:
// "종류만 선택하게, 사람이 뭐 선택하게 하지 마. 밝기, 높이 보정도 공개할 값은 아니잖아").
let buildingDetail=qualityGrade().buildings;
const buildingLook=values=>({...values,quality:buildingDetail});
// Whether they stand and how strongly they are drawn is one choice for the map and the flight rooms (view_settings.js).
const viewSettings=viewSettingsOf(document);
const cityRows=buildingRows({document,language:'ko',ids:{shown:'buildings',opacity:'building-opacity'},
  preview:opacity=>liveGlobe?.setBuildingAppearance(buildingLook({...libraryPanel.values?.buildings,opacity}))});
const libraryPanel=createPanel(LibraryPanel,{api:libraryApi,models:modelLibrary,notify:(status,message)=>notify(`library:${message}`,status,message),
  // The settings rows offer what the server describes, at the stored value.
  onDescribed:(description,values)=>{
    if(!operationsMap.active)uamPredictionControls.update(values?.uam_prediction);
    for(const [id,row] of Object.entries(providerRows)){
      const field=description.sources?.find(source=>source.id===id)?.fields?.find(field=>field.name==='provider');
      row.setChoices(field?.choices ?? [],values?.[id]?.provider ?? null);
    }
  },
  // A display source carries everything the map needs, not just a switch.
  onDisplay:(id,values)=>{
    // Settings and the Library both offer these; keep their baselines in
    // agreement so a switch can undo a change made in the other panel.
    if(['terrain','buildings','imagery'].includes(id)){
      libraryPanel.values[id]={...values};livePanel.values[id]={...values};
    }
    const enabled=Boolean(values?.enabled);
    const button=$({terrain:'terrain'}[id]);
    if(button && button.getAttribute('aria-pressed')!==String(enabled))button.setAttribute('aria-pressed',String(enabled));
    if(id==='terrain'){liveGlobe?.setTerrainEnabled(enabled);void liveGlobe?.setTerrainSource(values?.provider);}
    else if(id==='buildings'){liveGlobe?.setBuildingsProvider(values?.provider);liveGlobe?.setBuildingAppearance(buildingLook(values));liveGlobe?.setBuildingsEnabled(enabled);}
    else if(id==='imagery')liveGlobe?.setImagerySource(values?.provider);
    // The twin does the estimating; the map only asks for a path when the
    // prediction is switched on. Whether the estimator behind it is on is the
    // server's business, and it answers with no path when it is not.
    else if(id==='trajectory_prediction')liveGlobe?.setTrajectoryPrediction(!operationsMap.active&&enabled);
    else if(id==='uam_prediction'){
      uamPredictionControls.update(values);
      for(const panel of [libraryPanel,livePanel]){
        panel.values[id]={...values};
        for(const [name,value] of Object.entries(values??{})){
          const field=panel.body?.querySelector('[name=uam_prediction__'+name+']');
          if(field){if(field.type==='checkbox')field.checked=Boolean(value);else field.value=String(value);}
        }
      }
      liveGlobe?.setUamPrediction(!operationsMap.active&&enabled,values);
    }
    else if(id==='risk_prediction')riskRadar?.setConfig(operationsMap.active?{...values,enabled:false}:values);
  }});
// What each real-time twin model is holding at this instant, so the Live
// Twinning panel says what is actually in the twin rather than only what is
// configured. Filled from every snapshot; a model nothing counts yet answers
// nothing and its group simply says what it is waiting on.
const liveCounts={asset_states:null,traffic_airspace:null,environment:null,
  mission_resources:null,events_alerts:null};
// The Live Twinning panel is the same panel as the Library, pointed at the
// other section: the twin models on one side, what this workspace holds on the
// other. One implementation, so a feed moves between them by being grouped
// differently on the server rather than by being written twice.
// Which model does the estimating and which draws the prediction is chosen in
// a window that shows what each model is for, not from a list of names.
const aiModelLibrary=createPanel(AiModelLibrary,{document,mount:document.body,
  onPick:request=>{if(!livePanel.chooseModel(request))libraryPanel.chooseModel(request);}});
let liveAirspaceCount=null;
const livePanel=createPanel(LiveTwinningPanel,{domainOnly:'uam',api:libraryApi,counts:()=>liveCounts,aiLibrary:aiModelLibrary,
  onDescribed:(_description,values)=>uamPredictionControls.update(values?.uam_prediction),
  onFocusPhysical:id=>{liveGlobe?.select(id);liveGlobe?.focus(true);},
  context:()=>({vertiports:savedVertiportCount,airspace:liveAirspaceCount}),
  isVisible:()=>workPanel.openId==='live',
  notify:(status,message)=>notify(`live:${message}`,status,message),
  onDisplay:(id,values)=>libraryPanel.onDisplay(id,values)});
window.addEventListener('pagehide',()=>livePanel.destroy(),{once:true});
// Who the twin is for: by domain, and within UAM the pilot, the operator, the
// vertiport and the PSU. Each party's own view is mounted here as it is built.
const operationsSession=new OperationsSession();
const operationsFocus=new OperationsFocus({globe:()=>liveGlobe,readDeck:id=>operatingApi.get(id),
  notice:message=>notify('operations-focus','warning',message)});
const PRESSED_ON_THE_MAP={pressed:true};   // one object: a second press on the same vertiport is no new request (panel_instances.js)
let terminalEntry;
async function visitTerminal(id){
  const globe=liveGlobe;
  if(!globe||terminalEntry||globe.terminalWalk?.active)return;
  const en=document.documentElement.lang==='en';
  if(manualFlight.running||deckWalk?.walking||globe.cockpit?.active){
    notify('terminal-walk','warning',en?'Leave manual flight or cockpit view before entering the terminal.':'직접 조종과 조종석 시점을 종료한 뒤 실내에 입장하세요.');
    return;
  }
  const controller=terminalEntry=new AbortController(),leave=()=>controller.abort();
  window.addEventListener('hashchange',leave,{once:true});
  try{
    const {visitOperatingTerminal}=await import('../../solutions/aam/integrated_operations/ui/operations/terminal_visits.js');
    if(!(await visitOperatingTerminal({globe,id,signal:controller.signal,icon:iconNode,translate:interiorText,
      watch:()=>operationsWatch,scenario:()=>scenarioControl,single:()=>planPanel,
      readSchedule:operatingReads.schedule,request:getJSON}))&&!controller.signal.aborted)
      notify('terminal-walk','warning',en?'Terminal not available at this site.':'이 버티포트의 실내 정보를 확인할 수 없습니다.');
  }catch(error){
    if(!controller.signal.aborted)notify('terminal-walk','error',en?'Could not open the terminal.':'실내를 열 수 없습니다.');
  }finally{
    window.removeEventListener('hashchange',leave);
    terminalEntry=null;
  }
}
const vertiportPanel=createPanel(VertiportPanel,{document,carrierFocus:operationsFocus,onFocusAircraft:id=>operationsFocus.aircraft(id),api:{list:operatingApi.list,vertiportSchedule:operatingApi.schedule,
  visitTerminal,showSchedule:id=>operationsWatch?.showSchedule(id),
  // What the day being flown says this deck is doing. It is the server's own
  // answer, so every screen watching the same server sees the same occupancy.
  scenarioVertiport:operatingApi.vertiport},
  selectInView:records=>liveGlobe?.vertiportInView(records),onFocus:(record,{pressed=false}={})=>liveGlobe?.flyToVertiport(record.layout.frame,undefined,{pressed}),
  onOpen:()=>{focusMode.set(false);}});
// The rules the day is flown by, drawn as the decisions they are with the
// numbers they turn on beside them. Each party opens it at its own chart from
// its own screen; the other three stay reachable as tabs, because they are one
// chain - a pad let go earlier is the same change seen from the deck and from
// the service, and separate windows would let them disagree.
const decisionPanel=createPanel(DecisionPanel,{document,api:{
  read:()=>getOperatingJSON('/api/operations/context/decisions'),
  write:values=>sendJSON('PUT','/api/decisions',{values}),
  reset:()=>sendJSON('POST','/api/decisions/reset',{})}});
// One deck, opened from the PSU's list of them: the saved ground layout
// coloured by the day being flown, and the landing queue in the order the
// service actually put it in. The layout comes from the same endpoint the
// vertiport screen reads, so both parties see the same deck.
const psuDeckView=createPanel(DeckDetail,{document,carrierFocus:operationsFocus,
  api:{vertiport:operatingApi.get,occupancy:operatingApi.vertiport},
  onFocus:row=>operationsFocus.aircraft(row.aircraft_id)});
const psuPanel=createPanel(PsuPanel,{document,session:operationsSession,deckView:psuDeckView,
  onDecisions:()=>void decisionPanel.open('psu'),
  onFocus:row=>operationsFocus.aircraft(row.aircraft_id),
  onFocusDeck:id=>void operationsFocus.deck(id),
  api:{environment:()=>operatingEnvironment?.value,
    scenarioVertiports:()=>getOperatingJSON('/api/operations/context/vertiports'),
    vertiportSchedule:operatingApi.schedule},
  onOpen:()=>{focusMode.set(false);}});
// The operator's live queue shares the same snapshot as the deck drawing.
const scenarioDeck=new ScenarioVertiportMonitor({api:operatingApi,document,
  selected:()=>vertiportPanel.selectedId??null,onFocus:row=>operationsFocus.aircraft(row?.aircraft_id)});
vertiportPanel.scenarioDeck=scenarioDeck;
const stakeholderPanel=createPanel(StakeholderPanel,{domainOnly:'uam',document,vertiportPanel,psuPanel,session:operationsSession,
  pilotPanel,onDecisions:role=>void decisionPanel.open(role)});
// A UAM of a replayed day carries a mission as well as a position: which phase
// it is in, which flight, and what the service has told it. The twin's entity
// says none of that, so it is asked for while the aircraft stays selected, and
// it keeps up because a phase changes while the panel is open.
// The card those two write into is built once the renderer is up, inside the
// boot block below. This binding lives out here with them: a `const` in that
// block is not in scope for a module-level function, so reaching for it threw
// and, being called from the render loop, stopped the map.
let selectionPanel=null,selectionWindows=null,aircraftCamera=null,cameraTarget=null;
let missionWatch=null,missionId=null,missionTrack=null,missionDetail=null;
let selectedHoldingBay=null;
let aircraftDashboard=null,detailDrawerOpen=false;
let missionRevision=0,missionPending=null;
function stopMission(){
  if(missionWatch)clearInterval(missionWatch);
  missionRevision++;missionPending=null;
  missionWatch=null;missionId=null;missionTrack=null;missionDetail=null;
  selectedHoldingBay?.clear();
}
// What is on the map for this aircraft, said in the panel so the two never
// disagree. The flown track is always drawn for a selected UAM; the predicted
// path is only there when the operator has that switch on.
function pathsText(){
  if(liveGlobe?.detailId && liveGlobe.detailId!==liveGlobe.selected)return '정보 조회 중, 지도 추적 대상은 별도';
  const parts=[];
  if(missionTrack&&missionTrack.points>1)parts.push(`지나온 항적 ${missionTrack.points}점`);
  if(liveGlobe?.predictUam)parts.push('예상 경로');
  return parts.length?parts.join(', '):'현재 위치만';
}
function paintMission(){
  const selected=liveGlobe?.selected===missionId && missionId?.startsWith('scenario:') && operationsMap.active;
  if (selected && assignedHoldingBay(missionDetail?.state)) {
    selectedHoldingBay??=new HoldingBayLayer(liveGlobe.C,liveGlobe.viewer,{
      read:()=>assignedHoldingBay(missionDetail?.state),
      aircraftPosition:()=>liveGlobe.items.get(missionId)?.position,compact:true,
    });
    selectedHoldingBay.update();
  } else if (selectedHoldingBay?.slot) selectedHoldingBay.clear();
  if(!missionId||!missionDetail){selectionPanel.setMission(null);aircraftDashboard?.setMission(null);return;}
  const stand=missionDetail.state?.vertiport;
  const standPortName=stand&&!missionDetail.state.flight_id&&liveGlobe?.vertiportLayer?.records?.get(stand)?.name;
  const detail=standPortName?{...missionDetail,standPortName}:missionDetail;
  selectionPanel.setMission({...detail,paths:pathsText()});
  aircraftDashboard?.setMission(detail);
}
async function readMission(){
  if(!missionId||missionPending===missionRevision)return;
  const id=missionId,revision=missionRevision;missionPending=revision;
  try{
    if(id.startsWith('physical:')){
      const detail=await getJSON(`/api/live/uam/${encodeURIComponent(id)}`);
      if(id===missionId&&revision===missionRevision){
        const timing=liveGlobe?.entityScene?.samples.physicalTiming?.(id);
        if(timing)detail.display_timing={...timing,age_s:Math.max(0,detail.server_time-timing.observation_time)};
        selectionPanel.setSensors(detail);
      }
      const mission=await operatingApi.aircraft(id);
      if(id===missionId&&revision===missionRevision){missionDetail=mission?.state?mission:null;paintMission();}
      return;
    }
    const detail=await scenarioApi.aircraft(id);
    if(id===missionId&&revision===missionRevision){missionDetail=detail;paintMission();}
  }catch{
    if(id===missionId&&revision===missionRevision){missionDetail=null;paintMission();}
  }finally{if(missionPending===revision)missionPending=null;}
}
function followMission(entity){
  const id=entity?.kind==='uam'?entity.entity_id:null;
  if(id===missionId)return;
  stopMission();
  selectionPanel.setSensors(null);
  selectionPanel.setMission(null);
  if(!id)return;
  missionId=id;
  void readMission();
  missionWatch=setInterval(()=>{if(!mapRested)void readMission();},1500);
  missionWatch?.unref?.();
}
window.addEventListener('pagehide',stopMission,{once:true});
// Holding a role changes what this whole screen is answering as, so it is said
// beside the clock rather than only inside the panel that took the seat.
const roleBadge=new RoleBadge({node:$('role-badge'),session:operationsSession,document});
window.addEventListener('pagehide',()=>{vertiportPanel.destroy();psuPanel.destroy();pilotPanel.destroy();stakeholderPanel.destroy();roleBadge.destroy();operationsSession.destroy();},{once:true});
const readAnalysis=createAnalysisReader(getJSON);
operationsAnalysis=createPanel(OperationsAnalysis,{document,getJSON:readAnalysis,onRecording:selectAnalysisRecording,isSideVisible:()=>workPanel.openId==='analysis',
  onOpen:()=>{focusMode.set(false);},
  onSetup:view=>view==='records'?openRecords():workWindows.open('simulation'),
  onAircraft:id=>{mainWorkspace.minimize();operationsAnalysis.close();operationsFocus.aircraft(id);}});
window.addEventListener('pagehide',()=>operationsAnalysis.destroy(),{once:true});
riskRadar=createPanel(RiskRadar,{document,getJSON,onSettings:openRiskSettings,currentOnly:()=>operationsMap.active});
riskSelection=new RiskRadarSelection(riskRadar);
window.addEventListener('pagehide',()=>riskRadar.destroy(),{once:true});
const predictionPanel=createPanel(PredictionPanel,{document,getJSON,
  onRisk:id=>{openRiskRadar(id);},onRiskSettings:openRiskSettings,
  onOpen:()=>{focusMode.set(false);
    $('mode-prediction').setAttribute('aria-expanded','true');},
  onClose:()=>{$('mode-prediction').setAttribute('aria-expanded','false');$('mode-prediction').focus();},
  onSettings:()=>{const panel=workWindows.open('live').controller.panel;void panel.ready.then(()=>panel.openSettings('ai_models','uam_prediction'));}});
window.addEventListener('pagehide',()=>predictionPanel.destroy(),{once:true});
$('mode-prediction').onclick=()=>{if(operationsMap.active)return;if(activeDomain==='uam')predictionPanel.open();else if(activeDomain==='satellite')satelliteWorkspace.open('prediction');};

const SECTIONS={analysis:{label:'운항정보 분석',render:body=>operationsAnalysis.render(body)},
  live:{label:'Live Twinning',render:body=>livePanel.render(body)},
  simulation:{label:'Simulation',render:body=>simulationPanel.render(body)},
  library:{label:'Library',render:body=>libraryPanel.render(body)},
  stakeholders:{label:'Stakeholders',render:body=>stakeholderPanel.render(body)}};
// Leaving the Simulation section lets go of whatever its tab held on the map.
// Leaving Stakeholders stops the two watchers it started; nothing polls for a
// section that is not on screen.
const launchedWindows=installWindowLaunchers({document,workspace:windowWorkspace,mainWorkspace,focusMode,
 sources:{scenarioControl,predictionPanel,operationsAnalysis,pilotPanel,vertiportPanel,psuPanel,decisionPanel,psuDeckView,demandSummary,aiModelLibrary,riskRadar,
 libraryPanel,livePanel,simulationPanel,routePanel,planPanel,demandPanel,stakeholderPanel},
 onOperationsPanel:selectOperationsPanel,
 onSimulationActive:(simulation,plan)=>{
   simulationPanel=simulation;
   if(!plan||planPanel===plan)return;
   if(plan.displayedPlan){
     planPanel=plan;liveGlobe?.showFlightPlan(plan.plan);syncReplayDisplay(plan,plan.plan);
   }else if(!planPanel.plan&&!planPanel.building){
     planPanel=plan;
     void plan.setReplayVisible(!acceptsSchedule());
   }
 },
 onPlan:(owner,plan)=>{if(plan){planPanel=owner;liveGlobe?.showFlightPlan(plan);}else if(planPanel===owner){liveGlobe?.showFlightPlan(null);replayPresentation?.update(null);}
   if(planPanel===owner)syncReplayDisplay(owner,plan);},
 onFollow:(owner,sample,options)=>{if(planPanel!==owner)return;if(sample)liveGlobe?.followFlight(sample,options);else liveGlobe?.releaseFlight();},
 onSample:(plan,sample)=>{if(planPanel!==plan)return;liveGlobe?.moveFlight(sample);replayPresentation?.update({plan:plan.plan,run:plan.run,sample});}});
workWindows=launchedWindows.work;
function toggleWorkTool(id){
  if(operationsWatch){operationsWatch.toggle(id);return;}
  if(id==='live'&&operationsMap.active)return;
  focusMode.set(false);
  if(operationsMap.active&&mainWorkspace.active?.kind===`work-${id}`){mainWorkspace.minimize();return;}
  if(activeDomain==='uam')workWindows.open(id);
  else if(activeDomain==='satellite'&&id!=='environment')satelliteWorkspace.open(id);
}
for(const id of ['environment','simulation','stakeholders','analysis','library','live'])$('mode-'+id).onclick=()=>toggleWorkTool(id);
$('drawer-close').onclick=()=>workPanel.close();
window.addEventListener('pagehide',()=>launchedWindows.destroy(),{once:true});

document.addEventListener('keydown',event=>{
  if(event.key!=='Escape'||event.defaultPrevented||mapRested||document.querySelector('dialog[open]'))return;
  // The placement tools are what Escape closes first, then the pick itself;
  // the panel stays open through both. On the route tab its card, then its
  // adding mode, then the selection go first.
  if(workWindows?.escape()||simulationPanel.escape())event.preventDefault();
  else if(simulationPanel.toolsOpen){simulationPanel.resumeTools();event.preventDefault();}
  else if(simulationPanel.picking){simulationPanel.cancelPick();event.preventDefault();}
});
const operationsMap=new OperationsMapTools({document,menu:uamMenu,aircraftMenu:entityMenus.aircraft,
  baseLayers:$('map-visibility'),prediction:uamPredictionControls.root});
// How large the map's own names are drawn. It applies to whatever map exists,
// including one created after the setting was read, because the layers keep the
// scale and every label they build later uses it.
let labelScale=1;
const mapLabelSetting=labelSizeSetting({document,apply:scale=>{labelScale=scale;liveGlobe?.setLabelScale(scale);}});
const displayQuality=displayQualitySetting({document,applyLabels:percent=>mapLabelSetting.recommend(percent)});
const performanceControls=performanceSettings({profile:performanceProfile});
// What a person chooses first stays in sight: the look of the scene and one quality choice.
// The budgets behind them are folded under 세부 설정.
flightWeather=flightWeatherSetting({document,presets:SCENE_WEATHER,validate:departureSample,conditions:skyConditions,
  onMotion:moving=>liveGlobe?.sceneAtmosphere?.setMotion(moving),
  onChange:()=>{if(planPanel?.prepared&&!planPanel.building)planPanel.invalidatePrepared();}});
const mapSceneChoices={style:SCENE_STYLES,time:SCENE_TIMES,weather:SCENE_WEATHER,season:SCENE_SEASONS,quality:QUALITY_CHOICES};
const sceneLookControl=sceneLookSetting({document,extension:flightWeather,choices:mapSceneChoices,
  normalize:sceneLook,defaults:DEFAULT_SCENE_LOOK});
// What the map has to set, in the one settings window (view_settings_window.js): how the scene is drawn sits with the
// other graphics settings, not with the weather (scene_look_settings.js parts), and what is set once is folded away.
const lookRow=sceneLookControl.row,graphicsPart=sceneLookControl.parts.graphics;
const mapSettings=offerViewSettings(document,{
  environment:lookRow,
  graphics:[graphicsPart,...cityRows.rows],
  details:[$('display-storage-note'),mapLabelSetting.row,providerRows.terrain.row,providerRows.imagery.row,providerRows.buildings.row],
  opened:()=>$('settings').setAttribute('aria-expanded','true'),closed:()=>$('settings').setAttribute('aria-expanded','false')});
const settingsHome=mapSettings.groups.environment;
const mapWeather=weatherDialog({document,control:sceneLookControl,home:settingsHome});
// 계획 비행 is set up on a page of its own: the same window, without the conditions of the next departures of a day.
const planWeather=weatherDialog({document,control:sceneLookControl,home:settingsHome});
planWeather.dialog.dataset.rows='look';
const weatherButton=document.createElement('button');
weatherButton.id='ops-weather';
weatherButton.dataset.mapControl='weather';
weatherButton.type='button';
weatherButton.className='adt-btn adt-btn--quiet adt-btn--s scene-trigger';
weatherButton.setAttribute('aria-label','날씨와 시간');
weatherButton.setAttribute('aria-haspopup','dialog');
weatherButton.title='날씨와 시간';
const weatherWord=document.createElement('span');
weatherWord.textContent='날씨';
weatherButton.append(iconNode(document,'sun',{size:16}),weatherWord);
weatherButton.onclick=()=>operationsWatch?operationsWatch.openWeather():mapWeather.open();
// The card of wind and weather over a flight on the map, in the corner it has in a flight room: the wind the flight
// flies in (flight_weather.js air) and the sky it is drawn with. 실시간 모니터링 has both in its timeline.
const weatherCard=weatherReadout(document,()=>mapWeather.open());
weatherCard.button.id='flight-weather-card';weatherCard.button.hidden=true;document.body.append(weatherCard.button);
function paintWeatherCard(){
  const wind=operationsWatch||!operationsMap.active?null:flightWeather.air(),node=weatherCard.button;
  if(node.hidden===Boolean(wind))node.hidden=!wind;
  if(!wind)return;
  const look=sceneLookControl.value,language=document.documentElement.lang==='en'?'en':'ko',{time,weather}=mapSceneChoices;
  const sky=[time[look.time],weather[look.weather]].map(item=>interiorText(item.label)).join(', ');
  weatherCard.update(wind,skyReadout(look,sky,language),language==='en'?'Wind of the flight':'비행에 작용하는 바람',language);
}
sceneLookControl.watch(paintWeatherCard);
const weatherCardInterval=setInterval(()=>{if(!mapRested)paintWeatherCard();},1000);
window.addEventListener('pagehide',()=>clearInterval(weatherCardInterval),{once:true});
// The whole-earth map has its own sky and ground: of these it keeps the sound and the screen's motion.
for(const row of [lookRow,graphicsPart,...cityRows.rows,mapLabelSetting.row,...Object.values(providerRows).map(row=>row.row)])row.dataset.domainOnly='uam';
$('settings').onclick=()=>openViewSettings();
function showOnlyOperationTool(surface,keep=null){
  operationsWatch?.hide();
  if(surface!=='map'&&uamMenu.isOpen)uamMenu.open(false);
  if(surface!=='main')mainWorkspace.minimize({focus:false});
  // Replacing information about a flight must preserve its map selection.
  for(const view of selectionWindows?.windows.values()??[]){
    if(view.root!==keep?.node)view.close({notify:false});
  }
  for(const entry of [...windowWorkspace.entries.values()]){
    if(entry!==keep&&entry.open)windowWorkspace.close(entry);
  }
}
// Light or dark is a browser-local presentation choice; it never reaches the server.
const paintThemeToggle=()=>{const light=currentTheme()==='light',label=light?'어두운 화면으로':'밝은 화면으로';
  $('theme-toggle').setAttribute('aria-pressed',String(light));$('theme-toggle').setAttribute('aria-label',label);$('theme-toggle').title=label;};
$('theme-toggle').onclick=()=>{toggleTheme();paintThemeToggle();};
document.addEventListener('aerodt-theme',paintThemeToggle);paintThemeToggle();
try {
  await loadCesium();
  const {CockpitView}=await cockpitSeat;report('library','3D 지도 준비 중…');
  // The page shows the engine and provider credits once, in #map-credits. The
  // inspection widget renders a local model only, so its duplicate goes to a sink.
  selectionPanel=new SelectionPanel(globalThis.Cesium,{creditContainer:$('preview-credits'),
    isPrimaryModelPreparing:id=>{
      const item=liveGlobe?.items.get(id),layer=item&&liveGlobe.entityScene.layers[item.entity.kind];
      return Boolean(item&&!item.failed&&layer?.visible!==false&&layer?.showModels!==false
        &&liveGlobe.entityScene.assets.has(item.assetId)&&(item.loading||!item.model||item.model.ready===false));
    },
    isNavigating:()=>Boolean(document.hidden||liveGlobe?.entryActive||liveGlobe?.transitioning||liveGlobe?.approach||liveGlobe?.renderBudget?.moving)});
  // Read-only deck details share the operator panel's authoritative data.
  const reducedMotion=window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const destinationLoading=new DestinationLoading({document,host:$('clock')});
  const editorLocationHint=new EditorLocationHint({document,
    lookup:async(point,signal)=>(await routeApi.place(point.latitude,point.longitude,{signal})).name,
    loadCities:()=>loadCityBoundaries({signal:startupController.signal})});
  window.addEventListener('pagehide',()=>editorLocationHint.destroy(),{once:true});
  const globe=new LiveGlobe(globalThis.Cesium,'globe',{reducedMotion,onHover:(entity,pointer,airspace)=>selectionPanel.hover(entity,pointer,airspace),opening:browserDisplay.opening,
    loadFlightTrack:id=>operationsWatch?operationsWatch.track(id):defaultFlightTrack(id),
    loadTrajectory:id=>operationsWatch?null:defaultTrajectory(id),
    onEditorPointer:(point,pointer)=>editorLocationHint.update(point,pointer),
    // Clicking the planned aircraft says which flight it is and where it is in it.
    // Clicking the aircraft reads like clicking any other: the card opens, the
    // camera flies to it, and it stays followed until the panel lets go.
    onFlightPick:(flight,pointer,{detailsOnly=false}={})=>{replayPresentation?.pick();if(!detailsOnly&&!globe.cockpit?.active){globe.flyToFlight(flight?.sample);planPanel.setFollowing(true);}},
    onDestinationPreparation:state=>scheduleCover?.active
      ? scheduleCover.destination(state) : destinationLoading.update(state),
    creditContainer:$('map-credits'),onWarning:warning,onPlaceLabels:status=>{
    const labels={loading:'연결 중',ready:'표시 활성',off:'숨김',partial:'일부 타일 지연 — 토글로 재시도',error:'연결 실패 — 토글로 재시도'};
    $('place-status').textContent=`지역명: ${labels[status] || status}`;
    $('place-names').title=`지역명: ${labels[status] || status}`;
    if(status==='error' || status==='partial')notify('place-names',status,'지역명 수신 지연, 지역명 버튼 껐다 켜면 재요청');
  },onTerrain:status=>{
    const labels={loading:'지형 연결 중',streaming:'현재 영역 정밀 지형 로딩',ready:liveGlobe?.activeTerrainSource==='conditioned_dem'?'보정 DEM 사용, 범위 밖 Cesium':liveGlobe?.activeTerrainSource==='local_dem'?'로컬 DEM 우선, 범위 밖 Cesium':'World Terrain',error:'지형 연결 지연/실패',unavailable:'지형 인증 설정 필요'};
    updateReadout($('terrain-status'),`지형: ${labels[status] || status}`);
    if(status==='error' || status==='unavailable')notify('terrain',status,labels[status]);
    else if(status==='ready' && notices.states.has('terrain'))notify('terrain','ready','지형 연결 복구');
  },onBuildings:(status,provider='osm')=>{
    const labels={off:'숨김',distant:'궤도와 2D 시점에서는 숨김',terrain:'지형 준비 대기',ready:provider==='vworld_hybrid'?'혼합 건물 (가까운 실사 + 먼 일반)':provider==='vworld_3d'?'브이월드 정밀 3D 표시':provider==='vworld'?'브이월드 건물 표시':'OSM 건물 표시',loading:'연결 중',waiting:'연결 대기',outside:'국내에서만 표시',error:'연결 지연/실패, 잠시 후 재시도',unavailable:provider.startsWith('vworld')?'브이월드 인증 설정 필요':'인증 설정 필요'};
    updateReadout($('building-status'),`3D 건물: ${labels[status] || status}`);
    if(status==='error' || status==='unavailable')notify('buildings',status,`3D 건물 ${labels[status]}`);
    else if(status==='ready' && notices.states.has('buildings'))notify('buildings','ready','3D 건물 연결 복구');
  },onView:view=>viewReporter.report(view),onTerrainFlat:flat=>{
    updateReadout($('terrain-status'),flat?'지형: 꺼짐 (평면 지표, 건물 숨김)':`지형: ${liveGlobe?.activeTerrainSource==='conditioned_dem'?'보정 DEM 사용, 범위 밖 Cesium':liveGlobe?.activeTerrainSource==='local_dem'?'로컬 DEM 우선, 범위 밖 Cesium':'World Terrain'}`);
    $('terrain').title=flat?'지형 기복(DEM) 켜기':'지형 기복(DEM) 표시 — 끄면 평면 지표, 건물도 함께 숨김';
  },onTrajectory:path=>{if(!replayPresentation?.selected)selectionPanel.setTrajectory(globe.detailId && globe.detailId!==globe.selected?null:path);},
  // The track layer answers later than the mission poll, so the line that says
  // what is on the map is repainted when it does.
  onFlightTrack:summary=>{missionTrack=summary;paintMission();},onMode:mode=>{
    const map=mode==='2d';
    $('scene-mode').setAttribute('aria-pressed',String(map));
    $('scene-mode').setAttribute('aria-label',map?'3D 지구 보기':'2D 지도 보기');
    for(const id of ['north','top'])$(id).disabled=map;
  },onSelect:(entity,{reopen=false,selected=false}={})=>{
    if(replayPresentation?.selected){if(!reopen&&!selected)return;replayPresentation.deselect();}
    // A click brings up the summary strip along the bottom. The inspection
    // drawer with every field opens from the strip's '상세', and stays open
    // across snapshots once it has been asked for; a deselect closes both.
    aircraftDashboard.show(entity);
    if(!entity||detailDrawerOpen)selectionPanel.show(entity);
    if(!entity)detailDrawerOpen=false;
    // A window of the card is asked for, never assumed: the strip's '창' and a
    // right-click open one; a plain click leaves the map to the strip.
    if(entity&&reopen)selectionWindows?.open(entity);riskSelection.map(entity,{reopen,selected});
    // The camera is opened by its own button, not by picking an aircraft. Once
    // it is open it follows the selection; a deselect closes it as before.
    cameraTarget=entity;$('camera-live').hidden=!AircraftCameraPanel.supports(entity);
    $('radar-live').hidden=!RADAR_KINDS.includes(entity?.kind);
    aircraftCamera?.select(entity,{selected:(reopen||selected)&&Boolean(aircraftCamera.isOpen)});
    if(reopen&&!operationsMap.active){
      // A right-click asks for everything: the drawer opens beside the strip.
      detailDrawerOpen=true;selectionPanel.show(entity);
      selectionPanel.setCollapsed(false);
      selectionPanel.setTrajectory(globe.detailId && globe.detailId!==globe.selected?null:globe.trajectory?.path??null);
    }
    updateAttribute($('track'),'aria-pressed',replayPresentation?.selected?planPanel.following:globe.detailsTracked());
    followMission(entity);
  }});
  // The summary strip. Its buttons are the drawer's own buttons, pressed for
  // it, so both do exactly the same thing for the same aircraft.
  aircraftDashboard=new AircraftDashboard({document,supportsCamera:entity=>AircraftCameraPanel.supports(entity),
    fleetSummary:()=>operationsMap.active&&!replayPresentation?.selected&&!singleFlightBar?.shown,
    onFleet:entity=>{
      if(!fleetBar)return;
      if(!entity){fleetBar.hide();return;}
      fleetBar.show({fleet:true,name:entity.aircraft_id||entity.name?.split(/ · |, /)[0]||entity.entity_id});
      return fleetBar.menu;
    },
    cockpitReady:()=>!$('cockpit-view').disabled,following:()=>globe.detailsTracked(),
    // 자유 시점 or 진행 방향 고정, where the map's view controls offer it (UAM aircraft and the flight being flown).
    followStyle:entity=>entity?.kind==='uam'||replayPresentation?.selected?globe.followStyle:null,
    viewsInBar:()=>Boolean(singleFlightBar?.shown||fleetBar?.shown),
    groundAt:entity=>groundAt(entity?.longitude_deg,entity?.latitude_deg),
    // The aircraft of the day that is flown from here, as its own flight has it.
    flownByHand:entity=>manualFlight.running&&(manualFlight.twin?String(entity?.entity_id).endsWith(manualFlight.twin)
      :Boolean(entity)&&replayPresentation?.entity?.entity_id===entity.entity_id)?manualFlight.displayed:null,
    actions:{
      // Choosing how to follow also follows (chase_follow.js); the choice is kept in this browser.
      followStyle:style=>mapViews.actions.chase(style),
      view:id=>mapViews.actions.view(id),
      expand:entity=>{
        if(operationsMap.active){selectionWindows?.open(entity);return;}
        detailDrawerOpen=true;selectionPanel.show(entity);selectionPanel.setCollapsed(false);
        selectionPanel.setTrajectory(globe.detailId && globe.detailId!==globe.selected?null:globe.trajectory?.path??null);paintMission();},
      window:entity=>selectionWindows?.open(entity),
      focus:()=>$('focus').click(),follow:()=>$('track').click(),cockpit:()=>$('cockpit-view').click(),
      // These two act on the aircraft the strip is showing rather than pressing
      // the drawer's buttons for it: the drawer's camera button works from its
      // own last selection, which a replayed flight never becomes.
      camera:entity=>{if(AircraftCameraPanel.supports(entity))aircraftCamera?.select(entity,{selected:true});},
      radar:entity=>openRiskRadar(entity?.entity_id),
      close:()=>{if(replayPresentation?.selected)replayPresentation.deselect();else globe.select(null);},
    }});
  window.addEventListener('pagehide',()=>aircraftDashboard.destroy(),{once:true});
  window.addEventListener('pagehide',()=>{selectionPanel.destroy();globe.destroy();},{once:true});
  liveGlobe=globe;
  globe.vertiportLayer?.keepNamesClear?.(()=>overTheMap(document,globe.viewer.canvas));
  // Canvas captions are outside the text-node translator. A language switch
  // can finish loading its phrasebook after a second switch or a page exit.
  const refreshAircraftWords=()=>{
    const language=interiorLanguageState();
    Promise.resolve(language?.ready).then(()=>{
      if(liveGlobe===globe){globe.setAircraftStatusWords(interiorText);globe.setVertiportWords(interiorText);}
    });
  };
  document.addEventListener(LANGUAGE_EVENT,refreshAircraftWords);
  window.addEventListener('pagehide',()=>document.removeEventListener(LANGUAGE_EVENT,refreshAircraftWords),{once:true});
  refreshAircraftWords();
  aircraftCamera=new AircraftCameraPanel({document,workspace:windowWorkspace,globe,Camera:AirframeCamera,intruders,perception});
  window.addEventListener('pagehide',()=>aircraftCamera.destroy(),{once:true});
  deckWalk=new DeckWalk({globe,window,
    readGround:()=>manualFlight.sample?.ground_handling??null,
    readSample:()=>manualFlight.sample,
    readDecks:()=>globe.vertiportLayer?.walkWorld?.()??globe.vertiportLayer?.contactDecks?.()??[],
    onBoard:()=>manualFlight.ground('crew_in'),
    showTerminal:(id,on)=>globe.vertiportLayer?.showTerminal?.(id,on)??false,
    readLife:async id=>{const answer=await fetch(`/api/simulation/scenario/vertiports/${encodeURIComponent(id)}`,
      {cache:'no-store'});return answer.ok?answer.json():null;},
    showLife:(id,board,waiting)=>globe.vertiportLayer?.showTerminalLife?.(id,board,waiting)??0,
    notify:message=>notify('deck-walk','ready',message)});
  globe.onFoot=()=>deckWalk.walking||Boolean(globe.terminalWalk?.active);
  globe.cockpit=new CockpitView({weather:{validate:departureSample,station:lookStation,presets:SCENE_WEATHER},setPanelState:applyPanelState,onViewChange:()=>manualFlight.panel.focusControls(),globe,Camera:CockpitCamera,Cadence:FrameCadence,Throttle:CockpitThrottle,Stick:CockpitStick,screenCorners,screenTransform,readMission:id=>id===missionId?missionDetail:null,readClock:id=>id?.startsWith('scenario:')?scenarioControl.status:null,readControls:()=>manualFlight.readControls(),readManual:()=>({sample:manualFlight.sample,plan:manualFlight.plan}),readPsu:()=>manualFlight.readPsu(),onPsu:kind=>manualFlight.requestPsu(kind),onControl:(action,value)=>manualFlight.control(action,value),onGround:action=>action==='crew_in'?deckWalk.board():manualFlight.ground(action)});
  $('selection').dataset.workspaceSource='true';
  selectionWindows=new SelectionWindows({document,singleton:true,C:globalThis.Cesium,template:$('selection'),workspace:windowWorkspace,
    onDismiss:id=>{
      if(globe.selected===id)globe.select(null);
      else if(globe.detailId===id){globe.detailId=null;globe.refreshDetails();}
      if(replayPresentation?.selected&&replayPresentation.entity?.entity_id===id)replayPresentation.deselect();
    },
    onFocus:id=>operationsFocus.aircraft(id),onFollow:id=>{globe.select(id);globe.focus(true);},
    onCockpit:id=>{if(replayPresentation?.entity?.entity_id===id)globe.cockpit.requestEntry(performance.now(),{single:true});else{globe.select(id);globe.cockpit.requestEntry();}},
    // The window's own camera button: the same camera, for the aircraft the
    // window is about. Its entity is the map's copy when it has one, and the
    // selection's otherwise (a replayed flight is not among the map's items).
    supportsCamera:entity=>AircraftCameraPanel.supports(entity),
    onRadar:id=>openRiskRadar(id),
    onCamera:id=>{const entity=globe.items?.get(id)?.entity??(cameraTarget?.entity_id===id?cameraTarget:null);if(AircraftCameraPanel.supports(entity))aircraftCamera?.select(entity,{selected:true});},
    getMission:async entity=>{const id=entity.entity_id;const mission=await operatingApi.aircraft(id);const sensors=id.startsWith('physical:')?await getJSON(`/api/live/uam/${encodeURIComponent(id)}`):null;return {mission,sensors};}});
  window.addEventListener('pagehide',()=>selectionWindows.destroy(),{once:true});
  replayPresentation=new ReplayPresentation({getJSON,nameOf:plan=>flownName(plan,planPanel.run),
    postJSON:async(url,body,{signal})=>{
      const response=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.any([signal,AbortSignal.timeout(12000)])});
      if(!response.ok)throw new Error(`HTTP ${response.status}`);return response.json();
    },
    onDetails:(entity,state,{reopen=false}={})=>{
      aircraftCamera?.observeReplay(entity);
      // Replay pick/start is a selection, not a request for a detail window.
      if(reopen){
        detailDrawerOpen=false;selectionPanel.show(null);
        for(const view of [...(selectionWindows?.windows.values()??[])])view.close({notify:false});
        followMission(null);
      }
      aircraftDashboard?.show(entity);if(!entity||detailDrawerOpen)selectionPanel.show(entity);if(!entity)detailDrawerOpen=false;
      if(reopen&&aircraftCamera?.isOpen)aircraftCamera.select(entity,{reopen:true});
      if(entity&&state){
        selectionPanel.text('selected-source',state.sample.manual?'수동 비행 (FastPhysics)':'비행 기록 재생');
        selectionPanel.text('selected-mode',state.sample.mode??'');
        selectionPanel.text('model-disclaimer',`기록 재생 ${state.sample.time_s.toFixed(1)}초 / 배터리 ${(state.sample.battery_pct??0).toFixed(1)}% / 탑승 ${state.sample.passengers??0}명`);
        selectionPanel.setTrajectory(replayPresentation.prediction);
      }
    },
    onSnapshot:(snapshot,path)=>{if(!operationsMap.active)predictionPanel.setReplay(snapshot,path);if(snapshot)selectionWindows?.observe(snapshot);},
    onPrediction:path=>{if(!replayTrajectory)return;if(path)void replayTrajectory.show(replayPresentation.entity);else replayTrajectory.clear();},
    onError:()=>notify('single-prediction','warning','비행 예측 없음, 서버와 AI 모델 상태 확인 필요')});
  replayTrajectory=new TrajectoryLayer(globe.C,globe.viewer,{
    load:()=>Promise.resolve(replayPresentation.prediction),supports:()=>Boolean(globe.predictUam),
    anchor:()=>{const e=replayPresentation.entity;return e?{time:e.state_time,position:e.position_ecef_m,epoch:replayPresentation.epoch,continuity_id:0,phase:e.flight_phase,clockRate:replayPresentation.state?.sample?.manual?1:planPanel.speed}:null;},
    onSummary:path=>{if(replayPresentation.selected)selectionPanel.setTrajectory(path);}});
  const removeReplayFrame=globe.viewer.scene.preRender.addEventListener(()=>replayTrajectory.follow());
  const replayPoll=setInterval(()=>{if(activeDomain!=='uam'||document.hidden||mapRested)return;
    // Manual inference follows received native samples, never interpolated render time.
    if(!globe.flightLayer.sample?.manual)replayPresentation.update({plan:planPanel.plan,run:planPanel.run,sample:globe.flightLayer.sample});
    if(operationsMap.active)return;
    replayTrajectory.setComparisonVisibility(globe.uamPredictionSettings);
    void replayPresentation.refresh(globe.predictUam,globe.uamPredictionSettings);
  },500);
  window.addEventListener('pagehide',()=>{clearInterval(replayPoll);removeReplayFrame();replayPresentation.destroy();replayTrajectory.destroy();},{once:true});
  let entitySound=null;
  window.addEventListener('pagehide',()=>void entitySound?.destroy(),{once:true});
  globe.onSoundCue=(kind,detail)=>soundCue(kind,detail);
  globe.onVertiportPick=id=>{void vertiportPanel.showInfo(id,PRESSED_ON_THE_MAP);};globe.onVertiportPlaced=(id,info)=>simulationPanel.groundPlaced(id,info);
  // A deck that moved took its host building out from under one route and put
  // it under another: the building reports are about a city that has gone.
  globe.onClearedGround=()=>routePanel.dropConflicts();
  const applySun=enabled=>{
    globe.setSunEnabled(enabled);$('sunlight').setAttribute('aria-pressed',String(enabled));
    $('sunlight').title=enabled?'실시간 태양 조명 켜짐 — 클릭하면 전체 밝기':'실시간 태양 조명 꺼짐 — 지구 전체 은은한 밝기';
  };
  const applyPlaces=enabled=>{
    $('place-names').setAttribute('aria-pressed',String(enabled));void globe.setPlaceNamesEnabled(enabled);
  };
  applySun(browserDisplay.toggle('sunlight',false));
  applyPlaces(viewSettings.value.marks.places);
  displayQuality.attach(globe.displayResolution);
  // The sky, light and air follow the stored look, at the grade this display was given.
  // The look is the UAM map's: the whole-earth domain has its own space look (space_scene.js).
  const sceneTier=()=>settleGrade('auto',globe.displayResolution);
  // One 화질 choice decides the whole picture (scene_look.js QUALITY_GRADES): the display's resolution mode, what the
  // layers may draw and keep and the buildings' detail follow it here; the sky's own detail follows it in the look.
  let gradedFor=null;
  const applyGrade=quality=>{
    if(quality===gradedFor)return;
    gradedFor=quality;
    const grade=qualityGrade(quality);
    displayQuality.setMode(grade.display);
    performanceControls.choose(grade.preset);
    if(grade.buildings!==buildingDetail){
      buildingDetail=grade.buildings;
      const values=libraryPanel.values?.buildings;
      if(values)globe.setBuildingAppearance(buildingLook(values));
    }
  };
  // The button of the window says what is chosen, as the button of a flight room does.
  let weatherNamed='';
  const nameWeather=look=>{
    const words='날씨와 시간'+(look.style==='classic'?'':': '+lookWords(look,mapSceneChoices));
    if(words===weatherNamed)return;
    weatherNamed=weatherButton.title=words;weatherButton.setAttribute('aria-label',words);
  };
  // While the monitoring page opens: the look of the hour, until the page itself has one (operations_watch.js).
  let hourLook=null;
  const applySceneLook=look=>{
    look=operationsWatch?.look??hourLook?.(look)??look;
    applyGrade(look.quality);
    nameWeather(look);
    const drawn=activeDomain==='satellite'?{...look,style:'space'}:look;
    globe.setSceneLook(drawn,sceneTier());
    // The Han and the lakes under a UAM flight are given a water's surface; it needs the look's sky.
    globe.setTerrainWater(activeDomain==='uam'&&drawn.style==='realistic');
    // The sun switch belongs to the plain look; a time of day, or the real sun of the
    // space look, replaces it.
    // The operations map gives the look back while the page closes, after the settings have left it.
    if($('sunlight'))$('sunlight').hidden=drawn.style!=='classic';
  };
  sceneLookControl.attach(applySceneLook);
  if(globe.displayResolution){
    const shown=globe.displayResolution.onChange;
    globe.displayResolution.onChange=(profile,result)=>{shown?.(profile,result);applySceneLook(sceneLookControl.value);};
  }
  performanceControls.attach(options=>globe.setPerformanceOptions(options));
  const mapCovered=()=>!$('studio-shell').hidden||($('home').open&&$('home').dataset.phase!=='leaving');
  const probe = window.aerodtFrameProbe;
  if (probe) {
    globe.entityScene.onModelPrepared=(elapsed,failed)=>{
      if (!mapRested && !mapCovered()) probe.model(elapsed,failed);
    };
    const off = globe.viewer.scene.postRender.addEventListener(()=>{
      // The covered map can still render while its studio is opening.
      // Do not replace the flight camera's counters with those frames.
      if (mapRested || globe.releasing || mapCovered()) return;
      const samples = globe.entityScene?.samples;
      const name = document.body.dataset.workspaceMode === 'operations'
        ? (samples?.playback ? 'fleet' : 'map') : 'other';
      const buildings=globe.buildingProvider==='osm' ? globe.buildings : globe.vworld3d;
      probe.view(name,globe.viewer,buildings?.tileset,globe.entityScene,globe.pendingTiles);
      probe.frame(name,globe.frameInfo?.raw,samples?.playback?.time,samples?.clockRate,
        globe.viewer.canvas,globe.displayResolution?.mode,globe.pendingTiles,globe.frameInfo?.shown,false,
        globe.performanceOptions?.preset);
    });
    window.addEventListener('pagehide',e=>{if(!e.persisted)off();},{once:false});
  }
  globe.setUamDisplay({...uamMenu.state,all:false});globe.setLabelScale(labelScale);
  for(const [kind,menu] of Object.entries(entityMenus))globe.setEntityDisplay(kind,{...menu.state,all:false});
  // The stored map choices reach the map before anyone opens the Library.
  // Domain-owned requests and sound are deferred until explicit selection.
  // Explicit opt-in handle for browser verification tools; available from map creation.
  if(new URLSearchParams(location.search).has('diagnostics')){
    globalThis.aerodtDiagnostics={globe,samples:globe.entityScene.samples,timing:globe.timing};
    // Explicit, read-only DOM evidence for initial model loading investigations.
    const readout=document.createElement('pre');readout.id='model-diagnostics';
    readout.style.cssText='position:fixed;bottom:50px;right:8px;z-index:99999;max-width:600px;max-height:230px;overflow:auto;background:#081520;color:#fff;font-size:10px';
    document.body.append(readout);
    const diagnosticTimer=setInterval(()=>{
      const s=globe.entityScene;
      updateReadout(readout,JSON.stringify({count:s.items.size,stats:s.stats,disowned:[...(s.disowned||[])],
        height:globe.viewer.camera.positionCartographic.height,
        layers:Object.fromEntries(Object.entries(s.layers).map(([k,v])=>[k,{visible:v.visible,models:v.models.show,labels:v.labels.show}])),
        items:[...s.items.values()].filter(i=>i.entity.kind==='uam').slice(0,5).map(i=>({id:i.entity.entity_id,lod:i.lod,failed:i.failed,loading:i.loading,model:!!i.model,ready:i.model?.ready,show:i.model?.show,attached:i.modelAttached,pixels:i.pixels,distance:i.distance,projection:i.projection}))},null,2));
    },1000);
    window.addEventListener('pagehide',()=>clearInterval(diagnosticTimer),{once:true});
    // What each frame did on this computer, saved as a file (frame_capture.js): sixty seconds from a press, or up to
    // a second press. Loaded only here.
    void import('/visualization/frame_capture.js').then(({FrameCapture})=>{
      const frames=globalThis.aerodtDiagnostics.frames=new FrameCapture(globe);
      const button=document.createElement('button');button.type='button';button.id='frame-capture';button.textContent='프레임 기록 60초';
      button.style.cssText='position:fixed;bottom:290px;right:8px;z-index:99999;font-size:11px';
      button.addEventListener('click',()=>{
        if(frames.active){frames.stop();return;}
        button.textContent='프레임 기록 중 (누르면 저장)';void frames.start(60).then(()=>{button.textContent='프레임 기록 60초';});
      });
      document.body.append(button);
    });
  }
  globe.viewer.scene.renderError.addEventListener((_scene,error)=>{warning(`렌더링 중단: ${error.message}`);bootFinished=true;phases.fail('globe',error.message);loadingScreen.fail('지구 렌더링 실패',phases.percent);});
  loadingScreen.setStatus('지도 영상 불러오는 중…');
  await globe.imagery();
  if(globe.imageryStatus==='ready')report('imagery','지형 데이터 준비 중');
  loadingScreen.setStatus('서버 연결과 3D 모델 확인 중…');
  let lastReceived=0,sourceKey='';
  function textIfChanged(element,value){if(element.textContent!==value)element.textContent=value;}
  // The stream carries the domain on screen and nothing else (communication/web/live_presence.py):
  // before one is chosen only the clock and the source status come down it.
  const liveUrl=domain=>workspaceUrl(new URL(`${location.protocol==='https:'?'wss:':'ws:'}//${location.host}/ws/live?scope=${encodeURIComponent(domain||'none')}`)).href;
  const client=new WorkerTrackingClient({url:liveUrl(null),
    onStatus:connectionStatus,
    onSnapshot:received=>{
      if(operationsWatch){lastReceived=Date.now();return;}
      if (probe && !mapRested && !mapCovered()) probe.packet();
      // Anything the operator has deliberately put in front of a camera joins
      // the snapshot here, before it fans out. The map, the camera's own scene
      // and the risk panel then see one object by the route every other
      // aircraft takes, rather than three descriptions of it.
      const snapshot=scopeSnapshot(activeDomain==='uam'?perception.inject(intruders.inject(received)):received,activeDomain);
      if(activeDomain==='uam'){
        if(!operationsMap.active){predictionPanel.observe(snapshot);livePanel.observe(snapshot);}
        riskRadar.observe(snapshot);workWindows?.observe(snapshot);
      }
      if(activeDomain==='satellite')satelliteWorkspace.observe(snapshot);
      selectionWindows?.observe(snapshot);
      lastReceived=Date.now();globe.replace(snapshot);
      if(transportStatus==='stale')connectionStatus('ready','상태 수신 복구');
      let satellites=0,aircraft=0,fixture=false;
      for(const e of snapshot.entities){if(e.kind==='satellite')satellites++;else if(e.kind==='aircraft')aircraft++;if(e.provenance==='fixture')fixture=true;}
      entityMenus.aircraft.setCount(`수신 항공기 ${aircraft.toLocaleString()}대`);
      // The server sends a whole-Earth view a fixed share of the sky (satellite_detail.py);
      // say so rather than let the share pass for the catalogue.
      const skyDetail=snapshot.detail?.satellite;
      entityMenus.satellite.setCount(skyDetail&&skyDetail.total>skyDetail.shown
        ?`위성 ${satellites.toLocaleString()}개 표시, 전체 ${skyDetail.total.toLocaleString()}개`
        :`수신 위성 ${satellites.toLocaleString()}개`);
      if($('data-mode').hidden===fixture)$('data-mode').hidden=!fixture;
      if(fixture)notify('data-mode','fixture','TEST / NOT LIVE — 시험 데이터 표시');
      else if(notices.states.has('data-mode'))notify('data-mode','normal','시험 데이터 표시 해제');
      // The same numbers, told to the twin models that hold them.
      if(activeDomain==='uam'&&!operationsMap.active){
        liveCounts.asset_states=`항공기 ${aircraft.toLocaleString()}, 위성 ${satellites.toLocaleString()}, UAM ${livePanel.telemetry.counts.uam}`;
        livePanel.refreshCounts();
      }
      const stamp=$('snapshot-time'),last='마지막 상태: '+formatUtcClock(snapshot.state_time*1000);
      updateReadout(stamp,last);
      const nextSourceKey=JSON.stringify(snapshot.sources);
      if(sourceKey!==nextSourceKey){sourceKey=nextSourceKey;
        $('sources').replaceChildren(...snapshot.sources.map(source=>{
          const span=document.createElement('span');
          const statusText={ready:'수신 중',cached:'저장 데이터 사용',disabled:'외부 요청 꺼짐',error:'연결 실패',stale:'수신 지연'}[source.status] || source.status;
          span.textContent=`${source.id}: ${statusText}`;span.title=source.message || '';span.className=source.status==='ready'?'':'source-bad';
          notify(`source:${source.id}`,source.status,`${source.id}: ${statusText}`);return span;
        }));
      }
    }});
  window.addEventListener('pagehide',()=>client.stop(),{once:true});
  const results=await startupResources.data;
  if(startupController.signal.aborted)throw new Error('화면 준비 취소');
  if(results[0].status==='fulfilled' && results[0].value.schema_version===1 && Array.isArray(results[0].value.assets)){
    globe.setAssets(results[0].value);selectionPanel.setAssets(results[0].value);
    // Cockpit profiles load only after UAM selection.
    libraryPanel.setModels({...results[0].value,assets:results[0].value.assets.filter(a=>a.kind!=='satellite')});
    satelliteWorkspace.setAssets(results[0].value);
    planPanel.setAssets(results[0].value);workWindows?.setAssets(results[0].value);selectionWindows?.setAssets(results[0].value);
    report('assets','3D 모델 목록 준비 완료');
  } else {phases.fail('assets','시각 자산 수신 실패');warning('3D 자산 목록 수신 실패, 지도와 위치 표시로 시작');
    // Say so on the shelf too, so the Library offers a retry instead of sitting
    // on "loading" for the rest of the session.
    libraryPanel.setModels(null);}
  if(results[1].status==='fulfilled' && validateSnapshot(results[1].value)){
    client.accept(results[1].value);report('snapshot','서버 상태 수신');
  } else {phases.fail('snapshot','초기 상태 수신 실패');warning('제한 모드: 초기 상태 수신 실패, 지구만 준비, 연결 재시도 중');}
  // Warm the hidden shared globe only before its first use. A standalone
  // studio owns its renderer and calibration, and a covered phone map
  // releases its tiles when it rests. Do not charge either to the home page.
  const ensureSharedMap=firstMapView(async()=>{
    if(!deferGlobe)loadingScreen.setStatus('지도 그리는 중…');
    // Handheld browsers compile each program as it is first drawn.
    if(!handheld()&&!window.aerodtSoftware)await globe.warmUpShaders();
    if(startupController.signal.aborted)throw new Error('화면 준비 취소');
    if(!window.aerodtSoftware){
      if(!deferGlobe)loadingScreen.setStatus('화면 품질 최적화 중');
      await displayQuality.calibrate({signal:startupController.signal});
    }
    if(startupController.signal.aborted)throw new Error('화면 준비 취소');
    if(!deferGlobe)report('display','이 PC의 화면 해상도 맞춤 완료');
    // Calibration may resize the buffer. Check that final view under its
    // cover. AAM opening from home has its own check with the fleet below.
    if(deferGlobe&&operationsMap.active)return;
    await globe.waitForInitialView({signal:startupController.signal,onStatus:(message,state)=>{
      if(deferGlobe)return;
      if(state.terrain==='ready')phases.complete('terrain');
      loadingScreen.setStatus(message);
    }});
    if(!deferGlobe)report('globe','첫 화면 준비 완료');
  });
  try{
    if(!deferGlobe)await ensureSharedMap();
  }catch(error){
    if(startupController.signal.aborted||requiresSharedGlobe(parseRoute(location.hash)))throw error;
    phases.fail('globe',error.message);
    warning(error.message);
  }
  bootFinished=true;
  // The home screen and the studios cover the whole map. While one is up and nothing is
  // being prepared behind it, the map is not drawn, its live stream is held and the UAM
  // polling and sound behind it wait (shell/map_rest.js). Taking the cover away wakes it.
  const mapRest=new MapRest({apply:rested=>{
    mapRested=rested;markWorkspace(document,rested);
    operationsWatch?.setResting(rested);
    if(rested)probe?.idle({mapOnly:true});
    globe.setResting(rested);client.setPaused(document.hidden||rested);
    if(!rested)lastReceived=Date.now();
    watchWhileVisible();entitySound?.setResting?.(rested);
  }});
  const coverWatch=new MutationObserver(()=>{
    const covered=mapCovered();
    if(covered)mainWorkspace.finishMapAction(false);
    mapRest.setCovered(covered);
  });
  coverWatch.observe($('home'),{attributes:true,attributeFilter:['open','data-phase']});
  coverWatch.observe($('studio-shell'),{attributes:true,attributeFilter:['hidden']});
  window.addEventListener('pagehide',()=>{coverWatch.disconnect();mapRest.destroy();},{once:true});
  const domainReveal=$('domain-reveal');let domainRevealTimer=null;
  const coverDomain=()=>{clearTimeout(domainRevealTimer);domainRevealTimer=null;domainReveal.hidden=false;domainReveal.dataset.phase='covered';};
  const hideDomainReveal=()=>{clearTimeout(domainRevealTimer);domainRevealTimer=null;domainReveal.dataset.phase='idle';domainReveal.hidden=true;};
  const revealDomain=()=>{
    if(reducedMotion){hideDomainReveal();return;}
    requestAnimationFrame(()=>{domainReveal.dataset.phase='revealing';
      domainRevealTimer=setTimeout(hideDomainReveal,1050);});
  };
  window.addEventListener('pagehide',()=>clearTimeout(domainRevealTimer),{once:true});
  let uamEntry=null;
  window.addEventListener('pagehide',()=>uamEntry?.reveal(),{once:true});
  // The satellite map's 시각화 tool: the 위성 layers and the scene (sun, clouds, city
  // lights, place names, stars), the scene choice shared with every satellite page.
  let spaceSettings=null;
  window.addEventListener('pagehide',()=>spaceSettings?.destroy(),{once:true});
  const activateDomain=async id=>{
    // The map is drawn behind the cover while the domain is prepared; another domain's
    // studios are let go, not kept waiting (shell/map_rest.js, shell/studio_shell.js).
    const releaseMap=mapRest.hold();
    try{
    studioShell.releaseOtherDomains(id);
    coverDomain();
    try{await ensureSharedMap();}
    catch(error){hideDomainReveal();throw error;}
    activeDomain=id;document.body.dataset.domain=id;
    if(id==='uam'&&results[0].status==='fulfilled'){
      globe.entityScene.prepareFlightAssets(loadCockpitProfiles(results[0].value,
        url=>getJSON(url,{signal:startupController.signal,timeoutMs:2500})));
    }
    if(id!=='uam')closeScheduleReview(document);
    client.setUrl(liveUrl(id));
    const uam=id==='uam',profile=DOMAINS[id];
    $('reset').setAttribute('aria-label',uam?'서울 기본 시야':'지구 전체 시야');
    $('reset').title=uam?'서울 기본 시야':'지구 전체 시야';
    for(const node of document.querySelectorAll('[data-domain-only]'))node.hidden=node.dataset.domainOnly!==id;
    if(operationsMap.active)$('layer-aircraft').hidden=true;
    // Rail labels and the badge come from the chosen solution (applySolution).
    globe.setUamDisplay({...uamMenu.state,all:uam&&uamMenu.state.all!==false});
    applySceneLook(sceneLookControl.value);
    globe.setScenarioPassengers(uam&&uamMenu.state.all&&uamMenu.state.passengers);
    for(const [kind,menu] of Object.entries(entityMenus)){
      const visible=profile.kinds.includes(kind)&&menu.state.all&&!(operationsMap.active&&kind==='aircraft');
      globe.setEntityDisplay(kind,{...menu.state,all:visible});
    }
    watchWhileVisible();
    await libraryPanel.sync();
    if(uam){
      // What only the page knows about the moment: how fast the day is being run, whether the
      // pilot is out on the deck on foot, and the door of the aircraft being flown by hand
      // (any other's is heard as it is drawn).
      const soundMoment=()=>{
        const sample=sceneSoundSample(globe);
        if(!sample)return sample;
        const day=operationsWatch?.status()??(scenarioControl.isOpen?scenarioControl.status:null);
        sample.timeScale=day?.state==='playing'?Number(day.speed)||1:day?.state==='paused'?0:1;
        const pose=deckWalk?.walking?deckWalk.camera?.pose:null;
        sample.walk=pose?{latitude:pose.latitude,longitude:pose.longitude}:null;
        sample.door=manualFlight.sample?.ground_handling?.door_state??null;
        return sample;
      };
      entitySound??=new EntitySoundControls({audio:new SelectedEntityAudio(),readSample:soundMoment,settings:soundSettings});
      if(!operationsMap.active)void livePanel.sync();
      if(!operationsMap.active)void simulationPanel.refresh().then(()=>routePanel.refresh());
      // Coming back to UAM draws the airspace only when its switch says so.
      try{if($('airspace').getAttribute('aria-pressed')==='true')void airspace.on();}catch{}
      if(operationsMap.active)return;
      uamEntry=prepareDomainEntry(beforeReveal=>globe.entry({reducedMotion,prepare:true,beforeReveal}));
      void uamEntry.flight.catch(error=>notify('domain-entry','error',`서울 진입 실패: ${error.message}`));
      await uamEntry.ready;
    }else{
      globe.setAirspaceEnabled(false);globe.setBuildingsEnabled(false);
      globe.setTrajectoryPrediction(false);globe.setUamPrediction(false);
      if(id!=='drone'){
        spaceSettings??=new SatelliteMapTools({document,menu:entityMenus.satellite,globe,placeNames:$('place-names')});
        earthView(globe);
      }
    }
    }finally{releaseMap();}
  };
  // Home replaces the old domain chooser: a solution is chosen, its domain is
  // entered once, and the rail shows that solution's stages. Switching between
  // solutions of the same domain only changes the rail; switching domain
  // reloads the page, as changing domain always has.
  let entered=false;
  // The workspace sidebar (shell/app_sidebar.js) and the map workspace it returns to after a studio.
  let appSidebar=null,mapContext=null;
  const plannedPages=new PlannedPages({document,workspace:mainWorkspace});
  window.addEventListener('pagehide',()=>plannedPages.destroy(),{once:true});
  const stageRail=new StageRail({document,list:document.querySelector('#rail .rail-nav'),
    onHome:()=>{soundCue('trn.leave');home.show();listAddress();},
    onPlanned:(item,stage,solution)=>{focusMode.set(false);plannedPages.open(item,stage,solution);}});
  const stopWatch=()=>{
    if(!operationsWatch)return;
    const previous=operationsWatch;
    operationsWatch=null;
    fleetBar?.hide();
    previous.destroy();
    stageRail.showTools(OPERATIONS_TOOLS);
    syncReplayDisplay(planPanel,planPanel.displayedPlan);
    paintClock();
  };
  const setOperationsTools=active=>{
    if(!active)stopWatch();
    if(operationsMap.active===active)return;
    operationsMap.setActive(active);
    if(active){
      $('layer-uam').dataset.mapControl='display';
      $('layers').append(weatherButton);
      document.body.append(mapWeather.dialog);
    }else{
      if(mapWeather.dialog.open)mapWeather.dialog.close();
      delete $('layer-uam').dataset.mapControl;
      weatherButton.remove();
      mapWeather.dialog.remove();
    }
    if(!active)closeScheduleReview(document);
    globe.operationsView=active;
    if(active&&detailDrawerOpen){detailDrawerOpen=false;selectionPanel.show(null);}
    if(!active){$('camera-height').hidden=true;$('camera-height').open=false;}
    if(!active)selectedHoldingBay?.clear();
    globe.setManualCameraInertia(!active);
    mainWorkspace.beforeReveal=active?()=>showOnlyOperationTool('main'):null;
    mainWorkspace.reopenPrevious=!active;
    windowWorkspace.beforeRaise=active?entry=>{
      const planningSummary=entry.kind==='demand'&&mainWorkspace.active?.kind==='work-simulation';
      showOnlyOperationTool(planningSummary?'main':'window',entry);
    }:null;
    if(active){
      stageRail.showTools(OPERATIONS_TOOLS);
      for(const row of workWindows.rows)if(row.kind==='live')row.entry.onClose();
      for(const entry of [...windowWorkspace.entries.values()])
        if(['prediction','ai-library'].includes(entry.kind))windowWorkspace.close(entry);
      globe.setTrajectoryPrediction(false);globe.setUamPrediction(false);
      globe.setEntityDisplay('aircraft',{...entityMenus.aircraft.state,all:false});
      riskRadar.setConfig({enabled:false});replayTrajectory.clear();
    }else{
      stageRail.restore();
      if(activeDomain==='uam'){globe.setEntityDisplay('aircraft',entityMenus.aircraft.state);void livePanel.sync();}
    }
  };
  const applySolution=(solution,item,panel)=>{
    document.body.dataset.solution=solution.id;
    if(!item){setOperationsTools(false);stageRail.apply(solution);}
    const badge=$('domain-badge');badge.hidden=false;
    if(operationsMap.active){
      const label=document.createElement('span');label.textContent=workspaceLabel(home.language,solution,item,panel);
      badge.replaceChildren(iconNode(document,'home',{size:17}),label);
    }else badge.textContent=`${DOMAINS[solution.domain]?.label??solution.domain} ${solution.label} ▾`;
    badge.title=home.language==='en'?'Back to tasks':'작업 목록으로';badge.setAttribute('aria-label',badge.title);
    writeRoute({view:'workspace',domain:solution.domain,solution:solution.id,item:item?.id,panel});
    // The map workspace carries the sidebar; its rail's tools show under the workspace's row.
    mapContext={surface:'map',solution,item:item??null,panel:panel??null};
    // The flight itself has no row in the side bar: the page it was opened from stands for it there.
    if(item?.opens==='operations_flight')mapContext.as=modeItems(solution).find(entry=>entry.opens===flightCameFrom)??null;
    if(!studioShell?.isOpen)appSidebar?.show(mapContext);
  };
  // The map's window holds several tasks. The flight on the map has a name and an address of its own.
  const panelPlace={single:['flight_map','flight']};
  followPanel=panel=>{
    if(!mapContext||operationsWatch)return;
    const [id,itemId]=panelPlace[panel]??['design_analysis','operations'],solution=home.find('uam',id);
    const item=modeItems(solution).find(entry=>entry.id===itemId),shown=panelPlace[panel]?null:panel;
    if(!item||mapContext.item===item&&mapContext.panel===shown)return;
    if(studioShell?.isOpen)mapContext={surface:'map',solution,item,panel:shown};
    else applySolution(solution,item,shown??undefined);
  };
  const revealWorkspace=domain=>{
    if(entered)return;entered=true;
    // The main map finishes its prepared camera entry after the chooser leaves.
    // The map is heard arriving with the flight the viewer sees (the covered one before it is silent).
    if(domain==='uam'&&uamEntry)soundCue('trn.enter',{variant:'long'});
    if(domain==='uam'){hideDomainReveal();uamEntry?.reveal();}else revealDomain();
  };
  // The design tools use the studio shell. Integrated Operations opens the shared map.
  const opensSimulation=item=>['operations','operations_watch','operations_flight'].includes(item.opens);
  const opensDroneStudio=item=>item.opens==='drone_flight'||item.opens==='drone_conventional';
  const operationsLoading=$('operations-loading');
  const covers=new WorkspaceLoading(operationsLoading);
  prepareMultiView=async enter=>{
    const language=home.language, en=language==='en';
    const cover=covers.open('operations',{language,schedule:true,
      title:en?'Multiple flights':'다수 비행',label:en?'Checking the timetable…':'운항 시간표 확인 중…'});
    scheduleCover=cover;
    const release=mapRest.hold();
    try{
      destinationLoading.update({phase:'ready'});
      cover.mapStage('setup');
      const opened=await enter();
      if(!opened || !cover.active || !scenarioControl.isOpen)return opened;
      const {scenario_id,aircraft,flights}=scenarioControl.status;
      const current=()=>cover.active && activeDomain==='uam' && scenarioControl.isOpen
        && scenarioControl.status?.scenario_id===scenario_id;
      cover.mapStage('routes');
      if(Number.isFinite(aircraft)&&Number.isFinite(flights)){
        const total=flights.toLocaleString(en?'en-US':'ko-KR');
        cover.detail(en?`${aircraft} aircraft, ${total} flights`:`기체 ${aircraft}대, 비행 ${total}편`);
      }
      try{
        await globe.waitForInitialView({signal:startupController.signal,isCurrent:current,
          includeFleet:true,scenarioEntry:true,expectAircraft:aircraft>0,follow:true,
          timeoutMs:20000,stableMs:240,onStatus:(_,state)=>{
            const models=['arriving','awaiting','preparing'].includes(state.pending);
            cover.mapStage(models?'routes':'map',state);
          }});
        cover.mapStage('ready');
      }catch(error){
        // The server already owns this plan. A delayed tile must never ask
        // the operator to publish it a second time or start playback.
        if(current()&&!startupController.signal.aborted)
          notify('scenario','warning',error.name==='TimeoutError'?'지도와 기체를 계속 불러오는 중입니다.':error.message);
      }
      return opened;
    }finally{
      scheduleCover=null;
      cover.close();
      release();
    }
  };
  const approach=operationsLoading.querySelector('.workspace-approach');
  for(const symbol of ['drone','plane'])approach.append(iconNode(document,symbol,{size:62,className:symbol+'-loading-mark'}));
  let highFidelityCover;
  // From its card on home, the mark carries on as the loading mark (shell/mode_loading_entry.js).
  const loadingEntry=new ModeLoadingEntry({document,window,directory:$('home'),loading:operationsLoading});
  window.addEventListener('pagehide',()=>loadingEntry.destroy(),{once:true});
  // Each page's code by what it opens. The studios are made from these, and a domain's loading
  // screen loads them ahead (shell/domain_loading.js): the same addresses, fetched once.
  const pageModules={
    flight_plan:()=>import('../../solutions/aam/integrated_operations/ui/planning/plan_page.js'),
    flight_records:()=>import('../../solutions/aam/integrated_operations/ui/planning/records_page.js'),
    operations_watch:()=>import('../../solutions/aam/integrated_operations/ui/integrated_operations/operations_watch.js'),
    vertiport:()=>import('../../solutions/aam/integrated_operations/ui/vertiport_studio/vertiport_studio.js'),
    routes:()=>import('../../solutions/aam/integrated_operations/ui/route_studio/route_studio.js'),
    infrastructure:()=>import('../../solutions/aam/integrated_operations/ui/comm_studio/comm_studio.js'),
    psu:()=>import('../../solutions/aam/integrated_operations/ui/psu_lab/psu_lab.js'),
    link_test:()=>import('../../solutions/aam/integrated_operations/ui/live_twinning/link_test_studio.js'),
    vehicle_monitor:()=>import('../../solutions/aam/integrated_operations/ui/live_twinning/vehicle_monitor_studio.js'),
    operational_twin:()=>import('../../solutions/aam/integrated_operations/ui/operational_twin/operational_twin_studio.js'),
    landing_assist:()=>import('../../solutions/aam/integrated_operations/ui/landing_assist/landing_assist_studio.js'),
    orbit_design:()=>import('../../solutions/satellite/orbit_design/ui/orbit_design_studio.js'),
    sdc_operations:()=>import('../../solutions/satellite/verification/ui/sdc/operations/sdc_operations_studio.js'),
    sdc_hybrid:()=>import('../../solutions/satellite/verification/ui/sdc/operations/sdc_operations_studio.js'),
    sdc_sync:()=>import('../../solutions/satellite/verification/ui/sdc/sync/sdc_sync_studio.js'),
    isdc_concept:()=>import('../../solutions/satellite/verification/ui/isdc_concept/concept_sheet_studio.js'),
    odt_scenario:()=>import('../../solutions/satellite/verification/ui/odt/scenario/odt_scenario_studio.js'),
    drone_flight:()=>import('../../solutions/aam/flight_simulation/ui/drone_studio.js'),
    drone_reality_view:()=>import('../../solutions/aam/flight_simulation/ui/reality_view/studio.js'),
    vehicle_vdt:()=>import('../../solutions/aam/aircraft_analysis/ui/vehicle_vdt/flight_sim_studio.js'),
    drone_conventional:()=>import('../../solutions/aam/flight_simulation/ui/drone_studio.js'),
    flight_lab:()=>import('../../solutions/aam/aircraft_analysis/ui/studio.js'),
    flight_design:()=>import('../../solutions/aam/aircraft_design/ui/designer.js'),
    // Library: every 3D model this installation keeps, on a lit stage (user request 2026-11-25).
    model_gallery:()=>import('../../solutions/cinema/studio/ui/model_gallery_studio.js')
  };
  // The aircraft a planned flight is made for, own designs included.
  const planAircraft=async(signal,options=planApi.options())=>{
    const {plannedAircraft}=await import('../../solutions/aam/integrated_operations/ui/planning/single_flight_aircraft.js');
    return plannedAircraft(await options,home.language);
  };
  const studioShell=new StudioShell({document,root:$('studio-shell'),directory:$('home'),
    pages:{
      // 계획 비행 is set up on a page and flown on the map; what it recorded is read on a page and played on the map.
      flight_plan:(host,item,initialModel)=>pageModules.flight_plan()
      .then(({PlanPage})=>new PlanPage({document,window,host,language:home.language,
        choice:initialModel,busy:dayOpen,onReturn:returnToDay,
        service:{aircraft:planAircraft,options:()=>planApi.options(),
          preview:request=>sendJSON('POST','/api/simulation/plans/preview',request),network:()=>routeApi.network(),
          scene:{words:()=>interiorText(lookWords(sceneLookControl.value,mapSceneChoices)),watch:sceneLookControl.watch,
            open(){document.body.append(planWeather.dialog);planWeather.open();}}},
        onStart:(request,aircraft)=>startPlannedFlight(request,{aircraft})}).start()),
      flight_records:host=>pageModules.flight_records()
      .then(({RecordsPage})=>new RecordsPage({document,window,host,language:home.language,busy:dayOpen,onReturn:returnToDay,
        service:{runs:signal=>planApi.runs(signal),states:id=>planApi.states(id),options:()=>planApi.options(),place:interiorText},
        onReplay:(run,shown)=>startReplay(run,shown),onPlan:()=>openFlightPage('flight_plan')}).start()),
      vertiport:host=>pageModules.vertiport()
      .then(({VertiportStudio})=>new VertiportStudio({document,window,host}).start()),
      routes:host=>pageModules.routes()
      .then(({RouteStudio})=>new RouteStudio({document,window,host}).start()),
      infrastructure:host=>pageModules.infrastructure()
      .then(({CommStudio})=>new CommStudio({document,window,host}).start()),
      psu:host=>pageModules.psu()
      .then(({PsuLab})=>new PsuLab({document,window,host}).start()),
      link_test:host=>pageModules.link_test()
      .then(({LinkTestStudio})=>new LinkTestStudio({document,window,host}).start()),
      vehicle_monitor:host=>pageModules.vehicle_monitor()
      .then(({VehicleMonitorStudio})=>new VehicleMonitorStudio({document,window,host}).start()),
      operational_twin:host=>pageModules.operational_twin()
      .then(({OperationalTwinStudio})=>new OperationalTwinStudio({document,window,host}).start()),
      // OperationalTwin's landing assist: cabin display, training, verification (ADR 20261123_uam_landing_assist).
      landing_assist:host=>pageModules.landing_assist()
      .then(({LandingAssistStudio})=>new LandingAssistStudio({document,window,host}).start()),
      // Satellite domain: the SDC verification environment (ADR 20261119_sdc_verification_twin).
      orbit_design:host=>pageModules.orbit_design()
      .then(({OrbitDesignStudio})=>new OrbitDesignStudio({document,window,host}).start()),
      sdc_operations:host=>pageModules.sdc_operations()
      .then(({SdcOperationsStudio})=>new SdcOperationsStudio({document,window,host}).start()),
      sdc_hybrid:host=>pageModules.sdc_hybrid()
      .then(({SdcOperationsStudio})=>new SdcOperationsStudio({document,window,host,hybrid:true}).start()),
      sdc_sync:host=>pageModules.sdc_sync()
      .then(({SdcSyncStudio})=>new SdcSyncStudio({document,window,host}).start()),
      isdc_concept:host=>pageModules.isdc_concept()
      .then(({ConceptSheetStudio})=>new ConceptSheetStudio({document,window,host}).start()),
      odt_scenario:host=>pageModules.odt_scenario()
      .then(({OdtScenarioStudio})=>new OdtScenarioStudio({document,window,host}).start()),
      drone_flight:(host,item,initialModel)=>pageModules.drone_flight()
      .then(({DroneStudio})=>new DroneStudio({document,window,host,switchLaunch:selectDroneLaunch,switchPlace:selectDronePlace,initialModel}).start()),
      drone_reality_view:host=>pageModules.drone_reality_view()
      .then(({RealityViewStudio})=>new RealityViewStudio(host).start()),
      // VehicleTwin's flight simulation: by hand off the Jamsil deck, or a flight test flown by itself. Its flight
      // opens behind the same full-screen loading as the map modes (DESIGN.md "로딩과 움직임").
      vehicle_vdt:host=>pageModules.vehicle_vdt()
      .then(({FlightSimStudio})=>new FlightSimStudio({document,window,host,
        loading:{
          show(text,{model,modelUrl,portrait,cancel,visual}={}){
            if(operationsLoading.open)return;
            const language=home.language;
            highFidelityCover=covers.open('vdt',{language,detail:model,modelUrl,portrait,cancel,visual,
              title:language==='en'?'Flight simulation':'비행 시뮬레이션',
              label:language==='en'?'Checking aircraft setup…':'기체 설정 확인 중…'});
          },
          say(text,share,ready){
            highFidelityCover?.flightProgress(share,ready);
          },
          hide(){highFidelityCover?.close();highFidelityCover=null;}},
        openFlight:async(flightHost,prepared,onConfigure)=>{
          const {DroneStudio}=await pageModules.drone_flight();
          return new DroneStudio({document,window,host:flightHost,family:'vdt',prepared,onConfigure}).start();
        }}).start()),
      drone_conventional:(host,item,initialModel)=>pageModules.drone_conventional()
      .then(({DroneStudio})=>new DroneStudio({document,window,host,family:'conventional',switchLaunch:selectDroneLaunch,initialModel}).start()),
      flight_lab:host=>pageModules.flight_lab()
      .then(({FlightLab})=>new FlightLab({document,window,host,language:home.language}).start()),
      flight_design:host=>pageModules.flight_design()
      .then(({FlightDesigner})=>new FlightDesigner({document,window,host,language:home.language}).start()),
      // Cinema reads the same vertiport list as the flight planner. Opening it never starts a flight.
      model_gallery:(host,item)=>pageModules.model_gallery()
      .then(({ModelGalleryStudio})=>new ModelGalleryStudio({document,window,host,groups:item?.groups,handheld:handheld(),
        listDesigns:()=>getJSON('/api/v1/flight-lab/designs'),
        listPorts:simulationApi.list,flightOptions:planApi.options,
        previewPlan:body=>sendJSON('POST','/api/simulation/plans/preview',body)}).start())},
    // A phone or tablet browser closes a page that holds several studios' scenes at once: there, only the one in hand stays.
    keep:handheld()?HANDHELD.keptStudios:Infinity,
    onBack:(solution,item)=>goAbove(solution,item),
    // A studio carries the sidebar; leaving it hands the sidebar back to the map workspace, if one is open.
    onOpen:(solution,item,panel)=>appSidebar?.show({surface:'studio',solution,item,panel}),
    onSelect:(solution,item)=>writeAddress(solution,item),
    onClose:()=>{
      if(entered&&mapContext){addressBelow();appSidebar?.show(mapContext);}
      else appSidebar?.hide();
    }});
  window.addEventListener('pagehide',()=>studioShell.destroy(),{once:true});
  const writeAddress=(solution,item,panel)=>writeRoute({view:'workspace',domain:solution.domain,solution:solution.id,item:item.id,panel});
  // The pages above the pages: the three cards of AAM, the ring at another card, the list of a part. 연구실 has no
  // address of its own, its list stands at the one of the cards.
  const goCards=(domain='aam')=>{home.show();domains.show({domain});};
  // The address says the page in front: a list or the cards over a page that stays open have their own, and closed
  // again the page under them has its address back.
  const listAddress=()=>writeRoute({view:'home',domain:home.domain==='flight_lab'?'aam':home.domain});
  const addressBelow=()=>{
    const {solution,item,panel}=studioShell.isOpen?{...studioShell.visit,solution:studioShell.solution,item:studioShell.item}:mapContext??{};
    if(solution)writeRoute({view:'workspace',domain:solution.domain,solution:solution.id,item:item?.id,panel});
  };
  const goList=(field,{pick,modeId,solution}={})=>{
    domains.hide();home.showTasks(field,modeId,solution,pick);
    listAddress();
  };
  const goAbove=(solution,item)=>{
    const part=partOf(solution,item)??home.domain;
    if(part==='flight_design'||part==='cinema')goCards(part);
    else goList(part,{modeId:item?.id,solution});
  };
  const openDroneStudio=async(solution,item,initialModel)=>{
    if(item.opens==='drone_flight'&&!initialModel)initialModel=wantedDesign(window,'drone');
    if(operationsLoading.open)return;
    initialModel??=await lastFlight('free',item.opens);
    const language=home.language;
    const back=()=>{studioShell.close();goAbove(solution,item);};
    const cover=covers.open('drone',{language,modelUrl:initialModel?.modelUrl,detail:initialModel?.name,
      runway:item.opens==='drone_conventional',
      title:workspaceLabel(language,solution,item),cancel:back,
      label:language==='en'?'Loading the aircraft and terrain…':'기체와 지형 불러오는 중…'});
    if(initialModel?.preview)cover.preview(initialModel.preview);
    // A design saved since this room was opened is not on its list: the room is made anew with it.
    const id=initialModel?.modelId??initialModel,kept=studioShell.opened.get(item.opens)?.studio;
    if(id&&kept&&!kept.config?.models.some(model=>model.id===id))studioShell.letGo(item.opens);
    try{
      const studio=await studioShell.open(solution,item,{initialModel});
      if(!cover.active)return;
      if(!studio)throw new Error('Flight page unavailable');
      // A flight room kept from an earlier visit stands at the place it was left at: it is moved to the one asked for.
      if(initialModel?.site&&studio.selectSite){
        await studio.selectSite(initialModel.site);
        if(!cover.active)return;
      }
      if(initialModel){
        const {exterior}=initialModel;
        const selected=()=>studio.modelId===id&&(!exterior||studio.model.exterior===exterior);
        if(!selected())studio.selectModel(id,exterior);
        if(!selected())throw Object.assign(new Error('Aircraft unavailable'),{
          uiHint:language==='en'?'Could not select that aircraft. Go back to Flight simulation to choose another.':
            '기체 변경 실패, 비행 시뮬레이션에서 다시 선택'});
      }
      cover.detail([studio.label(studio.model),studio.label(studio.config.site)].filter(Boolean).join(', '));
      cover.preview(studio.model?.preview_url,studio.model?.model_url);
      await studio.prepare((share,ready)=>cover.flightProgress(share,ready));
      if(!cover.active)return;
    }catch(error){
      if(!cover.active)return;
      const hint=studioShell.failure?.hint || error?.uiHint || (language==='en'
        ?'The flight scene could not load. Check your connection and try again.'
        :'비행 장면 불러오기 실패, 연결 확인 후 다시 시도');
      studioShell.close();
      cover.fail(hint,()=>openDroneStudio(solution,item,initialModel));
      return;
    }
    cover.close();
    studioShell.title?.focus?.({preventScroll:true});
  };
  // A directory shortcut opens an editor or read-only report, never a run.
  // Select the requested view before mounting to avoid a spare options request.
  const openOperationsPanel=(panel,{ride=false}={})=>{
    selectOperationsPanel(panel);
    const row=panel==='analysis'?workWindows.open('analysis'):
      panel==='multi'?workWindows.open('simulation'):null;
    if(ride)row?.controller?.plan?.demandPanel?.showRide(Boolean(scenarioControl.isOpen));
    else focusPanel(row);
    return row;
  };
  const focusPanel=row=>row?.body.querySelector('[aria-pressed="true"]')?.focus?.({preventScroll:true});
  // The steps of 설계 and the rooms of 연구실 (shell/design_rooms.js).
  const openDesignRoom=async(solution,item,{covered=false,aircraft}={})=>{
    writeAddress(solution,item);
    const Designer=item.opens==='flight_design'&&!holdsItself(item.id)
      ?await pageModules.flight_design().then(module=>module.FlightDesigner,()=>null):null;
    const room=roomFor(item,Designer);
    return studioShell.open(solution,room.item,{covered,owner:room.item.opens==='flight_lab'?'uam/flight_lab':undefined,
      onReady:studio=>void showRoom(studio,{...room,aircraft})});
  };
  // A flight room opened without the shelf (its address, a reload) takes the last choice: the same aircraft, gear, place
  // and nickname the shelf shows.
  const lastFlight=async(way,opens)=>{
    try{
      const {loadFlightChoices}=await import('../../solutions/aam/flight_simulation/ui/flight_choices.js');
      return (await loadFlightChoices(directoryTasks(home.catalog??await requestSolutions(),'drone',home.language),home.language))?.opening(way,opens)??null;
    }catch{return null;}
  };
  // The shared map made ready behind a cover that stands already: entered the first time, woken on a later visit. One
  // preparation runs at a time; whoever asks while it runs waits for the same one. `hear(stage, state)` is told how
  // far it is. What was on screen before stays there until the caller shows the map.
  let mapOpening=null,hearMap=()=>{};
  // The first view of the map has half a minute before a room says that it does not come. A flight that was started waits
  // longer: with a cold browser on a slow computer it stands there after more than that, and its cover has the way back.
  const readyMap=(domain,hear=()=>{},firstViewMs=30000)=>{
    hearMap=hear;
    return mapOpening??=(async()=>{
      const release=mapRest.hold();
      try{
        setOperationsTools(true);stopWatch();focusMode.set(false);showOnlyOperationTool();
        if(!entered){
          globe.reset(true);
          await activateDomain(domain);
        }
        hearMap('routes');
        if(!await operatingEnvironment.refresh())throw new Error(home.words.environmentError);
        hearMap('map');
        if(!entered){
          if(operatingEnvironment.prepareEditors(simulationPanel,routePanel))countSavedPorts(simulationPanel.records);
          else void simulationPanel.refresh().then(()=>routePanel.refresh());
          await globe.waitForInitialView({signal:startupController.signal,stableMs:200,includeFleet:true,timeoutMs:firstViewMs,onStatus:(_,state)=>hearMap('map',state)});
        // A returning operator may be following a flight. Keep that camera running.
        }else await globe.waitForActiveView({signal:startupController.signal,includeFleet:true,onStatus:(_,state)=>hearMap('map',state)});
      }finally{mapOpening=null;release();}
    })();
  };
  // A day of many aircraft stays as it is while one aircraft is set up, and the way back to it is one press.
  const dayOpen=()=>Boolean(scenarioControl.isOpen);
  const returnToDay=()=>{
    const solution=home.find('uam','design_analysis'),item=modeItems(solution).find(entry=>entry.id==='operations');
    if(item)void openMode(solution,item,undefined,'multi');
  };
  // The page above: a record goes back to its list, a planned flight to 비행 시뮬레이션.
  leaveFlight=()=>{
    if(!entered||studioShell.isOpen||operationsLoading.open||mapContext?.solution.id!=='flight_map')return;
    if(flightCameFrom==='flight_records')void openFlightPage(flightCameFrom);
    else{soundCue('trn.leave');goList('drone');}
  };
  openRecords=()=>void openFlightPage('flight_records');
  const openFlightPage=opens=>{
    const solution=home.find('uam','flight_map'),item=modeItems(solution).find(entry=>entry.opens===opens&&entry.state==='ready');
    return item?openMode(solution,item):goList('drone');
  };
  const openMode=async(solution,item,initialModel,panel,covered=false)=>{
    const part=partOf(solution,item);
    if(researchTask(solution,item)&&!researchOpen()&&!await requestResearch(document,home.language)){
      // Without the number the page before stays. An address opened by itself has none: the cards or the list then.
      if(home.canReturn()&&!home.root.open)return addressBelow();
      if(part==='flight_lab')goCards();else goList(part);
      return;
    }
    if(item.opens==='flight_design'||item.opens==='flight_lab')
      return openDesignRoom(solution,item,{covered,aircraft:initialModel?.modelId});
    // The flight on the map, when there is one; without one the page it is set up on.
    if(item.opens==='operations_flight'){
      if(!planPanel.displayedPlan||!entered)return openFlightPage('flight_plan');
      studioShell.close();applySolution(solution,item);selectOperationsPanel('single');mainWorkspace.minimize({focus:false});
      return;
    }
    if(!opensSimulation(item)){
      writeAddress(solution,item,panel);
      if(opensDroneStudio(item))return openDroneStudio(solution,item,initialModel);
      // The KP-2 line at its vertiport: straight into the flight with what the shelf chose, alone or 동시 접속 비행.
      if(item.opens==='vehicle_vdt'){
        const shared=panel==='together',chosen=initialModel?.vdt?initialModel:await lastFlight(shared?'together':'free',item.opens);
        const vdt=chosen?.vdt,choice=vdt&&{id:vdt.id,exterior:vdt.exterior,start:true,
          ...(shared?{mode:'together',nickname:chosen.nickname??''}:{mode:'manual'})};
        return studioShell.open(solution,item,{panel:panel??undefined,onReady:studio=>{if(choice)studio.configureFlight(choice);}});
      }
      // 비행 조건 with the aircraft of the shelf. A page kept from before takes the new choice.
      if(item.opens==='flight_plan'){
        const kept=studioShell.opened.get(item.opens)?.studio;
        return studioShell.open(solution,item,{initialModel,onReady:page=>{if(kept&&page===kept&&initialModel?.plan)page.setup.choose(initialModel);}});
      }
      // 결과 분석 at the satellite home: the constellation run, open on that tab.
      if(item.opens==='sdc_operations'&&panel==='verification'){
        return studioShell.open(solution,item,{onReady:studio=>studio.showResults()});
      }
      // A solution that is one studio goes back to its home domain, so the way back carries that domain's name.
      if(part==='cinema'){
        const label=home.language==='en'?'Solutions':'솔루션 선택';
        return studioShell.open(solution,item,{backLabel:label,backTitle:label,covered});
      }
      const domainLabel=solution.entry==='studio'?DOMAIN_CARDS.find(card=>card.id===part)?.label[home.language]??solution.label:null;
      return studioShell.open(solution,item,domainLabel?{backLabel:domainLabel,backTitle:`${domainLabel} 솔루션 선택으로`}:undefined);
    }
    // What the map's window opens with. The address of the map alone keeps opening the map alone.
    const monitoring=item.opens==='operations_watch',ride=panel==='ride';
    panel=monitoring?undefined:ride||panel===null?'multi':panel;
    // The panel as the address and the names say it: a task with an address of its own has none.
    const shown=item.opens==='operations'?panel:undefined;
    if(activeDomain&&activeDomain!==solution.domain){
      if(!home.onSwitchDomain(solution.domain,solution,item,panel))home.show({modeId:item.id});
      return;
    }
    if(operationsLoading.open)return;
    // On the open map only the window changes, and with it the name, the address and the side bar.
    if(panel&&entered&&operationsMap.active&&mapContext&&!operationsWatch){
      const fromFlight=mapContext.solution.id==='flight_map';
      studioShell.close();focusMode.set(false);applySolution(solution,item,shown);openOperationsPanel(panel,{ride});
      // A single flight leaves the camera at its gate; a day begins with the whole network in view.
      if(fromFlight&&!scenarioControl.isOpen)liveGlobe.reset();
      return;
    }
    const language=home.language;
    const asked=ride?'ride':shown??null;
    const task=workspaceTasks(home.catalog,part,language).find(row=>row.panel===asked&&row.item===item);
    const cover=covers.open('operations',{language,title:task?.label??workspaceLabel(language,solution,item,shown),
      label:language==='en'?'Checking flight settings…':'운항 설정 확인 중…',detail:task?.hint});
    cover.mapStage('setup');
    if($('loading').dataset.phase==='leaving')$('loading').hidden=true;
    // The shared map is prepared behind the loading screen: it is drawn throughout.
    const releaseMap=mapRest.hold(),opening=!entered;
    globe.coverMap(1);
    // The side bar gives the map its shape: it stands before the first view is worked out and waited for.
    if(opening){appSidebar?.show({surface:'map',solution,item,panel:shown??null});globe.opensAfresh=!reducedMotion;}
    // Back on the map from a design room: the whole region again, unless an aircraft is followed or a day is open on it.
    const region=opening||monitoring||!globe.tracking&&!globe.selected&&!scenarioControl.isOpen;
    if(region&&!opening)globe.reset(true);
    let opened=null;
    // While the map is made ready: the styles of the first window, and for monitoring the day and its tracks.
    workWindows.prepareStyles();
    const watchDay=monitoring?pageModules.operations_watch().then(page=>{
      hourLook=look=>sceneLook(page.hourLook(look));applySceneLook(sceneLookControl.value);
      return page.openWatchDay(startupController.signal);
    }):null;
    watchDay?.catch(()=>{});
    try{
      studioShell.close();
      await readyMap(solution.domain,(stage,state)=>cover.mapStage(stage,state));
      // Entered from its card, the screen stays for one loop of its mark even over a prepared map.
      cover.mapStage('ready');
      await loadingEntry.held();
      if(monitoring){
        const {OperationsWatch}=await pageModules.operations_watch();
        await planPanel.setReplayVisible(false);
        scenarioControl.setAside(true);
        globe.setSingleReplay(false);
        operationsWatch=new OperationsWatch({document,window,globe,applySceneLook,ahead:watchDay,
          openPort:id=>vertiportPanel.showInfo(id),
          choices:mapSceneChoices,normalize:sceneLook,skyConditions,settings:sceneLookControl.row,
          readLook:()=>sceneLookControl.value,rested:mapRested,
          focus:id=>operationsFocus.aircraft(id),onFrame:snapshot=>selectionWindows?.observe(snapshot)});
        operationsWatch.start();
        stageRail.showTools(operationsWatch.tools);
        await operationsWatch.drawn(1500);
      }
      applySolution(solution,item,shown);
      // The window stands before the view is worked out beside it, and comes up with the map, not after it.
      if(panel)opened=openOperationsPanel(panel,{ride});
      // The picture the cover uncovers.
      if(region)await globe.stageOpening({show:opening&&!reducedMotion,signal:startupController.signal});
      // Heard arriving as its cover is taken away.
      if(entered||!uamEntry)soundCue('trn.enter');
      revealWorkspace(solution.domain);
      if(!panel&&!monitoring)void offerScenario();
    }catch(error){
      stopWatch();
      hideDomainReveal();uamEntry?.reveal();
      if(!entered)appSidebar?.hide();
      goList(part,{modeId:item.id,solution});home.setStatus('openError',error.message);
      return;
    }finally{hourLook=null;cover.close();globe.coverMap(-1);globe.playOpening();releaseMap();}
    // The keyboard goes to the window, or to the map itself: a control would light up by itself over the new picture.
    if(!panel)$('globe').focus({preventScroll:true});
    else if(!ride)focusPanel(opened);
  };
  // Another flying place, chosen in the flight room: the room is opened again there behind its loading screen.
  const selectDronePlace=async site=>{
    const solution=studioShell.solution,item=studioShell.item;
    if(solution?.domain!=='drone'||!item||!opensDroneStudio(item))return;
    const studio=studioShell.opened.get(item.opens)?.studio;
    if(!studio)return;
    await openDroneStudio(solution,item,{modelId:studio.modelId,exterior:studio.model?.exterior,site,
      name:studio.label(studio.model),preview:studio.model?.preview_url,modelUrl:studio.model?.model_url});
  };
  const selectDroneLaunch=async family=>{
    const solution=studioShell.solution;
    if(solution?.domain!=='drone')return;
    const next=modeItems(solution).find(item=>item.id===(family==='conventional'?'conventional':'fly'));
    if(next?.state!=='ready')return;
    await openMode(solution,next,'kp2_mini');
  };
  const home=new HomeScreen({root:$('home'),document,reducedMotion,
    navigateMode:(item,swap)=>{
      if(opensSimulation(item))loadingEntry.enterFrom(item,swap);
      else if(opensDroneStudio(item))swap();
      else studioShell.navigateDirectory(item,'opening',swap);
    },
    onMode:(solution,item,panel,initialModel)=>void openMode(solution,item,initialModel,panel),
    loadChoices:async(domain,tasks,language,signal)=>{
      if(domain!=='drone'||!tasks.some(t=>t.item&&opensDroneStudio(t.item)))return null;
      const {loadFlightChoices}=await import('../../solutions/aam/flight_simulation/ui/flight_choices.js');
      return loadFlightChoices(tasks,language,signal);
    },
    onPickerChange:solution=>{
      writeRoute(solution?{view:'workspace',domain:solution.domain,solution:solution.id}:{view:'home',domain:home.domain});
    },
    loadCatalog:async retry=>{const catalog=await (retry?requestSolutions():solutionCatalog);plannedPages.moduleLabel=moduleLabeller(catalog);return cinemaCatalog(catalog);},
    onCatalogRetry:()=>void openStart(),
    activeDomain:()=>entered?activeDomain:null,
    // A flight on the map that was closed leaves nothing to go back to.
    canReturn:()=>studioShell.isOpen||entered&&!(mapContext?.item?.opens==='operations_flight'&&!planPanel.displayedPlan),
    onSelect:async(domain,solution)=>{if(activeDomain!==domain)await activateDomain(domain);applySolution(solution);},
    onSwitchDomain:(domain,solution,item,panel)=>{
      if(!window.confirm('조종 연결과 열린 창 종료, 서버에서 진행 중인 시뮬레이션은 유지'))return false;
      try{history.replaceState(null,'',formatRoute({view:'workspace',domain,solution:solution.id,item:item?.id,panel}));}catch{}
      location.reload();return true;},
    onList:(field,pick)=>goList(field,{pick}),
    onLeaveResearch:()=>goCards(),
    onDismiss:()=>addressBelow(),
    onAfterClose:revealWorkspace});
  // One flight on the map, from the page it was chosen on: 비행 조건 (the plan is saved, flown or its pilot seated) or
  // 비행 기록 (a record is read and played). One cover stands over the calculation and the map, which run side by side;
  // the page stays under it, so a refusal or a way back leaves the operator where the choice can be corrected.
  const flightOnMap=async({title,detail,preview,manual=false,replay=false,back,work})=>{
    if(operationsLoading.open)return false;
    const solution=home.find('uam','flight_map'),item=modeItems(solution).find(entry=>entry.opens==='operations_flight');
    if(activeDomain&&activeDomain!=='uam'){home.onSwitchDomain('uam',studioShell.solution??solution,studioShell.item??item);return false;}
    const language=home.language,owner=planPanel;
    // Cancelled on its cover, the page before is usable at once; a calculation on its way ends by itself, unseen.
    let cancelled=false,letGo;
    const stopped=new Promise(resolve=>{letGo=resolve;});
    const cover=covers.open('plan',{language,manual,replay,title,detail,back,label:language==='en'?(replay?'Reading the flight record…':'Checking the flight plan…'):(replay?'비행 기록 불러오는 중…':'비행 계획 확인 중…'),
      cancel:()=>{cancelled=true;owner.clearFlight();letGo();}});
    if(preview)cover.preview(preview);
    const releaseMap=mapRest.hold();
    // The plan's heights wait for the map (planPanel's groundHeights); the calculation does not.
    const opening=readyMap('uam',(stage,state)=>cover.mapProgress(stage,state),180000).then(()=>{
      hideDomainReveal();
      if(cancelled)return;
      operationsPanel='single';document.body.dataset.operationsPanel='single';
      return planPanel.setReplayVisible(true);
    });
    mapForFlight=opening;
    opening.catch(()=>hideDomainReveal());
    try{
      const flying=Promise.resolve(work(owner,stage=>{if(!cancelled)cover.planStage(stage);})).then(()=>opening);
      flying.catch(()=>{});
      await Promise.race([flying,stopped]);
      if(cancelled)return false;
      cover.planStage('ready');
      if(!entered)revealWorkspace('uam');
      mapContext={surface:'map',solution,item,panel:null};
      flightCameFrom=replay?'flight_records':'flight_plan';
      studioShell.close();
      applySolution(solution,item);
      selectOperationsPanel('single');
      mainWorkspace.minimize({focus:false});
      syncReplayDisplay(owner,owner.displayedPlan);
      soundCue('trn.enter');
      // A flight that flies itself starts once its screen is there; one flown by hand waits for its pilot.
      if(!manual)owner.play();
      return true;
    }catch(error){
      if(cancelled||error?.cancelled)return false;
      throw error;
    }finally{mapForFlight=null;cover.close();releaseMap();}
  };
  const startPlannedFlight=(request,{aircraft}={})=>{
    if(request?.visual_asset_id&&aircraft?.name)singleFlightNames.set(request.visual_asset_id,aircraft.name);
    const en=home.language==='en';
    return flightOnMap({title:en?'Planned flight':'계획 비행',detail:aircraft?.name??'',preview:aircraft?.preview,manual:request.control_mode==='manual',
      back:en?'Back to flight setup':'비행 조건으로',work:(owner,onStage)=>owner.launch(request,{onStage})});
  };
  const startReplay=(run,{name='',preview,route=''}={})=>{
    const en=home.language==='en';
    replayNames.set(run.run_id,name);
    return flightOnMap({title:en?'Replay':'다시 보기',detail:[name,route].filter(Boolean).join(', '),preview,replay:true,
      back:en?'Back to flight records':'비행 기록으로',work:(owner,onStage)=>owner.replay(run.run_id,{onStage})});
  };
  $('home').querySelector('[data-home-close]').onclick=()=>{if(home.canReturn())void home.dismiss();};
  // Entering a domain stands its loading screen at least two seconds and gets the domain ready
  // meanwhile (the operator, 2026-11-19): the code of every page it can open, and its own data
  // (shell/domain_loading.js). The globes of the satellite pages draw from the space pictures.
  const domainExtras={
    satellite:{space:()=>Promise.all([import('/visualization/orbit_scene.js'),
      preloadSpaceAssets({loadScene:()=>import('/visualization/space_scene.js')})])},
  };
  const domainLoadingTasks=domain=>{
    const words=DOMAIN_LOADING_WORDS[home.language]??DOMAIN_LOADING_WORDS.ko;
    // What is loaded ahead is held whether or not it is ever opened. A handheld browser has no room for a whole
    // domain's pages and pictures: there each page brings its own when it is opened.
    const ahead=handheld()?{modules:{},extras:{}}:{modules:pageModules,extras:domainExtras};
    return {words,tasks:domainTasks(domain,{catalog:home.catalog,...ahead,words})};
  };
  // The cards that are a page of their own, not a list.
  const pageCards={flight_design:['uam','flight_design','flight_design'],cinema:['library','cinema','model_gallery']};
  const pageCard=domain=>{
    const [at,id,opens]=pageCards[domain],solution=home.find(at,id);
    return {solution,opens,item:modeItems(solution).find(m=>m.opens===opens&&m.state==='ready')};
  };
  const standDomainLoading=(domain,stage,{since,expanded}={})=>{
    const {words,tasks}=domainLoadingTasks(domain);
    // These cards open a studio directly. Keep the same cover until its first scene is ready.
    if(Object.hasOwn(pageCards,domain)){
      const {solution,item}=pageCard(domain);
      if(solution?.state==='ready'&&item&&studioShell.can(item)){
        studioShell.releaseOtherDomains(domain);
        tasks.push({label:words.engine,run:async()=>{
          await expanded;
          const studio=await openMode(solution,item,undefined,undefined,true);
          if(studio?.firstView){
            await studio.firstView;
            await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
          }
        }});
        return holdDomainLoading({stage,tasks,since,words,patienceMs:30000});
      }
    }
    return holdDomainLoading({stage,tasks,since,words});
  };
  // The home picker uses solution groups. Only a task selects a runtime domain.
  const openField=()=>entered?activeDomain:studioShell.isOpen?partOf(studioShell.solution,studioShell.item):null;
  const domains=new DomainCarousel({root:$('home'),document,catalog:()=>home.catalog,language:()=>home.language,current:()=>home.domain,
    cards:SOLUTION_CARDS,
    prepareDomain:standDomainLoading,
    atSolutions:()=>!home.modesOf,canLeaveSolutions:()=>!home.canReturn(),
    onShow:domain=>{home.directory.cancelChoices();writeRoute({view:'home',domain});},
    // Another domain's work is open: the ring asks on the page, and on a yes the card opens over
    // the screen and the page is opened again for the new domain (shell/home_transitions.js).
    // The three parts of AAM are one domain: nothing is asked and nothing is closed between them.
    confirmSwitch:domain=>openField()&&!sameField(openField(),domain)
      ?home.language==='en'?'Open windows and local controls will close. Shared simulations will continue.'
        :'이 브라우저의 조종 연결과 열린 창 닫힘, 서버 공유 시뮬레이션은 유지'
      :null,
    onSwitch:domain=>{
      const page=domain==='flight_design'?{view:'workspace',domain:'uam',solution:'flight_design'}:{view:'home',domain};
      try{history.replaceState(null,'',formatRoute(page));}catch{}
      location.reload();
    },
    onResearch:async()=>{
      if(!researchOpen()&&!await requestResearch(document,home.language))return;
      goList('flight_lab');
    },
    onEnter:domain=>{
      // Choosing another domain lets the last domain's studios go instead of keeping them waiting.
      // A card marked to open beside the work in hand lets no other domain's studios go (none is now: until 2026-12-03 the Library was).
      if(!DOMAIN_CARDS.find(card=>card.id===domain)?.beside)studioShell.releaseOtherDomains(domain);
      home.modesOf=null;home.directory.reset();
      home.domain=domain;domains.hide();home.setStatus();home.render();
      if(Object.hasOwn(pageCards,domain)){
        const {solution,opens}=pageCard(domain);
        if(studioShell.isOpen&&studioShell.current===opens){
          home.close();addressBelow();studioShell.focusPage();
        }else if(solution)void home.choose(solution.domain,solution.id);
        return;
      }
      writeRoute({view:'home',domain});
      home.focusChoice();
    }});
  window.addEventListener('pagehide',()=>domains.destroy(),{once:true});
  const domainStyle=Promise.all([domains.prepare(),homeTransitions.prepare()]);
  window.addEventListener('pagehide',()=>homeTransitions.destroy(),{once:true});
  window.addEventListener('pagehide',()=>home.destroy(),{once:true});
  const showWorkspaceTasks=()=>{
    const {solution,item}=appSidebar?.context??mapContext??{};
    soundCue('trn.leave');goAbove(solution,item);
  };
  // A design handed over from one page to another (shell/flight_lab_link.js). Inside AAM the page stays: 설계 and the
  // analysis room are made anew with the design, the shelf of 비행 시뮬레이션 picks it.
  const letGoRoom=key=>{
    const studio=studioShell.opened.get(key)?.studio;
    if(studio?.modified&&!window.confirm(home.language==='en'?'Discard unsaved changes?':'저장하지 않은 변경을 버릴까요?'))return;
    studioShell.letGo(key);
  };
  const takeDesign=event=>{
    const {target,id,exterior}=event.detail??{},design=home.find('uam','flight_design');
    const step=modeItems(design).find(item=>item.id===({test:'check',design:'shape'})[target]&&item.state==='ready');
    // The question it was sent from (saved, where to) is answered: a window left open would hold the next page.
    if(step||target==='drone')for(const asked of $('studio-shell').querySelectorAll('dialog[open]'))asked.close();
    if(step){
      event.preventDefault();
      if(!studioShell.opened.get('flight_design')?.studio?.openStep)letGoRoom(target==='test'?'flight_lab':'flight_design');
      void openMode(design,step,{modelId:id});
    }else if(target==='drone'){
      event.preventDefault();
      wantedDesign(window,target);
      goList('drone',{pick:{modelId:id,exterior}});
    }
  };
  window.addEventListener(DESIGN_EVENT,takeDesign);
  window.addEventListener('pagehide',()=>window.removeEventListener(DESIGN_EVENT,takeDesign),{once:true});
  $('domain-badge').onclick=showWorkspaceTasks;
  // The workspace sidebar (2026-11-23, user request): one sidebar for every studio and map workspace,
  // the domain's solutions and studios as rows, and on a map the rail's own tools under the workspace's row.
  appSidebar=new AppSidebar({document,window,catalog:()=>home.catalog,
    rail:document.querySelector('#rail .rail-nav'),footer:[$('sound-toggle'),$('theme-toggle'),$('settings')],sound:soundSettings,
    labOpen:researchOpen,
    onOpenMode:(solution,item,target)=>void openMode(solution,item,undefined,target),
    onOpenList:(field,pick)=>{soundCue('trn.leave');goList(field,{pick});},
    onOpenSolution:solution=>{studioShell.close();void home.choose(solution.domain,solution.id);},
    onHome:showWorkspaceTasks,
    onDomains:()=>{soundCue('trn.leave');home.show();domains.show();},
    onBack:showWorkspaceTasks,
    onTheme:()=>toggleTheme()}).mount();
  window.addEventListener('pagehide',()=>appSidebar.destroy(),{once:true});
  singleFlightBar=new SingleFlightBar({document,window,topbar:appSidebar.topbar,english:()=>home.language==='en',actions:{
    // Back to the page the flight was opened from: the flight is closed first, as leaving a flight room closes its own.
    back:()=>{
      // Ending a flight by hand leads to the page by itself (leaveFlight).
      if(manualFlight.running)return manualFlight.stop();
      planPanel.clearFlight();leaveFlight();
    },
    ...mapViews.actions,
  }});
  fleetBar=new SingleFlightBar({document,window,topbar:appSidebar.topbar,english:()=>home.language==='en',actions:{
    ...mapViews.actions,find:()=>$('focus').click(),
  }});
  window.addEventListener('pagehide',()=>{singleFlightBar?.destroy();fleetBar?.destroy();},{once:true});
  // 촬영, 데이터 and 도움말 of the menu 비행 컨트롤 (shell/flight_controls_menu.js), for whatever flies on the map.
  const followedEntity=()=>aircraftDashboard?.entity??null;
  appSidebar.topbar.setControls(flightTiles({document,say:(ko,en)=>home.language==='en'?en:ko,
    close:()=>appSidebar.topbar.showToolList(false,true),actions:{...mapViews.actions,
    camera:()=>{const entity=followedEntity();return AircraftCameraPanel.supports(entity)?()=>aircraftCamera?.select(entity,{selected:true}):null;},
    facts:()=>planPanel.displayedPlan?planPanel.controls?.facts?.()??[]:[],
    details:()=>{const entity=followedEntity();return entity?()=>selectionWindows?.open(entity):null;},
    flown:()=>manualFlight.running,input:()=>liveGlobe?.cockpit?.console?.controlsRoot,touch:()=>matchMedia('(pointer: coarse)').matches}}));
  syncSingleFlightBar(planPanel,planPanel.displayedPlan);
  // The work page is laid out beside whichever of the two is on screen.
  mainWorkspace.rail={getBoundingClientRect:()=>(appSidebar.shown?appSidebar.root:$('rail')).getBoundingClientRect()};
  // An address naming a solution is an explicit choice: go straight there.
  await home.load();
  const openStart=async()=>{
    const catalog=home.catalog;
    const route=parseRoute(location.hash);
    // An address of before says the new one from here on.
    if(location.hash.length>2&&formatRoute(route)!==location.hash)writeRoute(route);
    const cinema=route.domain==='cinema'||oldCollection(route.domain,route.solution);
    const wanted=(cinema&&catalog&&home.find('library','cinema'))||
      (route.view==='workspace'&&catalog?home.find(route.domain,route.solution):null);
    if(wanted&&home.root.open)home.close();
    // An address naming a mode goes straight to it; one naming only the solution shows its modes.
    const mode=['ready','needs_link'].includes(wanted?.state)&&wanted.entry==='modes'?modeItems(wanted).find(item=>item.id===(route.item??wanted.default_mode)&&item.state==='ready'&&(opensSimulation(item)||studioShell.can(item))):null;
    const part=partOf(wanted,mode);
    if(wanted)home.domain=part;
    if(mode){
      if(!Object.hasOwn(pageCards,part)&&part!=='flight_lab')home.showModes(wanted);
      hideDomainReveal();
      await openMode(wanted,mode,route.aircraft?{modelId:route.aircraft}:undefined,route.panel);
      return;
    }
    if(part==='cinema'&&homeTransitions.arriving){
      await standDomainLoading('cinema',homeTransitions.keep(),{since:homeTransitions.since??undefined});
      homeTransitions.dropStage();
      if(studioShell.isOpen&&studioShell.current==='model_gallery'){
        hideDomainReveal();studioShell.focusPage();return;
      }
    }
    if(wanted&&await home.choose(wanted.domain,wanted.id))return;
    await domainStyle;
    // An address naming only a domain lists its solutions; with no address the domains come first.
    const named=!wanted&&route.domain&&route.domain!=='aam'&&catalog&&domainState(catalog,route.domain)==='ready'?route.domain:null;
    if(named)home.domain=named;
    // The last step of 설계 leads here also when 설계 was opened by its address: its aircraft is picked.
    const made=named==='drone'?wantedPick(window):null;
    if(made)home.directory?.prefer(made);
    // Arriving for a change of domain, the domain's loading holds the arrival (two seconds from
    // the press at least) while it prepares the domain; opened by its address, the domain is
    // prepared behind the start screen that has just stood.
    if(named&&homeTransitions.arriving)await standDomainLoading(named,homeTransitions.keep(),{since:homeTransitions.since??undefined});
    else if(named)for(const task of domainLoadingTasks(named).tasks)void Promise.resolve().then(()=>task.run()).catch(()=>{});
    // A room of 연구실 opened by its address (aircraft_analysis/ui/entry.js) was left: its list is the way back.
    const lab=!wanted&&!named&&carriedResearch(window.history);
    // Arriving for a change of domain, the card's picture flies from the arrival into the header.
    await homeTransitions.arrive(()=>{hideDomainReveal();home.show();
      if(lab)goList('flight_lab');
      else if(!wanted&&!named)domains.show(route.domain==='aam'?{domain:'aam'}:undefined);});
  };
  loadingScreen.finish(phases.percent,phases.ready?'시작 준비 완료':'일부 연결 실패, 제한 모드로 시작',
    {reducedMotion,holdMs:homeTransitions.arriving?0:undefined,until:domainStyle,onLeave:()=>void openStart()});
  client.start();
  $('sunlight').onclick=()=>{
    const enabled=$('sunlight').getAttribute('aria-pressed')!=='true';
    applySun(enabled);browserDisplay.setToggle('sunlight',enabled);
  };
  $('terrain').onclick=()=>{
    const enabled=$('terrain').getAttribute('aria-pressed')!=='true';
    void libraryPanel.setField('terrain','enabled',enabled);
  };
  $('place-names').onclick=()=>{
    viewSettings.set({marks:{places:$('place-names').getAttribute('aria-pressed')!=='true'}});
  };
  // Airspace: prohibited, restricted and danger areas and the rest, drawn on
  // the ground with the pointer naming each. The collection is asked for on
  // the first switch-on and kept; the choice is remembered in this browser.
  const airspace={loaded:false,async on(){
    globe.setAirspaceEnabled(true);
    if(this.loaded)return;
    try {
      const body=await getJSON('/api/airspace');
      const state=body.status?.state;
      if(state==='unconfigured'){notify('airspace','unavailable','공역: 인증 설정 필요 (datago.json 또는 vworld.json)');return;}
      if(state==='error'){notify('airspace','error',`공역: ${body.status.detail}`);return;}
      const count=globe.showAirspace(body.collection);this.loaded=count>0;
      // The 교통·공역 model holds the airspace, so it says how much of it it has.
      liveAirspaceCount=count;liveCounts.traffic_airspace=count?`공역 ${count}개 구역`:null;if(activeDomain==='uam'&&!operationsMap.active)livePanel.refreshCounts();
      const problems=body.status?.problems?.length?`, ${body.status.problems.length}개 레이어 실패`:'';
      notify('airspace',count?'ready':'error',count?`공역 ${count}개 구역 표시${problems}`:`공역: 받은 구역 없음${problems}`);
    } catch {notify('airspace','error','공역 자료 수신 실패');}
  }};
  $('airspace').onclick=()=>viewSettings.set({marks:{airspace:$('airspace').getAttribute('aria-pressed')!=='true'}});
  // The switch is set from the remembered choice whichever page opens first, so
  // the map never draws airspace while its switch reads off (the map itself is
  // drawn on entering UAM, from the switch).
  let {places,airspace:airspaceShown}=viewSettings.value.marks,city=viewSettings.value.buildings;
  $('airspace').setAttribute('aria-pressed',String(airspaceShown));
  if(activeDomain==='uam'&&airspaceShown)void airspace.on();
  // What was chosen, here or in a flight room, is drawn here.
  viewSettings.watch(({marks,buildings})=>{
    if(marks.places!==places)applyPlaces(places=marks.places);
    if(marks.airspace!==airspaceShown){
      airspaceShown=marks.airspace;
      $('airspace').setAttribute('aria-pressed',String(airspaceShown));
      if(activeDomain==='uam'){if(airspaceShown)void airspace.on();else globe.setAirspaceEnabled(false);}
    }
    if(buildings!==city){
      city=buildings;
      if(libraryPanel.values?.buildings)libraryPanel.onDisplay('buildings',{...libraryPanel.values.buildings,enabled:city.shown,opacity:city.opacity});
    }
  });
  $('zoom-in').onclick=()=>globe.zoom(operationsWatch?1/1.3:operationsMap.active?1/1.1:.65);
  // 진행 방향 고정 or 자유 시점 while following (chase_follow.js), kept in this browser. The menu 시점 of the bar has the
  // two, with the side and the angle the aircraft is seen from (mapViews).
  {let kept=null;try{kept=localStorage.getItem(FOLLOW_STYLE_KEY);}catch{}globe.setFollowStyle(kept);}
  // What covers the middle of the map along its top and bottom (the summary strip, the flight console, the top bars):
  // the chase view puts the aircraft in the lower middle of what they leave open.
  function measureFollowCover(){
    if(globe.followStyle!=='heading')return;
    const box=globe.viewer?.canvas?.getBoundingClientRect?.();
    if(!(box?.height>0))return;
    const x=box.left+box.width/2,middle=box.top+box.height/2;let top=0,bottom=0;
    for(const element of document.querySelectorAll('#aircraft-dashboard,#flight-console,.app-topbar,#clock')){
      if(element.hidden||element.checkVisibility?.()===false)continue;
      const r=element.getBoundingClientRect();
      if(!(r.width>0&&r.height>0)||r.left>x||r.right<x)continue;
      if(r.top>=middle)bottom=Math.max(bottom,box.bottom-r.top);
      else if(r.bottom<=middle)top=Math.max(top,r.bottom-box.top);
    }
    globe.setFollowCover(top,bottom);
  }
  const readFollowCover=afterPaint(measureFollowCover);
  // The strip that opens for a pressed aircraft is part of the picture the camera is on its way to.
  if(globalThis.ResizeObserver&&$('aircraft-dashboard'))new ResizeObserver(()=>readFollowCover()).observe($('aircraft-dashboard'));
  $('zoom-out').onclick=()=>globe.zoom(operationsWatch?1.3:operationsMap.active?1.1:1.5);
  const zoomFloor=()=>globe.minimumRange();
  $('zoom').oninput=event=>{
    const floor=zoomFloor();
    globe.setRange(floor*Math.exp(Number(event.target.value)/100*Math.log(globe.maximumZoomDistance/floor)));
  };
  $('north').onclick=()=>globe.orient();$('top').onclick=()=>globe.orient(true);$('reset').onclick=()=>{if(activeDomain==='satellite')earthView(globe,{dissolve:true});else globe.reset();$('track').setAttribute('aria-pressed','false');};
  // Looking at the target from outside means leaving the cockpit first. Without
  // that the cockpit kept setting the camera every frame and the flight had
  // nowhere to go; when it did let go it put the camera back where the pilot had
  // been standing, so the view went to the vertiport before coming to the
  // aircraft. Leaving on purpose keeps the pose, so the camera starts at the
  // aircraft and pulls out from there.
  $('focus').onclick=()=>{
    const leaving=Boolean(globe.cockpit?.active);
    if(leaving&&globe.operationsView&&(!globe.detailId||globe.detailId===globe.cockpit.entityId)){
      globe.cockpit.requestExterior(undefined,{track:globe.cockpit.single&&planPanel.following});
      return;
    }
    if(leaving)globe.cockpit.exit(false,true);
    return replayPresentation?.selected?globe.flyToFlight(globe.flightLayer.sample):globe.focusDetail(false,{departure:leaving});
  };
  // The aircraft camera, on request: the same window a pick used to open on its
  // own, now opened for the selected aircraft when the operator asks for it.
  $('camera-live').onclick=()=>{if(AircraftCameraPanel.supports(cameraTarget))aircraftCamera?.select(cameraTarget,{selected:true});};
  $('radar-live').onclick=()=>openRiskRadar(cameraTarget?.entity_id);
  // Closing the card puts the reading away, not the target: what is being
  // followed stays followed, and the chip by the layer buttons brings it back.
  $('clear').onclick=()=>{detailDrawerOpen=false;selectionPanel.show(null);};
  $('selection-restore').onclick=()=>selectionPanel.setCollapsed(false);
  $('scene-mode').onclick=()=>{
    const map=globe.sceneMode!=='2d';
    $('scene-mode').setAttribute('aria-pressed',String(map));
    void globe.setSceneMode(map?'2d':'3d');
  };
  const escape=event=>{if(event.key!=='Escape'||event.defaultPrevented||mapRested||globe.entryActive||document.querySelector('dialog[open]'))return;
    if(globe.cockpit?.pendingEntry){globe.cockpit.cancelEntry();return;}
    if(globe.cockpit?.active){if(globe.operationsView)globe.cockpit.requestExterior();else{soundCue('trn.seat',{variant:'out'});globe.cockpit.exit(true);}return;}
    if(globe.operationsView&&mainWorkspace.escape({selected:Boolean(globe.selected||replayPresentation?.selected)}))event.preventDefault();
    else globe.select(null);};
  document.addEventListener('keydown',escape);
  $('track').onclick=()=>{
    if(replayPresentation?.selected){if(globe.cockpit?.active){globe.cockpit.requestExterior();planPanel.setFollowing(true);}else planPanel.setFollowing(!planPanel.following);manualFlight.panel.focusControls();$('track').setAttribute('aria-pressed',String(planPanel.following));return;}
    // From a seat inside, 추적 is the way out rather than a toggle: you
    // cannot already be following the aircraft you are sitting in. Leaving on
    // purpose keeps the pose, and `exit(true)` frames the same aircraft from
    // outside, so the camera pulls back from it instead of arriving at it.
    if(globe.cockpit?.active){globe.cockpit.requestExterior();$('track').setAttribute('aria-pressed','true');return;}
    const centre=!globe.detailsTracked();
    if(centre)globe.focusDetail(true);else globe.stopTracking();
    $('track').setAttribute('aria-pressed',String(centre));
  };
  const interval=setInterval(()=>{
    if(mapRested)return;
    if(document.activeElement!==$('zoom'))$('zoom').value=100*Math.log(globe.range()/zoomFloor())/Math.log(globe.maximumZoomDistance/zoomFloor());
    readFollowCover();
    if(lastReceived && Date.now()-lastReceived>5000 && transportStatus==='ready')connectionStatus('stale','새 상태 수신 지연, 마지막 위치 유지');
    updateAttribute($('track'),'aria-pressed',replayPresentation?.selected?planPanel.following:globe.detailsTracked());
    if(manualFlight.running)manualFlight.panel.setInView(Boolean(globe.cockpit?.active)||mapViews.followed());
    aircraftDashboard?.setSeated(Boolean(globe.cockpit?.active));
  },500);
  window.addEventListener('resize',()=>globe.viewer.resize());
  // Explicit opt-in handle for browser verification tools; not used by the UI.
  if(globalThis.aerodtDiagnostics)Object.assign(globalThis.aerodtDiagnostics,{client,changeWatch,mapRest,studioShell});
  const pauseTransport=()=>client.setPaused(document.hidden||mapRested);
  document.addEventListener('visibilitychange',pauseTransport);pauseTransport();
  window.addEventListener('pagehide',()=>{clearInterval(interval);document.removeEventListener('visibilitychange',pauseTransport);document.removeEventListener('keydown',escape);},{once:true});
} catch(error) {
  bootFinished=true;phases.fail('globe',error.message);loadingScreen.fail(error.message,phases.percent);
}
