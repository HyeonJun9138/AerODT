import {updateReadout,updateAttribute} from './dom_builder.js';
import {afterPaint} from './after_paint.js';
import {arriveAtManualAircraft} from '../../solutions/aam/integrated_operations/ui/cockpit/manual_assignment_arrival.js';
import {CockpitEntryScreen} from '../../solutions/aam/integrated_operations/ui/cockpit/cockpit_entry_screen.js';
import {ManualFlightSession} from '../../solutions/aam/integrated_operations/ui/cockpit/manual_flight_session.js';
import {createAnalysisReader} from '../../solutions/aam/integrated_operations/ui/analysis/operations_requests.js';
import {AircraftCameraPanel} from './aircraft_camera_panel.js';
import {pictureWindow} from './shell/picture_window.js';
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
import {PictureSteps} from '/visualization/picture_steps.js';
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
import {followCover} from '/visualization/overview_view.js';
import {viewKey} from '/visualization/flight_views.js';
import {LANGUAGE_EVENT} from './shell/home_language.js';
import {interiorLanguageState,interiorText} from './shell/interior_language.js';
import {validateSnapshot} from '/communication/tracking_client.js';
import {WorkerTrackingClient} from '/communication/worker_tracking_client.js';
import {ViewReporter,postView} from '/communication/view_report.js';
import {LoadingPhases,smoothProgress} from './loading.js';
import {LoadingScreen} from './loading_screen.js';
import {Home,SOLUTIONS,loadHomeStyle} from './shell/home.js';
import {FIRST_PAGE,cinemaCatalog,itemsOf as modeItems,keepHanded,placeOf,solutionAt,takeHanded} from './shell/solution_entry.js';
import {installSearch} from './shell/command_palette.js';
import {ask} from './design_system/parts.js';
import {partOf,sameField} from './shell/home_domain.js';
import {DESIGN_EVENT,wantedDesign,wantedPick} from './shell/flight_lab_link.js';
import {holdsItself,roomFor,showRoom} from './shell/design_rooms.js';
import {StageRail} from './shell/stage_rail.js';
import {iconNode} from './shell/icons.js';
import {PlannedPages} from './shell/planned_page.js';
import {StudioShell} from './shell/studio_shell.js';
import {missionInputs,missionScene,flightNetwork,planOptions} from './shell/mission_start.js';
import {takeStudio,studyModules,studyPages} from './shell/study_pages.js';
import {AppSidebar} from './shell/app_sidebar.js';
import {changesAtOnce, fadeView, viewCue, viewVeil} from './shell/view_change.js';
import {skyReadout, weatherReadout} from './shell/weather_card.js';
import {MapRest,firstMapView,markWorkspace} from './shell/map_rest.js';
import {HomeTransitions,arrivalStage,morph,rememberArrival} from './shell/home_transitions.js';
import {DOMAIN_LOADING_WORDS,domainTasks,holdDomainLoading} from './shell/domain_loading.js';
import {loadSolutions,moduleLabeller} from './shell/solution_client.js';
import {go,parseRoute,formatRoute,writeRoute,beginStep,followHistory,setNavigator,requiresSharedGlobe,opensOperationsMap,recoverPageOnReturn} from './shell/route.js';
import {WorkspaceLoading} from './shell/workspace_loading.js';
import {pageBack,RESEARCH,directoryTasks,isolateScheduledTraffic,workspaceTasks,workspaceLabel,researchTask,researchTasks} from './domains/workspace_tasks.js';
import {leaveAgreed} from './shell/leave_guard.js';
import {carriedResearch,carryResearch,lockResearch,requestResearch,researchOpen} from './shell/research_access.js';
import {currentTheme,toggleTheme} from './design_system/theme.js';
import {prepareDomainEntry} from './domains/domain_entry.js';
import {DOMAINS,scopeSnapshot,scopedLibraryApi} from './domains/domain_catalog.js';
import {SatelliteWorkspace,earthView} from '../../solutions/satellite/operations/ui/workspace.js';
import {SatelliteMapTools} from '../../solutions/satellite/operations/ui/satellite_map_tools.js';
import {SatelliteMapBar} from '../../solutions/satellite/operations/ui/map_bar.js';
import {preloadSpaceAssets} from '../../solutions/satellite/operations/ui/space_preload.js';
import {getJSON,sendJSON,unanswered,startStartupResources,loadStartupEngine,loadStartupStylesheet} from './startup_resources.js';
import {SelectionPanel} from './selection_panel.js';
import {toggleStageOnly} from './shell/stage_only.js';
import {NoticeFeed,formatUtcClock,formatKstClock} from './hud.js';
import {WorkPanel} from './work_panel.js';
import {MainWorkspace} from './main_workspace.js';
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
import {MODE_LABEL} from './flight_control_bar.js';
import {STANDING,groundUnder,heightOverGround} from './flight_readouts.js';
import {openSettings} from './shell/settings_window.js';
import {DayPlan} from '../../solutions/aam/integrated_operations/ui/planning/day_plan.js';
import {ScenarioControl} from '../../solutions/aam/integrated_operations/ui/operations/scenario_control.js';
import {ScenarioStrip} from '../../solutions/aam/integrated_operations/ui/operations/scenario_strip.js';
import {ScenarioVertiportMonitor} from '../../solutions/aam/integrated_operations/ui/operations/scenario_stakeholders.js';
import {ManualAssignmentPanel} from '../../solutions/aam/integrated_operations/ui/cockpit/manual_assignment_panel.js';
import {DayPage} from '../../solutions/aam/integrated_operations/ui/operations/day_page.js';
import {RunningStrip} from '../../solutions/aam/integrated_operations/ui/operations/running_strip.js';
import {SchedulingProgress,runScheduleJob} from '../../solutions/aam/integrated_operations/ui/planning/scheduling_progress.js';
import {PilotPanel} from '../../solutions/aam/integrated_operations/ui/operations/pilot_panel.js';
import {labelSizeSetting} from './label_size.js';
import {displayQualitySetting} from './display_settings.js';
import {lookWords,sceneLookSetting,weatherDialog} from './scene_look_settings.js';
import {viewSettingsOf} from './view_settings.js';
import {buildingRows,offerViewSettings,openViewSettings} from './view_settings_window.js';
import * as sceneSettings from '/visualization/scene_look.js';
const {qualityGrade,SCENE_WEATHER,DEFAULT_SCENE_LOOK,sceneLook,departureSample,lookStation,skyConditions}=sceneSettings;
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
const firstStudio=takeStudio();
if(!firstStudio)recoverPageOnReturn(window);
// The top bar mirrors the rail, so give both the shared glyphs before the first render.
for(const slot of document.querySelectorAll('svg[data-shell-icon]')){
  slot.replaceWith(iconNode(document,slot.dataset.shellIcon,{className:'icon',size:18}));
}
// The interface's own sounds, the same in every domain (shell/sound). Nothing is opened until
// something is pressed; the aircraft and the field are each domain's own to start.
// One set of sound settings for the page (shell/sound/sound_settings.js): the interface, the map, the drone field
// and the studios all read it, and the sidebar's 소리 row changes it in every domain.
const soundSettings=soundSettingsOf(document);
const interfaceSound=firstStudio?.sound??new InterfaceSound({document,window,cues:soundCues,settings:soundSettings}).start();
if(!firstStudio)window.addEventListener('pagehide',()=>interfaceSound.destroy(),{once:true});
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
  const label=operationsWatch?operationsWatch.clockLabel():mode==='flight'?'비행 재생':mode==='scenario' && replayed!=null?'다중 운용':CLOCK_MODES[mode]??'';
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
const deferGlobe=!requiresSharedGlobe(startRoute)||opensOperationsMap(startRoute)||!!firstStudio?.destination;
const firstMap=firstStudio?.destination??startRoute;
const operationsBoot=opensOperationsMap(firstMap);
const watchBoot=operationsBoot&&firstMap.item==='operations_watch';
const spaceBoot=firstMap.domain==='satellite'&&requiresSharedGlobe(firstMap);
const flightLaunch=firstStudio&&!firstStudio.destination;
const bootShare=operationsBoot||flightLaunch ? .3 : 1;
const phases = new LoadingPhases(deferGlobe?['workspace','library','assets','snapshot','catalog']:
  ['workspace','library','imagery','terrain','globe','assets','snapshot','display','catalog'],
  {workspace:10,library:15,imagery:15,terrain:15,globe:15,assets:10,snapshot:20,display:10,catalog:10});
phases.complete('workspace');
const startupController=new AbortController();
const loadingScreen=new LoadingScreen({root:$('loading'),progress:$('loading-progress'),status:$('loading-step'),retry:$('retry')});
// How home moves; on a page opened for a change of domain it carries the arrival from the first paint.
const homeTransitions=new HomeTransitions({document,bootShare:operationsBoot ? 1 : .6});
// The two sheets home is drawn with are asked for now: the loading screen leaves only once they are here.
const homeStyle=Promise.all([loadHomeStyle(document),homeTransitions.prepare()]);
// Aircraft are requested for the area on screen, not the whole globe.
const viewReporter=new ViewReporter({send:postView()});
let shownProgress=0,lastProgress=performance.now(),bootFinished=false,progressFrame;
function paintProgress(now) {
  if(bootFinished)return;
  const target=bootShare*phases.percent;
  shownProgress=smoothProgress(shownProgress,target,now-lastProgress);lastProgress=now;
  loadingScreen.paint(shownProgress,target);
  if(!bootFinished)progressFrame=requestAnimationFrame(paintProgress);
}
progressFrame=requestAnimationFrame(paintProgress);
window.addEventListener('pagehide',()=>{startupController.abort();bootFinished=true;cancelAnimationFrame(progressFrame);loadingScreen.destroy();},{once:true});
function report(key, message) {phases.complete(key);loadingScreen.setStatus(message);}
function warning(message) {notify('warning',message,message);}
function loadCesium() {
  return startupResources.engine;
}
// Engine, catalogue and first state overlap with each other and shell setup.
// The home screen's catalogue is asked for alongside everything else at startup.
const requestSolutions=()=>loadSolutions(url=>getJSON(url,{signal:startupController.signal}),{signal:startupController.signal});
const solutionCatalog=firstStudio?.solutions?Promise.resolve(firstStudio.solutions):requestSolutions();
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
  network:flightNetwork,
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
  options:planOptions,
  prepare:definition=>sendJSON('POST','/api/simulation/plans',definition),
  // Flying is the Digital Layer's; the run it produces is the Data Layer's.
  // The page asks for one and reads its states back — the same shape a live
  // flight would take, so simulation mode and live mode look alike here.
  // A KP-2A VDT batch and its state series can take tens of seconds.
  fly:definition=>sendJSON('POST','/api/simulation/runs',definition,{},300000),
  runs:signal=>getJSON('/api/simulation/runs',{signal}),
  remove:async id=>{const answer=await fetch(`/api/simulation/runs/${encodeURIComponent(id)}`,{method:'DELETE'});if(!answer.ok&&answer.status!==404)throw new Error(`HTTP ${answer.status}`);},
  run:id=>getJSON(`/api/simulation/runs/${encodeURIComponent(id)}`),
  states:runId=>getJSON(`/api/simulation/runs/${encodeURIComponent(runId)}/states`,{timeoutMs:60000}),
};
// The multi-flight setup: which vertiports, how much demand between which of
// them, when the day runs, which seed and what stands on the decks. The
// generator that turns it into flights is being written separately; until it
// answers, the setup is still collected and can be saved to a file.
// Building a day takes long enough that one request would time out, so it is
// three: start it, ask how it is going, and read what it made.
let dayPage=null;   // 다중 운용 and 운항 결과 (operations/day_page.js), made once the map's parts are there
const schedulingProgress=new SchedulingProgress({onChange:()=>dayPage?.progressed()});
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
    setStages(){},close(){},fail(){},done(){},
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
  generate:async request=>{
    const state=await runScheduling(request);
    return {review_id:state.review_id,flights:state.summary?.flights ?? 0,summary:state.summary,notes:state.notes ?? []};
  },
  review:id=>getJSON(reviewPath(id),{timeoutMs:60000}),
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
  onDay:day=>{scenarioControl.view?.setDay(day);dayPage?.whole(day);},onDecks:decks=>dayPage?.decks(decks),
  api:{decks:()=>getJSON('/api/simulation/scenario/vertiports'),schedule:operatingReads.schedule}});
const scenarioControl=new ScenarioControl({api:scenarioApi,mount:()=>$('map-stage'),
  strip:(control,host)=>{const strip=new RunningStrip({document,host,control,onEnd:()=>void dayPage?.finish()});strip.setDay(scenarioStrip.whole);return strip;},
  onPaint:status=>dayPage?.painted(status),onRecovery:()=>dayPage?.paint(),
  departure,onStatus:status=>{flightWeather?.setScenario(status);scenarioStrip.setStatus(status);},
  displayClock:()=>{
    const samples=liveGlobe?.entityScene?.samples;
    return samples?.hasClockRate?samples.clockTime(performance.now())*1000:null;
  },
  notify:(status,message)=>{notify(`scenario:${message}`,status,message);dayPage?.told(status,message);},
  onCapture:name=>liveGlobe?.captureImage(name) ?? false,
  // The files of a single flight are named by their time; those of a day by the day's.
  fileName:()=>singleFlightBar?.shown?'aerodt_flight_'+new Date(Date.now()-new Date().getTimezoneOffset()*6e4).toISOString().slice(0,19).replace(/[-:]/g,'').replace('T','_'):'',
  onRecord:(action,name)=>action==='start'?(liveGlobe?.startRecording(name) ?? false):(liveGlobe?.stopRecording() ?? false),
  // While a day is on the map the live traffic is not, so the layer chips would
  // be reporting on something that is not there.
  onOpen:()=>{document.body.setAttribute('data-scenario','open');liveGlobe?.ownSource?.('scenario');
    syncReplayDisplay(planPanel,planPanel.plan);liveGlobe?.setScenarioPassengers?.(true);paintClock();dayPage?.opened();},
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
    syncReplayDisplay(planPanel,planPanel.displayedPlan);dayPlan.forgetPlan();dayPage?.closed();}});
twinClockMillis=()=>scenarioControl.clockMillis();
// Being handed one aircraft of the running day. The panel only chooses; the
// session that follows is the same manual flight as any other, told which
// airframe it is instead of which saved plan.
// Up from the moment the day hands an airframe over until the seat is ready, so
// the socket handshake, the model load and the camera being placed all happen
// behind one surface instead of in front of the operator.
const cockpitEntry=new CockpitEntryScreen({document,window});
const vertiportName=id=>liveGlobe?.vertiportLayer?.records?.get?.(id)?.name??id;
// The aircraft of the running day that is flown from here, as the bar names it.
let manualShown=null;
const manualAssignment=new ManualAssignmentPanel({
 api:{
  offers:()=>getJSON('/api/simulation/scenario/manual/offers'),
  assign:body=>sendJSON('POST','/api/simulation/scenario/manual/assign',body),
  release:body=>sendJSON('POST','/api/simulation/scenario/manual/release',body)},
 notify:(status,message)=>notify('manual-assign',status,message),
 place:vertiportName,
 onAssigned:async assignment=>{
  const {flight,aircraft_id}=assignment;
  manualShown={name:flight?.flight_id??aircraft_id,from:vertiportName(flight?.origin)??'',to:vertiportName(flight?.destination)??''};
  const named=id=>id&&interiorText(vertiportName(id));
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
// The first look at a day is at a deck with aircraft on it.
function focusPlanVertiport(record,{opening=false}={}){
  liveGlobe?.flyToVertiport(record.layout?.frame ?? record,520,{instant:Boolean(opening&&scheduleCover?.active)});
}
// The day of many aircraft as it is asked for: its settings, its timetable, and its way onto the map.
const dayPlan=new DayPlan({api:demandApi,plans:scenarioApi,document,notify:(status,message)=>{notify(`demand:${message}`,status,message);dayPage?.told(status,message);},
  onChange:what=>dayPage?.changed(what),withFlightView:enter=>prepareMultiView(enter),
  controlOpen:()=>Boolean(scenarioControl.isOpen || scenarioControl.openPending || scenarioControl.closePending),
  applyBlocked:()=>planPanel.displayedPlan||planPanel.building ? '열려 있는 비행 종료 뒤 시작 가능'
    :manualFlight.running ? '직접 조종 종료 뒤 시작 가능' : '',
  // Loading a day does not hand the map over to it: it only tells the map how
  // big each cabin is drawn, so the fleet is the right size the moment the
  // operator does hand it over.
  onPlanLoaded:answer=>{liveGlobe?.setModelSpans(answer?.schedule?.model_spans);},
  // A single flight already on screen has the globe, and a day opening beside it would put two sets of aircraft on one map.
  onControlPanel:async plan=>{
    if(planPanel.displayedPlan)throw new Error('열려 있는 비행 종료 뒤 시작 가능');
    const status=await scenarioControl.open(plan.scenario_id);
    if(!status)throw new Error('운항 제어 연결 실패, 다시 시작 필요');
    schedulingProgress.close();
    return status;
  },
  onFocus:focusPlanVertiport});
// A window that opens needs the frame: 전체 화면 (shell/stage_only.js) ends.
const focusMode={set:on=>toggleStageOnly(document,on)};
document.addEventListener('aerodt-stage-only',({detail:{on}})=>{
  // The stage alone starts following whatever is selected, but never re-frames a cockpit or an external camera that is
  // already riding with it: that reads as the view running away from the thing being watched.
  if(on&&liveGlobe&&!liveGlobe.cockpit?.active&&!liveGlobe.tracking&&!liveGlobe.approaching)liveGlobe.focus(true);
});
let replayPresentation=null,replayTrajectory=null;
// Entering manual flight takes the workspace apart: the dashboard is minimised,
// the plan and Simulation windows are put away, the flight is picked. Leaving
// has to put back exactly what it moved and nothing else -- a window the
// operator had already minimised themselves stays that way.
let manualStowed=[],manualWorkspaceTask=null,manualScenarioWasOpen=false,manualFleetActive=false;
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
// A flight on the map, by hand or played back, moves with the map's pictures (picture_steps.js).
const pictures=new PictureSteps();
const manualFlight=new ManualFlightSession({
 pictures,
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
   manualScenarioWasOpen=Boolean(scenarioControl.isOpen&&!scenarioControl.minimised);
   if(manualScenarioWasOpen)scenarioControl.setMinimised(true);
   manualWorkspaceTask=mainWorkspace.active?.node??null;
   if(manualWorkspaceTask)mainWorkspace.minimize();
   manualStowed=[];
   for(const entry of windowWorkspace.entries.values())
     if(entry.title.textContent==='Simulation'&&!entry.minimized){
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
     dayPage?.panel?.panel.close();
     singleFlightBar?.show({kind:'day',...manualShown});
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
   rememberHandFlight();
   liveGlobe?.cockpit?.exit();
   manualFlight.panel.close();
   const wasFleet=manualFleetActive;manualFleetActive=false;
   if(wasFleet){singleFlightBar?.hide();dayPage?.panel?.panel.open();}
   liveGlobe?.entityScene?.setManualSample(null,null);
   manualFlight.sample=null;
   for(const node of manualStowed)windowWorkspace.reveal(node);
   manualStowed=[];
   if(manualWorkspaceTask)mainWorkspace.reveal(manualWorkspaceTask);
   manualWorkspaceTask=null;
   if(manualScenarioWasOpen&&scenarioControl.isOpen)scenarioControl.setMinimised(false);
   manualScenarioWasOpen=false;
   // The day handed the airframe back when the socket closed; the panel that
   // chose it follows rather than holding a stale assignment.
   manualAssignment.setRequest({want:false});
   if(!wasFleet){planPanel.clearFlight();leaveFlight();}
 },
 // After the landing: the same flight once more, or its row in 비행 기록.
 onAgain:()=>flyByHandAgain(),
 onRecords:()=>{flightCameFrom='flight_records';manualFlight.stop();},
 notify:message=>notify('manual-flight','warning',message),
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
   else if(action==='control_settings')openSettings('control');
   else if(action==='view_reset')liveGlobe?.resetLook();
   else if(action==='device_lost')notify('manual-flight','warning','조이스틱 연결 끊김, 스로틀 유지, 조종 입력 중립');
   else if(action==='device_absent')notify('manual-flight','warning','조이스틱 미감지, 설정 창에서 스틱 버튼 한 번 누르기 (사유는 설정 창에 표시)');
 }
});
manualFlight.groundAt=at=>groundAt(at?.longitude,at?.latitude);
// A planned flight flown by hand leaves no recording on the server: the list of flights keeps what it came to
// (mission/flight_log.js). The records of the server belong to one tab: the numbers of a flight that flew itself are kept here too.
let handFlight=null,flyByHandAgain=()=>{};
function rememberHandFlight(){
  const flown=handFlight,{sample,panel}=manualFlight;
  handFlight=null;
  if(!flown||!sample||!panel.flown?.metres)return;
  void import('../../solutions/aam/flight_simulation/ui/mission/flight_log.js').then(({rememberFlight})=>rememberFlight({...flown,way:'plan',control:'manual',
    seconds:panel.flown.seconds,metres:panel.flown.metres,battery:sample.battery_pct,end:sample.airborne?'left':'landed',at:Date.now()},window));
}
function keepPlannedFlight(request,aircraft){
  const {run,plan,controls}=planPanel,totals=run?.totals??plan?.totals,place=port=>'vertiport_'+port.toLowerCase();
  if(!run?.run_id||!totals)return;
  void import('../../solutions/aam/flight_simulation/ui/mission/flight_log.js').then(({rememberFlight})=>rememberFlight({way:'plan',control:'auto',modelId:request.visual_asset_id,name:aircraft?.name,
    from:place(request.from_vertiport),to:place(request.to_vertiport),passengers:request.passengers,seconds:controls.duration-controls.from,metres:totals.air_distance_m??run.summary?.distance_m,battery:totals.battery_landing_pct,
    end:'landed',at:Date.now(),runId:run.run_id},window));
}
window.addEventListener('pagehide',()=>manualFlight.destroy(),{once:true});
// One single flight on the map takes the map's bar as a flight room does (single_flight_bar.js): made with the
// sidebar, told here whenever the flight on the map changes. The names are the single flight list's own.
let singleFlightBar=null;
// Between the instruments of the cockpit the strip is small (flight_strip.js compact).
const seatStrips=()=>{const seated=Boolean(liveGlobe?.cockpit?.active);planPanel.controls.setSeated(seated);manualFlight.panel.setSeated(seated);};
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
  const view=id=>{
    const globe=liveGlobe;
    if(!globe||(id!=='map'&&!views().includes(id)))return false;
    if(id==='pilot'){
      if(globe.cockpit?.active)return true;
      if(single()){
        planPanel.setFollowing(true);
        if(globe.cockpit?.requestEntry(performance.now(),{single:true}))return true;
      }else if(!$('cockpit-view').disabled){$('cockpit-view').click();return true;}
      notify('flight-view','warning','현재 기체 조종석 열기 불가');
      return false;
    }
    const seated=globe.cockpit?.active,from=currentView();
    // Out of the seat to behind the aircraft the cockpit is heard by itself (cockpit_view.js requestExterior).
    if(from!==id&&(!seated||(id!=='chase'&&id!=='map')))soundCue(...viewCue(from,id));
    if(changesAtOnce(from,id)){fadeView(veil);globe.world?.exposure?.another?.();}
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
    if(manualFlight.running)manualFlight.panel.focusControls();
    return true;
  };
  const chase=way=>{
    const applied=liveGlobe?.setFollowStyle(way);
    if(!applied)return;
    try{localStorage.setItem(FOLLOW_STYLE_KEY,applied);}catch{}
    if(currentView()!=='chase')view('chase');
  };
  // P, C and V act on whatever flies on the map: a flight by hand, a flight that flies itself or a day, whose console
  // has the same three buttons.
  const pause=()=>{
    if(operationsWatch)operationsWatch.playPause();
    else if(manualFlight.running)manualFlight.control(manualFlight.panel.input.active?'pause':'resume');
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
    panel:id=>cabin()?.camera.lookAtPanel(id),units:id=>cabin()?.panel.setUnits(id),light:id=>{const panel=cabin()?.hardware;if(panel)panel.brightness=id;},people:()=>cabin()?.panel.occupantsButton?.click(),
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
      if(act){if(flown||single()||scenarioControl.isOpen||operationsWatch){event.preventDefault();act();}return;}
      const id=viewKey(event.code,views());
      if(id){event.preventDefault();view(id);}
      // Home: straight ahead again, in the seat and behind the aircraft.
      else if(event.code==='Home'&&(liveGlobe?.cockpit?.active||followed())){event.preventDefault();liveGlobe.resetLook();}
    },
    // Space is the blue step of the strip, as in a flight room, whatever button or switch was used last.
    space(event){
      if(event.code!=='Space'||!manualFlight.running||typing(event)||covered())return;
      event.preventDefault();event.stopPropagation();
      if(event.type==='keydown'&&!event.repeat)manualFlight.panel.pressNext();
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
  const named=flownName(shown,owner.run);
  liveGlobe?.flightLayer?.setFlightName(named);
  singleFlightBar.show({kind:flightCameFrom==='flight_records'?'replay':'plan',name:named||(shown.vehicle?.label??''),
    from:shown.departure?.name??'',to:shown.arrival?.name??''});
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
  if(panel==='single')dayPage?.close();else dayPage?.open(panel==='multi'?'day':'results');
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
  const layer=liveGlobe.vertiportLayer,decks=[...layer?.records?.entries()??[]].map(([id,{layout:{frame}}])=>({latitude:frame.latitude,longitude:frame.longitude,top:layer.deckTop(id)}));
  return groundUnder({latitude,longitude},globe.getHeight(globalThis.Cesium.Cartographic.fromDegrees(longitude,latitude))??null,decks);
}
let planPanel=createPanel(PlanPanel,{api:planApi,setTimer:step=>pictures.request(step),clearTimer:id=>pictures.cancel(id),groundAt:at=>groundAt(at?.longitude,at?.latitude),departure,onManual:args=>manualFlight.start(args),onManualStop:()=>manualFlight.stop(false),onDismiss:()=>singleFlightBar?.actions.back(),onRecords:()=>openRecords(),twinBusy:()=>scenarioControl.isOpen?'다중 운용 종료 뒤 새 비행과 기록 재생 가능':null,notify:(status,message)=>notify(`plan:${message}`,status,message),
  isReplay:()=>flightCameFrom==='flight_records',
  onPlan:plan=>{liveGlobe?.showFlightPlan(plan);if(!plan)liveGlobe?.clearHover();flightWeather?.setSingle(plan);syncReplayDisplay(planPanel,plan);if(!plan)replayPresentation?.update(null);},
  onSample:sample=>{liveGlobe?.moveFlight(sample);replayPresentation?.update({plan:planPanel.plan,run:planPanel.run,sample});},
  onFollow:(sample,options)=>{if(sample)liveGlobe?.followFlight(sample,options);else liveGlobe?.releaseFlight();},
  // The designed heights are stood on the terrain and the decks the map has,
  // so the flight follows the route exactly as it was drawn.
  groundHeights:async(points,{signal}={})=>{
    await mapForFlight;
    return liveGlobe?liveGlobe.groundHeights(points,{failed:null,signal}):null;
  },
  requireTerrain:true,
  // A record shown again on the open map has no cover over it, a flight started from its page does (flightOnMap).
  waitForScene:async({signal,onStage})=>{
    const globe=liveGlobe;
    await globe.waitForFlightView({signal,inView:!mapForFlight,isCurrent:()=>globe===liveGlobe,onStage});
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
// 연구실, 수신 자료 stands without a field entered: what it lists is AAM's.
const libraryApi=scopedLibraryApi(browserDisplay.api,()=>activeDomain??(document.querySelector('.live-sources')?'uam':null));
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
// Into the terminal building of a vertiport, from its card (terminal_visits.js). terminalHeld: why not just now, or ''.
let terminalEntry=null;
const terminalHeld=()=>manualFlight.running||deckWalk?.walking?'직접 조종 중':liveGlobe?.cockpit?.active?'조종석 시점':mapViews.actions.filmed()?'녹화 중':'';
async function visitTerminal(id){
  const globe=liveGlobe,held=terminalHeld();
  if(!globe||terminalEntry||globe.terminalWalk?.active)return;
  if(held)return notify('terminal-walk','warning',held);
  const controller=terminalEntry=new AbortController(),leave=()=>controller.abort();
  window.addEventListener('hashchange',leave,{once:true});
  try{
    const {visitOperatingTerminal}=await import('../../solutions/aam/integrated_operations/ui/operations/terminal_visits.js');
    if(!await visitOperatingTerminal({globe,id,signal:controller.signal,translate:interiorText,
      watch:()=>operationsWatch,scenario:()=>scenarioControl,single:()=>planPanel,
      readSchedule:operatingReads.schedule,request:getJSON})&&!controller.signal.aborted)notify('terminal-walk','warning','실내 없음');
  }catch{
    if(!controller.signal.aborted)notify('terminal-walk','error','실내 열기 실패');
  }finally{
    window.removeEventListener('hashchange',leave);terminalEntry=null;
  }
}
const vertiportPanel=createPanel(VertiportPanel,{document,carrierFocus:operationsFocus,onFocusAircraft:id=>operationsFocus.aircraft(id),api:{list:operatingApi.list,vertiportSchedule:operatingApi.schedule,visitTerminal,terminalHeld,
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
let detailDrawerOpen=false;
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
  if(!missionId||!missionDetail){selectionPanel.setMission(null);return;}
  const stand=missionDetail.state?.vertiport;
  const standPortName=stand&&!missionDetail.state.flight_id&&liveGlobe?.vertiportLayer?.records?.get(stand)?.name;
  const detail=standPortName?{...missionDetail,standPortName}:missionDetail;
  selectionPanel.setMission({...detail,paths:pathsText()});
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
// What an aircraft of the running day can unfold, as in 실시간 모니터링: who flies around it, and its camera.
const dayAround={scope:null,snapshot:null,see(snapshot){this.snapshot=snapshot;if(this.scope?.isOpen!==false)this.scope?.observe(snapshot);}};
function dayFolds(document){
  let eye=null;
  const chosen=()=>liveGlobe?.items?.get(liveGlobe.selected)?.entity??null;
  return [{id:'traffic',label:'주변 교통',open:body=>{
    const scope=dayAround.scope??=new RiskRadar({document,getJSON,currentOnly:()=>true});body.append(scope.embed(body));
    if(dayAround.snapshot)scope.observe(dayAround.snapshot);scope.select(chosen());scope.open();
  },close:()=>dayAround.scope?.hide()},
  {id:'camera',label:'카메라',open:body=>{
    const entity=chosen(),workspace={manage:root=>{body.append(root);return {minimized:false,shell:body};},reveal(){},release(){}};
    eye??=new AircraftCameraPanel({document,workspace,globe:liveGlobe,Camera:AirframeCamera,intruders:null});if(entity)eye.select(entity,{selected:true});
  },close:()=>eye?.select(null)}];
}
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

const launchedWindows=installWindowLaunchers({document,workspace:windowWorkspace,mainWorkspace,focusMode,
 sources:{scenarioControl,predictionPanel,operationsAnalysis,pilotPanel,vertiportPanel,psuPanel,decisionPanel,psuDeckView,aiModelLibrary,riskRadar,
 libraryPanel,livePanel,simulationPanel,routePanel,planPanel,stakeholderPanel},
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
  if(operationsWatch)return;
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
  onChange:()=>{}});
const flightScene=missionScene(sceneSettings),mapSceneChoices=flightScene.choices;
const sceneLookControl=sceneLookSetting({document,extension:flightWeather,choices:mapSceneChoices,
  normalize:sceneLook,defaults:DEFAULT_SCENE_LOOK});
// What the map has to set, in the one settings window (view_settings_window.js): how the scene is drawn sits with the
// other graphics settings, not with the weather (scene_look_settings.js parts), and what is set once is folded away.
const lookRow=sceneLookControl.row,graphicsPart=sceneLookControl.parts.graphics;
const mapSettings=offerViewSettings(document,{
  environment:lookRow,
  graphics:[graphicsPart,...cityRows.rows],
  details:[$('display-storage-note'),mapLabelSetting.row,providerRows.terrain.row,providerRows.imagery.row,providerRows.buildings.row],
  control:manualFlight.panel.settingsRows(),
  opened:()=>{$('settings').setAttribute('aria-expanded','true');manualFlight.panel.settingsOpened();},
  closed:()=>{$('settings').setAttribute('aria-expanded','false');manualFlight.panel.settingsClosed();}});
const settingsHome=mapSettings.groups.environment;
const mapWeather=weatherDialog({document,control:sceneLookControl,home:settingsHome});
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
// flies in (flight_weather.js air) and the sky it is drawn with. 실시간 모니터링 has its own, of the observed weather.
const weatherCard=weatherReadout(document,()=>mapWeather.open());
weatherCard.button.id='flight-weather-card';weatherCard.button.hidden=true;document.body.append(weatherCard.button);
function paintWeatherCard(){
  const wind=operationsWatch||!operationsMap.active?null:flightWeather.air(),node=weatherCard.button;
  if(node.hidden===Boolean(wind))node.hidden=!wind;
  if(!wind)return;
  const look=sceneLookControl.value,language=document.documentElement.lang==='en'?'en':'ko',{time,weather}=mapSceneChoices;
  const sky=[time[look.time],weather[look.weather]].map(item=>interiorText(item.label)).join(', ');
  weatherCard.update(wind,skyReadout(look,sky,language),language==='en'?'Applied to flight':'비행에 적용',language);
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
  const {CockpitView}=await cockpitSeat;report('library',deferGlobe?'작업 화면 준비 중':'3D 지도 준비 중…');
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
  const globe=new LiveGlobe(globalThis.Cesium,'globe',{reducedMotion,resting:deferGlobe,onHover:(entity,pointer,airspace)=>selectionPanel.hover(entity,pointer,airspace),opening:browserDisplay.opening,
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
    // The monitored day tells everything about an aircraft in its one panel.
    if(operationsWatch){
      cameraTarget=entity;operationsWatch.select(entity);
      updateAttribute($('track'),'aria-pressed',globe.detailsTracked());followMission(entity);
      return;
    }
    // An aircraft of the running day is told in the page's one panel.
    if(!manualFlight.running&&dayPage?.select(entity)){
      cameraTarget=entity;updateAttribute($('track'),'aria-pressed',globe.detailsTracked());followMission(entity);
      return;
    }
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
  window.addEventListener('pagehide',()=>{selectionPanel.destroy();globe.destroy();},{once:true});
  liveGlobe=globe;
  globe.pictures=pictures;
  // Choose the camera and the sky before the first frame requests local
  // terrain and city imagery. Satellite monitoring starts above Earth.
  if(spaceBoot)earthView(globe);
  // On a direct operations link start metadata while the cover still owns
  // the map. Studios and the home page never pay for this request.
  if(operationsBoot)globe.terrain?.start();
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
  aircraftCamera=new AircraftCameraPanel({document,workspace:pictureWindow({document,stage:()=>$('map-stage'),storage:localStorage}),globe,Camera:AirframeCamera,intruders,perception});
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
  globe.cockpit=new CockpitView({weather:{validate:departureSample,station:lookStation,presets:SCENE_WEATHER},setPanelState:applyPanelState,onViewChange:()=>{seatStrips();manualFlight.panel.focusControls();},globe,Camera:CockpitCamera,Cadence:FrameCadence,Throttle:CockpitThrottle,Stick:CockpitStick,screenCorners,screenTransform,readMission:id=>id===missionId?missionDetail:null,readClock:id=>id?.startsWith('scenario:')?scenarioControl.status:null,readControls:()=>manualFlight.readControls(),readManual:()=>({sample:manualFlight.sample,plan:manualFlight.plan}),readPsu:()=>manualFlight.readPsu(),onPsu:kind=>manualFlight.requestPsu(kind),onControl:(action,value)=>manualFlight.control(action,value),onGround:action=>action==='crew_in'?deckWalk.board():manualFlight.ground(action)});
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
      if(!entity||detailDrawerOpen)selectionPanel.show(entity);if(!entity)detailDrawerOpen=false;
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
  globe.onVertiportPick=id=>{void (operationsWatch?operationsWatch.openPort(id,PRESSED_ON_THE_MAP):dayPage?.openPort(id)||vertiportPanel.showInfo(id,PRESSED_ON_THE_MAP));};globe.onVertiportPlaced=(id,info)=>simulationPanel.groundPlaced(id,info);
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
    const drawn=(!activeDomain&&spaceBoot)||activeDomain==='satellite'?{...look,style:'space'}:look;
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
  const prepareImagery=firstMapView(()=>globe.imagery());
  if(!deferGlobe){
    loadingScreen.setStatus('지도 영상 불러오는 중…');
    await prepareImagery();
    if(globe.imageryStatus==='ready')report('imagery','지형 데이터 준비 중');
  }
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
        riskRadar.observe(snapshot);dayAround.see(snapshot);workWindows?.observe(snapshot);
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
    workWindows?.setAssets(results[0].value);selectionWindows?.setAssets(results[0].value);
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
    await prepareImagery();
    if(!deferGlobe)loadingScreen.setStatus('지도 그리는 중…');
    // The watch starts over the region. A sweep down to a deck would
    // displace the overview tiles while their programs are being linked.
    if(!handheld()&&!window.aerodtSoftware&&startRoute.domain!=='satellite'&&!watchBoot)await globe.warmUpShaders();
    if(startupController.signal.aborted)throw new Error('화면 준비 취소');
    if(!window.aerodtSoftware){
      if(!deferGlobe)loadingScreen.setStatus('화면 품질 최적화 중');
      await displayQuality.calibrate({signal:startupController.signal});
    }
    if(startupController.signal.aborted)throw new Error('화면 준비 취소');
    if(!deferGlobe)report('display','이 PC의 화면 해상도 맞춤 완료');
    // Calibration may resize the buffer. Check that final view under its
    // cover. AAM opening from home has its own check with the fleet below.
    if(deferGlobe&&operationsMap.active)return globe.waitForDeckTerrain();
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
  // The home screen and the studios cover the whole map. While one is up and nothing is
  // being prepared behind it, the map is not drawn, its live stream is held and the UAM
  // polling and sound behind it wait (shell/map_rest.js). Taking the cover away wakes it.
  const mapRest=new MapRest({initiallyCovered:deferGlobe,apply:rested=>{
    mapRested=rested;markWorkspace(document,rested);
    operationsWatch?.setResting(rested);
    if(scenarioControl.isOpen)dayPage?.mark(scenarioControl.status);
    if(rested)probe?.idle({mapOnly:true});
    globe.setResting(rested);client.setPaused(document.hidden||rested);
    if(!rested){lastReceived=Date.now();client.start();}
    watchWhileVisible();entitySound?.setResting?.(rested);
  }});
  const coverWatch=new MutationObserver(()=>{
    const covered=mapCovered();
    // The buttons of the map take no key and are read by nobody while a page stands over them (shell.css). Home is a
    // modal dialog and does this by itself.
    document.documentElement.toggleAttribute('data-map-under',!$('studio-shell').hidden);
    $('globe').inert=!$('studio-shell').hidden;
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
  let spaceSettings=null,satelliteBar=null;
  window.addEventListener('pagehide',()=>spaceSettings?.destroy(),{once:true});
  let flightProfiles;
  const activateDomain=async id=>{
    // The map is drawn behind the cover while the domain is prepared; another domain's
    // studios are let go, not kept waiting (shell/map_rest.js, shell/studio_shell.js).
    const releaseMap=mapRest.hold();
    try{
    studioShell.releaseOtherDomains(id);
    coverDomain();
    if(id==='uam'&&results[0].status==='fulfilled'){
      flightProfiles??=loadCockpitProfiles(results[0].value,
        url=>getJSON(url,{signal:startupController.signal,timeoutMs:2500}));
      globe.entityScene.prepareFlightAssets(flightProfiles);
    }
    try{await ensureSharedMap();}
    catch(error){hideDomainReveal();throw error;}
    activeDomain=id;document.body.dataset.domain=id;
    client.setUrl(liveUrl(id));
    const uam=id==='uam',profile=DOMAINS[id];
    $('reset').setAttribute('aria-label','전체 보기');
    $('reset').title='전체 보기';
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
        if(appSidebar?.topbar)satelliteBar??=new SatelliteMapBar({document,frame:appSidebar.topbar.frame('satellite'),menu:entityMenus.satellite,workspace:satelliteWorkspace});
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
    onHome:()=>{soundCue('trn.leave');void go('#/home');},
    onPlanned:(item,stage,solution)=>{focusMode.set(false);plannedPages.open(item,stage,solution);}});
  const stopWatch=()=>{
    dayPage?.close();
    if(!operationsWatch)return;
    const previous=operationsWatch;
    operationsWatch=null;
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
      title:en?'Fleet operations':'다중 운용',label:en?'Checking the timetable…':'운항 시간표 확인 중…'});
    scheduleCover=cover;
    const release=mapRest.hold();
    try{
      destinationLoading.update({phase:'ready'});
      cover.mapStage('setup');
      const opened=await enter();
      if(!opened || !cover.active || !scenarioControl.isOpen)return opened;
      const {scenario_id,aircraft}=scenarioControl.status;
      const current=()=>cover.active && activeDomain==='uam' && scenarioControl.isOpen
        && scenarioControl.status?.scenario_id===scenario_id;
      cover.mapStage('routes');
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
  let highFidelityCover;
  const firstFlightShare=()=>flightLaunch?loadingScreen.takeShare():0;
  // Each page's code by what it opens. The studios are made from these, and a domain's loading
  // screen loads them ahead (shell/domain_loading.js): the same addresses, fetched once.
  const pageModules={
    flight_plan:()=>import('../../solutions/aam/flight_simulation/ui/mission/mission_page.js'),
    flight_records:()=>import('../../solutions/aam/integrated_operations/ui/planning/records_page.js'),
    operations_watch:()=>import('../../solutions/aam/integrated_operations/ui/integrated_operations/operations_watch.js'),
    ...studyModules,
    infrastructure:()=>import('../../solutions/aam/integrated_operations/ui/comm_studio/comm_studio.js'),
    link_test:()=>import('../../solutions/aam/integrated_operations/ui/live_twinning/link_test_studio.js'),
    vehicle_monitor:()=>import('../../solutions/aam/integrated_operations/ui/live_twinning/vehicle_monitor_studio.js'),
    operational_twin:()=>import('../../solutions/aam/integrated_operations/ui/operational_twin/operational_twin_studio.js'),
    landing_assist:()=>import('../../solutions/aam/integrated_operations/ui/landing_assist/landing_assist_studio.js'),
    live_sources:()=>import('../../solutions/aam/integrated_operations/ui/live_twinning/live_sources_studio.js'),
    sdc_hybrid:()=>import('../../solutions/satellite/verification/ui/sdc/operations/sdc_operations_studio.js'),
    sdc_sync:()=>import('../../solutions/satellite/verification/ui/sdc/sync/sdc_sync_studio.js'),
    isdc_concept:()=>import('../../solutions/satellite/verification/ui/isdc_concept/concept_sheet_studio.js'),
    drone_flight:()=>import('../../solutions/aam/flight_simulation/ui/drone_studio.js'),
    drone_reality_view:()=>import('../../solutions/aam/flight_simulation/ui/reality_view/studio.js'),
    vehicle_vdt:()=>import('../../solutions/aam/aircraft_analysis/ui/vehicle_vdt/flight_sim_studio.js'),
    drone_conventional:()=>import('../../solutions/aam/flight_simulation/ui/drone_studio.js'),
    flight_lab:()=>import('../../solutions/aam/aircraft_analysis/ui/studio.js'),
    flight_design:()=>import('../../solutions/aam/aircraft_design/ui/designer.js'),
    // Library: every 3D model this installation keeps, on a lit stage (user request 2026-11-25).
    model_gallery:()=>import('../../solutions/cinema/studio/ui/entry.js')
  };
  const flightInputs=()=>missionInputs(()=>home.catalog??requestSolutions(),home.language,flightScene);
  const missionActions={
    busy:()=>dayOpen(),onReturn:()=>returnToDay(),
    startFree:({solution,item,panel},choice)=>go(formatRoute({view:'workspace',domain:solution.domain,solution:solution.id,item:item.id,panel:panel??undefined}),choice),
    startPlan:(request,aircraft)=>startPlannedFlight(request,{aircraft}),
  };
  const mountStudio=options=>firstStudio?firstStudio.shell.configure(options):new StudioShell(options);
  const studioShell=mountStudio({document,root:$('studio-shell'),directory:$('home'),
    pages:{
      // Every flight is made on 임무 생성 and flown elsewhere: in a flight room without a destination, on the map with one.
      // What a planned flight recorded is read on a page and played on the map.
      flight_plan:(host,item,initialModel)=>pageModules.flight_plan()
      .then(({MissionPage})=>new MissionPage({document,window,host,language:home.language,
        choice:initialModel,service:flightInputs(),...missionActions}).start()),
      flight_records:host=>Promise.all([pageModules.flight_records(),import('../../solutions/aam/flight_simulation/ui/mission/flight_log.js')])
      .then(([{RecordsPage},{flightLog,forgetFlight}])=>new RecordsPage({document,window,host,language:home.language,busy:dayOpen,onReturn:returnToDay,
        service:{runs:signal=>planApi.runs(signal),states:id=>planApi.states(id),options:()=>planApi.options(),place:interiorText,
          flights:()=>flightLog(window),forget:flight=>forgetFlight(flight,window),remove:id=>planApi.remove(id),choices:flightInputs().choices},
        onReplay:(run,shown)=>startReplay(run,shown),onFly:mission=>go(FIRST_PAGE.aam,mission),onPlan:()=>openFlightPage('flight_plan')}).start()),
      ...studyPages,
      infrastructure:host=>pageModules.infrastructure()
      .then(({CommStudio})=>new CommStudio({document,window,host}).start()),
      link_test:host=>pageModules.link_test()
      .then(({LinkTestStudio})=>new LinkTestStudio({document,window,host}).start()),
      vehicle_monitor:host=>pageModules.vehicle_monitor()
      .then(({VehicleMonitorStudio})=>new VehicleMonitorStudio({document,window,host}).start()),
      operational_twin:host=>pageModules.operational_twin()
      .then(({OperationalTwinStudio})=>new OperationalTwinStudio({document,window,host}).start()),
      // OperationalTwin's landing assist: cabin display, training, verification (ADR 20261123_uam_landing_assist).
      // 연구실, 수신 자료: the twin's receiving panel and the library, two views of one page.
      live_sources:host=>pageModules.live_sources()
      .then(({LiveSourcesStudio})=>new LiveSourcesStudio({document,host,live:livePanel,library:libraryPanel,
        // The stream of the map carries the field that is entered; this page asks for AAM's own while it is open.
        stream:handlers=>new WorkerTrackingClient({...handlers,url:workspaceUrl(new URL(`${location.protocol==='https:'?'wss:':'ws:'}//${location.host}/ws/live?scope=uam`)).href})}).start()),
      landing_assist:host=>pageModules.landing_assist()
      .then(({LandingAssistStudio})=>new LandingAssistStudio({document,window,host}).start()),
      // Satellite domain: the SDC verification environment (ADR 20261119_sdc_verification_twin).
      sdc_hybrid:host=>pageModules.sdc_hybrid()
      .then(({SdcOperationsStudio})=>new SdcOperationsStudio({document,window,host,hybrid:true}).start()),
      sdc_sync:host=>pageModules.sdc_sync()
      .then(({SdcSyncStudio})=>new SdcSyncStudio({document,window,host}).start()),
      isdc_concept:host=>pageModules.isdc_concept()
      .then(({ConceptSheetStudio})=>new ConceptSheetStudio({document,window,host}).start()),
      drone_flight:(host,item,initialModel)=>pageModules.drone_flight()
      .then(({DroneStudio})=>new DroneStudio({document,window,host,initialModel}).start()),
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
            highFidelityCover=covers.open('vdt',{language,modelUrl,portrait,cancel,visual,
              initialShare:firstFlightShare(),
              title:language==='en'?'Flight simulation':'비행 시뮬레이션',
              label:language==='en'?'Checking aircraft setup…':'기체 설정 확인 중…'});
          },
          say(text,share,ready){
            highFidelityCover?.flightProgress(share,ready);
          },
          hide(){highFidelityCover?.close();highFidelityCover=null;}},
        openFlight:async(flightHost,prepared,onConfigure)=>{
          const {DroneStudio}=await pageModules.drone_flight();
          return new DroneStudio({document,window,host:flightHost,family:'vdt',prepared:prepared.test?prepared:{...prepared,mission:kp2Mission},onConfigure}).start();
        }}).start()),
      drone_conventional:(host,item,initialModel)=>pageModules.drone_conventional()
      .then(({DroneStudio})=>new DroneStudio({document,window,host,family:'conventional',initialModel}).start()),
      // 연구실 behind its code: its rooms as pictures.
      research_list:host=>import('./shell/research_page.js')
      .then(({ResearchPage})=>new ResearchPage({document,host,tasks:()=>researchTasks(home.catalog,home.language)}).start()),
      flight_lab:host=>pageModules.flight_lab()
      .then(({FlightLab})=>new FlightLab({document,window,host,language:home.language}).start()),
      flight_design:host=>pageModules.flight_design()
      .then(({FlightDesigner})=>new FlightDesigner({document,window,host,language:home.language}).start()),
      // Cinema reads the same vertiport list as the flight planner. Opening it never starts a flight.
      model_gallery:(host,item)=>pageModules.model_gallery()
      .then(({openGallery})=>openGallery({document,window,host,item,sidebar:appSidebar}))},
    // A phone or tablet browser closes a page that holds several studios' scenes at once: there, only the one in hand stays.
    keep:handheld()?HANDHELD.keptStudios:Infinity,
    sidebar:()=>appSidebar,
    onBack:()=>go('#/home'),
    // A studio carries the sidebar; leaving it hands the sidebar back to the map workspace, if one is open.
    onOpen:(solution,item,panel)=>appSidebar?.show({surface:'studio',solution,item,panel}),
    onSelect:(solution,item)=>writeAddress(solution,item),
    onClose:()=>{
      if(entered&&mapContext){addressBelow();appSidebar?.show(mapContext);}
      else appSidebar?.hide();
    }});
  window.addEventListener('pagehide',()=>studioShell.destroy(),{once:true});
  const writeAddress=(solution,item,panel)=>writeRoute({view:'workspace',domain:solution.domain,solution:solution.id,item:item.id,panel});
  // Home stands over whatever is open, with an address of its own; the page under it has its address back on the way back.
  // Cinema draws all the time: it rests while home stands over it.
  const restCinema=resting=>{const cinema=studioShell.isOpen&&studioShell.current==='model_gallery';studioShell.asleep=resting&&cinema;if(cinema)studioShell.opened.get('model_gallery')?.studio?.[resting?'deactivate':'activate']?.();};
  $('home').addEventListener('close',()=>restCinema(false));
  // 연구실 is locked again when its list is left for a page outside it.
  const leaveLab=()=>{if(studioShell.isOpen&&studioShell.current==='research_list')lockResearch();};
  let titleBelow='AerODT';
  const goHome=()=>{leaveLab();if(!home.isOpen)titleBelow=document.title;document.title='AerODT';writeRoute({view:'home'});restCinema(true);home.show();};
  const addressBelow=()=>{
    const {solution,item,panel}=studioShell.isOpen?{...studioShell.visit,solution:studioShell.solution,item:studioShell.item}:mapContext??{};
    if(solution)writeRoute({view:'workspace',domain:solution.domain,solution:solution.id,item:item?.id,panel});
  };
  // The page above an inner page: 임무 생성 above a flight room, the list of 연구실 above its rooms.
  const goAbove=(solution,item)=>void go(pageBack(home.language,solution,item)?.address??'#/home');
  const openDroneStudio=async(solution,item,initialModel)=>{
    if(item.opens==='drone_flight'&&!initialModel)initialModel=wantedDesign(window,'drone');
    if(operationsLoading.open)return;
    initialModel??=await lastFlight('free',item.opens);
    const language=home.language;
    const back=()=>{studioShell.close();goAbove(solution,item);};
    const cover=covers.open('drone',{language,modelUrl:initialModel?.modelUrl,
      initialShare:firstFlightShare(),
      runway:item.opens==='drone_conventional',
      title:workspaceLabel(language,solution,item),cancel:back,
      label:language==='en'?'Loading the aircraft and terrain…':'기체와 지형 불러오는 중…'});
    if(initialModel?.preview)cover.preview(initialModel.preview);
    // A design saved since this room was opened is not on its list: the room is made anew with it.
    const id=initialModel?.modelId??initialModel,kept=studioShell.opened.get(item.opens)?.studio;
    if(id&&kept&&!kept.config?.models.some(model=>model.id===id))studioShell.letGo(item.opens);
    let studio;
    try{
      studio=await studioShell.open(solution,item,{initialModel});
      if(!cover.active)return;
      if(!studio)throw new Error('Flight page unavailable');
      // A flight room kept from an earlier visit stands at the place it was left at: it is moved to the one asked for.
      studio.takeMission?.(initialModel?.modelId?initialModel:null);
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
    // Set up in 임무 생성, the flight begins as soon as the picture stands.
    studio.begin?.(initialModel);
  };
  // A directory shortcut opens an editor or read-only report, never a run.
  // Select the requested view before mounting to avoid a spare options request.
  const openOperationsPanel=panel=>selectOperationsPanel(panel);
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
  const readyMap=(domain,hear=()=>{},{firstViewMs=30000,finalOverview=false}={})=>{
    hearMap=hear;
    return mapOpening??=(async()=>{
      const release=mapRest.hold();
      try{
        setOperationsTools(true);stopWatch();focusMode.set(false);showOnlyOperationTool();
        const ready=(async()=>{
          if(!entered){
            globe.reset(true);
            await activateDomain(domain);
          }
          hearMap('routes');
        })();
        const environment=operatingEnvironment.refresh({ready,onPlaced:(ready,total)=>hearMap('decks',{ready,total})});
        await ready;
        if(!await environment)throw new Error(home.words.environmentError);
        hearMap('map');
        if(!entered){
          if(operatingEnvironment.prepareEditors(simulationPanel,routePanel))countSavedPorts(simulationPanel.records);
          else void simulationPanel.refresh().then(()=>routePanel.refresh());
          // The watch sets its own regional camera and adds its aircraft just
          // below. Check the first view there, after both are in place.
          if(!finalOverview)await globe.waitForInitialView({signal:startupController.signal,stableMs:200,includeFleet:true,timeoutMs:firstViewMs,onStatus:(_,state)=>hearMap('map',state)});
        // A returning operator may be following a flight. Keep that camera running.
        }else if(!finalOverview)await globe.waitForActiveView({signal:startupController.signal,includeFleet:true,onStatus:(_,state)=>hearMap('map',state)});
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
    else{soundCue('trn.leave');void openFlightPage('flight_plan');}
  };
  openRecords=()=>void openFlightPage('flight_records');
  // Another page was asked for (the side bar, the search, the browser's back) and the question answered: the flight ends
  // with its page, so that nothing flies on unseen or stands in the way of the next one.
  const endFlightLeft=()=>{
    if(manualFlight.twin||!manualFlight.running&&!planPanel.displayedPlan)return;
    const back=leaveFlight;leaveFlight=()=>{};
    try{if(manualFlight.running)manualFlight.stop();planPanel.clearFlight();}finally{leaveFlight=back;}
  };
  const openFlightPage=opens=>{
    const solution=home.find('uam','flight_map'),item=modeItems(solution).find(entry=>entry.opens===opens&&entry.state==='ready');
    return item?openMode(solution,item):goHome();
  };
  let kp2Mission=null;
  const openMode=async(solution,item,initialModel,panel,covered=false,onProgress)=>{
    const part=partOf(solution,item);
    if(researchTask(solution,item)&&!researchOpen()&&!await requestResearch(document,home.language)){
      // Without the number the page before stays. An address opened by itself has none: home then.
      if(!workBehind())goHome();
      return null;
    }
    if(!researchTask(solution,item))leaveLab();
    if(item.opens!=='operations_flight')endFlightLeft();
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
        // What 임무 생성 said beside the aircraft: its name and who sits in the cabin.
        kp2Mission=chosen??null;
        const vdt=chosen?.vdt,choice=vdt&&{id:vdt.id,exterior:vdt.exterior,start:true,
          ...(shared?{mode:'together',nickname:chosen.nickname??''}:{mode:'manual'}),
          ...(Number.isInteger(chosen.passengers)?{passengers:chosen.passengers}:{})};
        return studioShell.open(solution,item,{panel:panel??undefined,onReady:studio=>{if(choice)studio.configureFlight(choice);}});
      }
      // 임무 생성 with what another page hands it (an aircraft, a place). A page kept from before takes the new choice.
      if(item.opens==='flight_plan'){
        const kept=studioShell.opened.get(item.opens)?.studio;
        return studioShell.open(solution,item,{initialModel,covered,onProgress,onReady:page=>{if(kept&&page===kept&&initialModel)page.choose(initialModel);}});
      }
      // 결과 분석 at the satellite home: the constellation run, open on that tab.
      if(item.opens==='sdc_operations'&&panel==='verification'){
        return studioShell.open(solution,item,{onReady:studio=>studio.showResults()});
      }
      return studioShell.open(solution,item,{initialModel,panel,covered,onProgress});
    }
    // What the map's window opens with. The address of the map alone keeps opening the map alone.
    const monitoring=item.opens==='operations_watch',ride=panel==='ride';
    panel=monitoring?undefined:ride||panel===null?'multi':panel;
    // The panel as the address and the names say it: a task with an address of its own has none.
    const shown=item.opens==='operations'?panel:undefined;
    if(activeDomain&&activeDomain!==solution.domain){
      return void changeSolution({solution,item,panel},initialModel);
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
      initialShare:operationsBoot?loadingScreen.takeShare():0,
      label:language==='en'?'Checking flight settings…':'운항 설정 확인 중…'});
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
      await readyMap(solution.domain,(stage,state)=>cover.mapStage(stage,state),{finalOverview:monitoring});
      if(!monitoring)cover.mapStage('drawn');
      if(monitoring){
        const {OperationsWatch}=await pageModules.operations_watch();
        await planPanel.setReplayVisible(false);
        scenarioControl.setAside(true);
        globe.setSingleReplay(false);
        operationsWatch=new OperationsWatch({document,window,globe,applySceneLook,ahead:watchDay,
          frame:appSidebar.topbar.frame('watch'),views:mapViews.actions,
          map:{top:()=>$('top').click(),north:()=>$('north').click(),flat:()=>$('scene-mode').click(),isFlat:()=>globe.is2D()},
          readPort:id=>operatingApi.get(id),showPort:(record,options)=>globe.flyToVertiport(record.layout.frame,undefined,options),
          groundAt,touch:()=>matchMedia('(hover: none) and (pointer: coarse)').matches,
          radar:()=>new RiskRadar({document,getJSON,currentOnly:()=>true}),
          camera:workspace=>new AircraftCameraPanel({document,workspace,globe,Camera:AirframeCamera,intruders:null}),
          choices:mapSceneChoices,normalize:sceneLook,skyConditions,settings:sceneLookControl.row,
          readLook:()=>sceneLookControl.value,rested:mapRested,
          focus:id=>operationsFocus.aircraft(id),visit:visitTerminal,visitHeld:terminalHeld});
        operationsWatch.start();
        stageRail.showTools([]);
        await operationsWatch.drawn(1500);
      }
      applySolution(solution,item,shown);
      // The window stands before the view is worked out beside it, and comes up with the map, not after it.
      if(panel)opened=openOperationsPanel(panel,{ride});
      // The picture the cover uncovers.
      if(region)await globe.stageOpening({show:opening&&!reducedMotion,signal:startupController.signal,
        requireReady:opening&&monitoring,onStatus:monitoring?(_,state)=>cover.mapStage('map',state):undefined});
      if(monitoring)cover.mapStage('drawn');
      cover.mapStage('ready');
      // Heard arriving as its cover is taken away.
      if(entered||!uamEntry)soundCue('trn.enter');
      revealWorkspace(solution.domain);
      if(!panel&&!monitoring)void offerScenario();
    }catch(error){
      stopWatch();
      hideDomainReveal();uamEntry?.reveal();
      if(!entered)appSidebar?.hide();
      writeRoute({view:'home'});home.fail(error.message);
      return;
    }finally{hourLook=null;cover.close();globe.coverMap(-1);globe.playOpening();releaseMap();}
    // The keyboard goes to the window, or to the map itself: a control would light up by itself over the new picture.
    if(!panel)$('globe').focus({preventScroll:true});
  };
  // What stands behind home: a page, or the map with what is open on it. A flight on the map that was closed leaves nothing.
  const workBehind=()=>studioShell.isOpen?{solution:studioShell.solution,item:studioShell.item,panel:studioShell.visit?.panel}:
    entered&&mapContext&&!(mapContext.item?.opens==='operations_flight'&&!planPanel.displayedPlan)?mapContext:null;
  const openField=()=>entered?activeDomain:studioShell.isOpen?partOf(studioShell.solution,studioShell.item):null;
  const addressOf=({solution,item,panel})=>formatRoute({view:'workspace',domain:solution.domain,solution:solution.id,item:item?.id,panel:panel??undefined});
  const readPlace=route=>placeOf(home.catalog,route,item=>opensSimulation(item)||studioShell.can(item));
  const elsewhere=place=>Boolean(openField())&&!sameField(openField(),partOf(place.solution,place.item));
  // Another solution loads the program anew. It is asked first where a flight, or something not saved, would end with it.
  const leavingWork=()=>{
    const open=[...studioShell.opened].some(([key,{studio}])=>studio?.modified||key===studioShell.current&&['drone_flight','drone_conventional','vehicle_vdt'].includes(key));
    if(!open&&!manualFlight.running&&!planPanel.displayedPlan)return null;
    return home.language==='en'?{title:'Leave this work?',detail:'The open flight and unsaved changes end here',action:'Leave',danger:true}
      :{title:'작업을 닫고 이동할까요?',detail:'열린 비행과 저장하지 않은 변경은 여기서 종료',action:'닫고 이동',danger:true};
  };
  const loadAt=address=>{if(location.hash!==address)history.pushState(null,'',address);location.reload();};
  const changeSolution=async(place,handed)=>{
    const question=leaveAgreed()?null:leavingWork(),address=addressOf(place),card=SOLUTIONS.find(entry=>entry.id===solutionAt(place));
    if(question&&!await ask(document,question)){if(!home.isOpen)addressBelow();return;}
    // A design saves itself a moment after its last change: that moment is not cut off.
    for(const {studio} of [...studioShell.opened.values()])if(typeof studio?.save==='function'&&(studio.dirty||studio.saving)&&!await(studio.leave?.()??studio.save())){if(!home.isOpen)addressBelow();return;}
    // A day of many aircraft is kept by the server: it waits there, and 다중 운용 takes it up again.
    if(scenarioControl.isOpen&&scenarioControl.status?.state==='playing')await Promise.race([scenarioControl.pause(),new Promise(done=>setTimeout(done,3000))]);
    keepHanded(sessionStorage,address,handed);
    if(card)rememberArrival(sessionStorage,{domain:card.scene,label:card.label,art:card.art,tone:card.tone});
    // A room of 연구실 in another solution: the code given a moment ago goes along, as on the way back to its list.
    if(place.item&&researchTask(place.solution,place.item)&&researchOpen()){
      if(location.hash!==address)history.pushState(null,'',address);
      carryResearch(history,address);
    }
    loadAt(address);
  };
  // The map of a solution that is the map itself: made ready where it was not, and shown.
  const openSolutionMap=async solution=>{
    stopWatch();
    if(activeDomain!==solution.domain)await activateDomain(solution.domain);
    studioShell.close();applySolution(solution);revealWorkspace(solution.domain);
  };
  const openPlace=({solution,item,panel},handed,covered=false,onProgress)=>item?openMode(solution,item,handed,panel,covered,onProgress):openSolutionMap(solution);
  // A first page made ready under the card it was opened from, two seconds at the least (shell/domain_loading.js).
  const standPlace=async(stage,place,{since,expanded,handed}={})=>{
    const id=solutionAt(place),{words,tasks}=domainLoadingTasks(id);
    let failure=null;
    studioShell.releaseOtherDomains(partOf(place.solution,place.item));
    tasks.push({label:id==='cinema'?words.engine:words.pages,run:async progress=>{
      await expanded;
      progress(.2);
      try{
        const studio=await openPlace(place,handed,true,(share,label)=>progress(.2+.7*share,label));
        if(!studio?.firstView)return studio!==null;
        const shown=await studio.firstView;
        if(shown===false)return false;
        progress(.9,words.view);
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      }catch(error){failure=error;throw error;}
    }});
    await holdDomainLoading({stage,tasks,since,words,patienceMs:30000});
    if(failure){writeRoute({view:'home'});throw failure;}
  };
  const home=new Home({root:$('home'),document,window,
    loadCatalog:async retry=>{const catalog=await (retry?requestSolutions():solutionCatalog);plannedPages.moduleLabel=moduleLabeller(catalog);return cinemaCatalog(catalog);},
    onRetry:()=>void openStart(),
    running:()=>{
      const work=workBehind();
      // Home paints during construction. A studio may already be behind it.
      return work&&{id:solutionAt(work),text:partOf(work.solution,work.item)==='cinema'?'':workspaceLabel(studioShell.language,work.solution,work.item,work.panel)};
    },
    resume:()=>{addressBelow();document.title=titleBelow;},
    reopen:id=>{const place=readPlace(parseRoute(FIRST_PAGE[id]));return place&&elsewhere(place)?addressOf(place):null;},
    leaving:id=>{const place=readPlace(parseRoute(FIRST_PAGE[id]));return place&&elsewhere(place)?leavingWork():null;},
    leave:loadAt,
    open:async(id,{stage,since,expanded})=>{
      const place=readPlace(parseRoute(FIRST_PAGE[id]));
      if(!place)throw new Error(home.words.planned);
      beginStep();
      await standPlace(stage,place,{since,expanded});
    }});
  // One flight on the map, from the page it was chosen on: 비행 조건 (the plan is saved, flown or its pilot seated) or
  // 비행 기록 (a record is read and played). One cover stands over the calculation and the map, which run side by side;
  // the page stays under it, so a refusal or a way back leaves the operator where the choice can be corrected.
  const flightOnMap=async({title,preview,manual=false,replay=false,work})=>{
    if(operationsLoading.open)return false;
    const solution=home.find('uam','flight_map'),item=modeItems(solution).find(entry=>entry.opens==='operations_flight');
    if(activeDomain&&activeDomain!=='uam'){void changeSolution({solution,item});return false;}
    const language=home.language,owner=planPanel;
    // Cancelled on its cover, the page before is usable at once; a calculation on its way ends by itself, unseen.
    let cancelled=false,letGo;
    const stopped=new Promise(resolve=>{letGo=resolve;});
    const cover=covers.open('plan',{language,manual,replay,title,label:language==='en'?(replay?'Reading the flight record…':'Checking the flight plan…'):(replay?'비행 기록 불러오는 중…':'비행 계획 확인 중…'),
      initialShare:firstFlightShare(),
      cancel:()=>{cancelled=true;owner.clearFlight();letGo();}});
    if(preview)cover.preview(preview);
    const releaseMap=mapRest.hold();
    // The plan's heights wait for the map (planPanel's groundHeights); the calculation does not.
    const opening=readyMap('uam',(stage,state)=>cover.mapProgress(stage,state),{firstViewMs:180000}).then(()=>{
      cover.mapProgress('drawn');
      hideDomainReveal();
      if(cancelled)return;
      operationsPanel='single';document.body.dataset.operationsPanel='single';
      return planPanel.setReplayVisible(true);
    });
    mapForFlight=opening;
    opening.catch(()=>hideDomainReveal());
    const stopProgress=liveGlobe?.flightLayer?.watchModel(state=>cover.modelProgress(state));
    let releaseModel;
    try{
      const flying=Promise.resolve(work(owner,(stage,state)=>{
        if(cancelled||!cover.active)return;
        if(!releaseModel&&!replay&&(stage==='fly'||stage==='terrain')&&owner.prepared?.plan){
          releaseModel=liveGlobe?.flightLayer?.prepareModel(owner.prepared.plan,flightProfiles);
        }
        cover.planStage(stage,state);
      })).then(()=>opening);
      flying.catch(()=>{});
      await Promise.race([flying,stopped]);
      if(cancelled)return false;
      cover.planStage('ready');
      if(!entered)revealWorkspace('uam');
      mapContext={surface:'map',solution,item,panel:null};
      flightCameFrom=replay?'flight_records':'flight_plan';
      // The browser's back leads to the page the flight was chosen on, after the question of a flight by hand.
      beginStep();
      studioShell.close();
      applySolution(solution,item);
      selectOperationsPanel('single');
      mainWorkspace.minimize({focus:false});
      syncReplayDisplay(owner,owner.displayedPlan);
      soundCue('trn.enter');
      // A flight that flies itself starts once its screen is there; one flown by hand waits for its pilot.
      // Without passengers it begins on the FATO (flight_span.js); the way there is in the record.
      if(!manual){
        if(owner.controls.from)owner.seek(owner.controls.from);
        owner.play();
      }
      return true;
    }catch(error){
      if(cancelled||error?.cancelled)return false;
      throw error;
    }finally{mapForFlight=null;cover.close();stopProgress?.();releaseModel?.();releaseMap();}
  };
  const startPlannedFlight=(request,{aircraft}={})=>{
    if(request?.visual_asset_id&&aircraft?.name)singleFlightNames.set(request.visual_asset_id,aircraft.name);
    const place=port=>port?'vertiport_'+port.toLowerCase():null;
    handFlight=request?.control_mode==='manual'?{modelId:request.visual_asset_id,name:aircraft?.name,from:place(request.from_vertiport),to:place(request.to_vertiport),passengers:request.passengers}:null;
    const en=home.language==='en';
    const shown=flightOnMap({title:en?'Planned flight':'계획 비행',preview:aircraft?.preview,manual:request.control_mode==='manual',
      work:(owner,onStage)=>owner.launch(request,{onStage})});
    if(!handFlight)void shown.then(open=>open&&keepPlannedFlight(request,aircraft),()=>{});
    else flyByHandAgain=()=>{endFlightLeft();void startPlannedFlight(request,{aircraft});};
    return shown;
  };
  const startReplay=(run,{name='',preview,route=''}={})=>{
    const en=home.language==='en';
    replayNames.set(run.run_id,name);
    return flightOnMap({title:en?'Replay':'다시 보기',preview,replay:true,
      work:(owner,onStage)=>owner.replay(run.run_id,{onStage})});
  };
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
    // domain's pages and pictures: there each page brings its own when it is opened. AAM is many pages: its first one alone.
    const ahead=handheld()||domain!=='satellite'?{modules:{},extras:{}}:{modules:pageModules,extras:domainExtras};
    return {words,tasks:domainTasks(domain,{catalog:home.catalog,...ahead,words})};
  };
  window.addEventListener('pagehide',()=>homeTransitions.destroy(),{once:true});
  window.addEventListener('pagehide',()=>home.destroy(),{once:true});
  installSearch({document,catalog:()=>home.catalog,language:()=>home.language,labOpen:researchOpen});
  // A design handed over from one page to another (shell/flight_lab_link.js). Inside AAM the page stays: 설계 and the
  // analysis room are made anew with the design, the shelf of 비행 시뮬레이션 picks it.
  const letGoRoom=async key=>{
    const studio=studioShell.opened.get(key)?.studio,english=home.language==='en';
    if(studio?.modified&&!await ask(document,{cancel:english?'Cancel':'취소',title:english?'Discard unsaved changes?':'저장하지 않은 변경을 버릴까요?',action:english?'Discard':'버리기',danger:true}))return;
    studioShell.letGo(key);
  };
  const takeDesign=event=>{
    const {target,id,exterior}=event.detail??{},design=home.find('uam','flight_design');
    const step=modeItems(design).find(item=>item.id===({test:'check',design:'shape'})[target]&&item.state==='ready');
    // The question it was sent from (saved, where to) is answered: a window left open would hold the next page.
    if(step||target==='drone')for(const asked of $('studio-shell').querySelectorAll('dialog[open]'))asked.close();
    if(step){
      event.preventDefault();
      const room=studioShell.opened.get('flight_design')?.studio?.openStep?null:target==='test'?'flight_lab':'flight_design';
      void (async()=>{if(room)await letGoRoom(room);await openMode(design,step,{modelId:id});})();
    }else if(target==='drone'){
      event.preventDefault();
      wantedDesign(window,target);
      void go(FIRST_PAGE.aam,{modelId:id,exterior});
    }
  };
  window.addEventListener(DESIGN_EVENT,takeDesign);
  window.addEventListener('pagehide',()=>window.removeEventListener(DESIGN_EVENT,takeDesign),{once:true});
  $('domain-badge').onclick=()=>void go('#/home');
  // The workspace sidebar (2026-11-23, user request): one sidebar for every studio and map workspace,
  // the domain's solutions and studios as rows, and on a map the rail's own tools under the workspace's row.
  firstStudio?.detach();
  appSidebar=new AppSidebar({document,window,catalog:()=>home.catalog,rail:document.querySelector('#rail .rail-nav'),
    onLeave:()=>soundCue('trn.leave')}).mount();
  if(firstStudio)appSidebar.show({surface:'studio',solution:studioShell.solution,item:studioShell.item});
  window.addEventListener('pagehide',()=>appSidebar.destroy(),{once:true});
  // 다중 운용 and 운항 결과.
  dayPage=new DayPage({document,window,frame:name=>appSidebar.topbar.frame(name),plan:dayPlan,control:scenarioControl,strip:scenarioStrip,progress:schedulingProgress,
    globe:()=>liveGlobe,views:mapViews.actions,readResult:readAnalysis,speeds:operatingProfileApi,
    map:{top:()=>$('top').click(),north:()=>$('north').click(),flat:()=>$('scene-mode').click(),isFlat:()=>Boolean(liveGlobe?.is2D())},
    weather:{open:()=>mapWeather.open(),text:()=>{
      const look=sceneLookControl.value,wind=flightWeather.air();
      return [lookWords(look,mapSceneChoices),wind?.speed_mps>0?Math.round(wind.speed_mps)+' m/s':'무풍'].join(', ');
    }},
    network:{text:()=>{const value=operatingEnvironment?.value;return `버티포트 ${value?.vertiports?.length??0}곳, 항로 ${value?.network?.links?.length??value?.network?.segments?.length??0}개`;},open:node=>launchedWindows.network(node)},
    badge:mark=>appSidebar.badge('multi',mark),recording:source=>selectAnalysisRecording(source),environment:()=>operatingEnvironment?.value??null,rested:()=>mapRested,
    notify:(status,message)=>notify(`day:${message}`,status,message),
    running:{groundAt,follow:on=>{if(!on)liveGlobe?.stopTracking();},following:()=>Boolean(liveGlobe?.detailsTracked()),
      cockpit:()=>$('cockpit-view').click(),cockpitReady:()=>!$('cockpit-view').disabled,focus:operationsFocus,visit:visitTerminal,visitHeld:terminalHeld,
      api:{pilots:operatingProfileApi.operations,aircraft:operatingReads.aircraft,deck:operatingReads.vertiport,schedule:operatingReads.schedule,record:id=>operatingApi.get(id),
        offers:()=>manualAssignment.api.offers(),rules:()=>getOperatingJSON('/api/operations/context/decisions')},
      fly:async id=>{
        const row=(await manualAssignment.api.offers()).flights?.find(item=>item.aircraft_id===id);
        if(!row)return notify('manual-assign','warning','출발 준비가 된 기체만 직접 조종 가능');
        manualAssignment.setRequest({want:true,seats:row.seats,vertiport:row.origin});
        manualAssignment.offers={models:[],flights:[row]};
        if(!await manualAssignment.assign())manualAssignment.setRequest({want:false});
      },
      onLeave:chosen=>{if(chosen?.aircraft)liveGlobe?.select(null);},
      folds:dayFolds(document)}});
  window.addEventListener('pagehide',()=>dayPage.close(),{once:true});
  singleFlightBar=new SingleFlightBar({document,window,topbar:appSidebar.topbar,actions:{
    // Back to the page the flight was opened from: the flight is closed first, as leaving a flight room closes its own.
    back:()=>{
      // Ending a flight by hand leads to the page by itself (leaveFlight).
      // An aircraft of the day that lifted off without permission is landed first, whichever way out is taken.
      if(manualFlight.running&&!manualFlight.panel.exitAllowed)return notify('manual-flight','warning','이동 허가 전 이륙, 착륙 후 종료');
      if(manualFlight.running)return manualFlight.stop();
      planPanel.clearFlight();leaveFlight();
    },
    ...mapViews.actions,
    map:{fit:()=>$('reset').click(),top:()=>$('top').click(),north:()=>$('north').click(),flat:()=>$('scene-mode').click(),isFlat:()=>Boolean(liveGlobe?.is2D())},
    weather:()=>mapWeather.open(),
    // A flight by hand in the air is paused before the page is left; one that flies itself simply ends.
    guard:()=>{
      if(!manualFlight.running||manualFlight.twin||!manualFlight.sample?.airborne)return null;
      if(manualFlight.panel.input.active)manualFlight.control('pause');
      return {title:'비행 종료',detail:'종료한 비행은 이어서 할 수 없음',action:'비행 종료',cancel:'계속 비행',stay:()=>manualFlight.control('resume')};
    },
    flown:()=>manualFlight.running,touch:()=>matchMedia('(pointer: coarse)').matches,
    camera:()=>{
      const entity=flightOnShow();
      if(!AircraftCameraPanel.supports(entity)||liveGlobe?.cockpit?.active)return null;
      return {shown:Boolean(aircraftCamera?.isOpen),press:()=>aircraftCamera?.select(aircraftCamera.isOpen?null:entity,{selected:true})};
    },
    flight:()=>{
      const hand=manualFlight.running,sample=hand?manualFlight.sample:planPanel.sample,plan=manualFlight.twin?manualFlight.plan:planPanel.displayedPlan,{controls}=planPanel;
      return sample&&{plan,sample,hand,name:manualFlight.twin?'':flownName(plan,planPanel.run),recorded:hand?null:planPanel.recorded,duration:controls?.duration,from:hand?0:controls?.from??0,
        height:heightOverGround({altitude_m:sample.position?.altitude_m,ground_m:groundAt(sample.position?.longitude,sample.position?.latitude),standing:hand?!sample.airborne:STANDING.has(sample.stage)}),
        stage:hand?sample.airborne?MODE_LABEL[sample.mode]:'지상':controls?.stageName(plan?.legs?.[sample.leg_index]??sample),seek:hand?null:seconds=>planPanel.seek(seconds)};
    },
  }});
  // The flight on the map as the camera panel takes it: the drawn one, or the aircraft of the day that is flown from here.
  const flightOnShow=()=>manualFlight.twin?liveGlobe?.items?.get(`scenario:${manualFlight.twin}`)?.entity??null:replayPresentation?.entity??null;
  window.addEventListener('pagehide',()=>singleFlightBar?.destroy(),{once:true});
  syncSingleFlightBar(planPanel,planPanel.displayedPlan);
  // The work page is laid out beside whichever of the two is on screen.
  mainWorkspace.rail={getBoundingClientRect:()=>(appSidebar.shown?appSidebar.root:$('rail')).getBoundingClientRect()};
  // An address naming a solution is an explicit choice: go straight there.
  loadingScreen.setStatus(home.language==='en'?'Checking available solutions':'솔루션 목록 확인 중');
  await home.load();
  if(home.catalog)phases.complete('catalog');
  else phases.fail('catalog',home.words.catalogError);
  bootFinished=true;
  cancelAnimationFrame(progressFrame);
  // The one way to another page (shell/route.js go): from a page's own button, and from the browser's back and forward.
  const openAddress=async(route,handed)=>{
    const place=readPlace(route),below=workBehind();
    if(!place)return goHome();
    // The browser's back from home to the page it stands over: nothing is opened anew.
    if(home.isOpen&&!handed&&below&&studioShell.current!=='research_list'&&addressOf(below)===formatRoute(route)){home.close();document.title=titleBelow;return undefined;}
    if(elsewhere(place))return changeSolution(place,handed);
    // The map of a solution is made ready the first time under the picture of its card, as from home.
    if(!place.item&&!entered){
      const card=SOLUTIONS.find(entry=>entry.id===solutionAt(place)),stage=arrivalStage(document,{domain:card.scene,label:card.label,art:card.art,tone:card.tone});
      document.body.append(stage);
      if(home.isOpen)home.close();
      try{await standPlace(stage,place,{since:Date.now()});}catch(error){home.fail(error.message);}
      return morph(document,'arriving',()=>stage.remove()).finished;
    }
    if(home.isOpen)home.close();
    try{return await openPlace(place,handed??(route.aircraft?{modelId:route.aircraft}:undefined));}
    catch(error){writeRoute({view:'home'});home.fail(error.message);}
  };
  setNavigator(openAddress);
  followHistory(openAddress);
  let resuming=firstStudio;
  const openStart=async()=>{
    const route=parseRoute(location.hash);
    // An address of before says the new one from here on.
    if(location.hash.length>2&&formatRoute(route)!==location.hash)writeRoute(route);
    // A room of 연구실 opened by its address (aircraft_analysis/ui/entry.js) was left: its list is the way back.
    const lab=carriedResearch(window.history),place=home.catalog?readPlace(lab&&route.view==='home'?parseRoute(RESEARCH):route):null;
    if(home.isOpen)home.close();
    hideDomainReveal();
    if(resuming){
      resuming=null;
      if(firstStudio.destination){firstStudio.resolve(openAddress);return;}
      const page=studioShell.opened.get('flight_plan')?.studio;
      if(page&&place?.item?.opens==='flight_plan'&&studioShell.current==='flight_plan'){
        Object.assign(page,missionActions);
        firstStudio.resolve(missionActions);
        return;
      }
      firstStudio.reject(new Error('임무 화면 변경'));
    }
    if(!place){await homeTransitions.arrive(goHome);return;}
    const handed=takeHanded(sessionStorage,addressOf(place))??(route.aircraft?{modelId:route.aircraft}:place.item?.opens==='flight_plan'?wantedPick(window)??undefined:undefined);
    // Arriving for a change of solution, the card's picture stays until the first page of it is there. A page with a
    // loading screen of its own (the map of AAM, a flight room) shows that one.
    if(homeTransitions.arriving&&!(place.item&&(opensSimulation(place.item)||opensDroneStudio(place.item)))){
      try{await standPlace(homeTransitions.keep(),place,{since:homeTransitions.since??undefined,handed});}
      catch(error){homeTransitions.dropStage();home.fail(error.message);return;}
      await homeTransitions.arrive(()=>{});
      if(studioShell.isOpen)studioShell.focusPage();
      return;
    }
    homeTransitions.dropStage();
    try{await openPlace(place,handed);}catch(error){writeRoute({view:'home'});home.fail(error.message);}
  };
  const nextStep=flightLaunch?(home.language==='en'?'Preparing flight view':'비행 화면 준비 중'):
    operationsBoot?(home.language==='en'?'Preparing operations':'운항 화면 준비 중'):'시작 준비 완료';
  loadingScreen.finish(bootShare*phases.percent,phases.ready?nextStep:'일부 연결 실패, 제한 모드로 시작',
    {reducedMotion,holdMs:homeTransitions.arriving||operationsBoot||firstStudio?0:undefined,until:homeStyle,onLeave:()=>void openStart()});
  if(!mapRested)client.start();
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
  // Read layout after painting. A narrow screen can put the fleet panel below the aircraft.
  function measureFollowCover(){
    if(globe.followStyle!=='heading'&&!globe.watchActive)return;
    const box=globe.viewer?.canvas?.getBoundingClientRect?.();
    if(!(box?.height>0))return;
    const visible=selector=>[...document.querySelectorAll(selector)]
      .filter(e=>!e.hidden&&!e.hasAttribute('data-leaving')&&e.checkVisibility?.()!==false)
      .map(e=>e.getBoundingClientRect());
    const panels=visible('.adt-panel[data-map-cover]'),bars=visible('.adt-strip,.app-topbar,#clock,[data-follow-cover]');
    const {top,bottom,across}=followCover(box,panels,bars);
    globe.setFollowCover(top,bottom,across);
  }
  const readFollowCover=afterPaint(measureFollowCover);
  const mapStage=$('map-stage');
  if(mapStage&&typeof MutationObserver==='function')
    new MutationObserver(readFollowCover).observe(mapStage,{attributes:true,attributeFilter:['data-panel']});
  // The strip that opens for a pressed aircraft is part of the picture the camera is on its way to.
  $('zoom-out').onclick=()=>globe.zoom(operationsWatch?1.3:operationsMap.active?1.1:1.5);
  const zoomFloor=()=>globe.minimumRange();
  $('zoom').oninput=event=>{
    const floor=zoomFloor();
    globe.setRange(floor*Math.exp(Number(event.target.value)/100*Math.log(globe.maximumZoomDistance/floor)));
  };
  $('north').onclick=()=>globe.orient();$('top').onclick=()=>globe.orient(true);$('reset').onclick=()=>{if(operationsWatch)operationsWatch.fit();else if(activeDomain==='satellite')earthView(globe,{dissolve:true});else globe.reset();$('track').setAttribute('aria-pressed','false');};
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
    seatStrips();
  },500);
  window.addEventListener('resize',()=>globe.viewer.resize());
  // Explicit opt-in handle for browser verification tools; not used by the UI.
  if(globalThis.aerodtDiagnostics)Object.assign(globalThis.aerodtDiagnostics,{client,changeWatch,mapRest,studioShell});
  const pauseTransport=()=>client.setPaused(document.hidden||mapRested);
  document.addEventListener('visibilitychange',pauseTransport);pauseTransport();
  window.addEventListener('pagehide',()=>{clearInterval(interval);document.removeEventListener('visibilitychange',pauseTransport);document.removeEventListener('keydown',escape);},{once:true});
} catch(error) {
  firstStudio?.reject(error);
  bootFinished=true;phases.fail('globe',error.message);loadingScreen.fail(error.message,phases.percent);
}
