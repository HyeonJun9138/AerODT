import {copyPanel,repeatPanel,createPanel} from './panel_instances.js';
import {WorkWindows} from './work_windows.js?v=20260930-env-editor-4';
import {ModelLibrary} from './model_library.js';
import {AiModelLibrary} from './ai_model_library.js';
import {RouteCard} from '../../solutions/aam/integrated_operations/ui/planning/route_card.js';
import {PlaceMenu} from './place_menu.js?v=20260930-env-editor-4';
import {SettingsWindows} from './settings_windows.js';

export function installWindowLaunchers({document,workspace,mainWorkspace,focusMode,sources:s,onSimulationActive,onOperationsPanel=()=>{},onSample,onPlan,onFollow}){
 const groups=[],retained=[],settings=new Map();
 const repeat=(source,options)=>{const group=repeatPanel(workspace,source,{...options,singleton:true});groups.push(group);return group;};
 const common={onOpen:()=>focusMode.set(false),onClose:()=>{}};
 const decision=source=>repeat(source,{kind:'decision',label:'의사결정'});
 const deck=source=>{const originalRender=source.render;source.render=function(host){const root=originalRender.call(source,host);if(source.root)source.root.dataset.workspaceSource='true';return root;};return repeat(source,{kind:'deck',label:'버티포트 상세',retainChildrenOnSourceDestroy:true,prepare:c=>c.render(document.body)});};
 const pilot=source=>repeat(source,{kind:'pilot',label:'조종사',root:'console',create:p=>copyPanel(p,common),prepare:c=>{void c.load();}});
 const port=source=>{
  repeat(source,{kind:'vertiport',label:'버티포트 운영',root:'console',create:p=>copyPanel(p,common),prepare:(c,p)=>{
   c.records=p.records;c.selectedId=p.selectedId;
  }});
  repeat(source,{kind:'port-info',label:'버티포트 정보',method:'showInfo',closeMethod:'closeInfo',root:'info',create:p=>copyPanel(p,common)});
 };
 const psu=source=>repeat(source,{kind:'psu',label:'PSU',root:'console',create:p=>{
  const d=copyPanel(s.psuDeckView);deck(d);return copyPanel(p,{...common,deckView:d});
 }});
 repeat(s.predictionPanel,{kind:'prediction',label:'UAM / Prediction',feedMethods:['observe','setReplay'],create:p=>copyPanel(p,common)});
 // Both replay consoles stay where they are drawn: one bar across the top of
 // the map, under the clock. Repeating the single-flight console into a
 // workspace window hid the original -- SettingsWindows hides its template --
 // so the bar vanished from the top and came back as a floating panel, which is
 // not what the multi-flight console does and not what an operator watching a
 // replay wants to chase around the screen.
 decision(s.decisionPanel);deck(s.psuDeckView);pilot(s.pilotPanel);port(s.vertiportPanel);psu(s.psuPanel);
 repeat(s.demandSummary,{kind:'demand',label:'운항 조건 확인'});
 repeat(s.aiModelLibrary,{kind:'ai-library',label:'AI 모델'});
 repeat(s.riskRadar,{kind:'risk',label:'주변 교통 레이더',method:'select',closeMethod:'hide',feedMethods:['observe','setConfig']});
 const openRadar=s.riskRadar.select;s.riskRadar.select=entity=>entity?openRadar(entity):undefined;
 const ownAi=owner=>{
  const ai=createPanel(AiModelLibrary,{document,mount:document.body,onPick:request=>owner().chooseModel(request)});
  repeat(ai,{kind:'ai-library',label:'AI 모델'});return ai;
 };
 const planningController=({node},environmentOnly=false)=>{
   let c;const routeCard=new RouteCard({document,mount:document.body}),card=new RouteCard({document,mount:document.body});
   const menu=new PlaceMenu({document,mount:document.body,onChange:(name,value)=>c.toolChanged(name,value),onPlace:()=>c.placeWithTools(),onResume:()=>c.resumeTools()});
   const r=copyPanel(s.routePanel,{card:routeCard});
   const d=environmentOnly?null:copyPanel(s.demandPanel);
   let p;
   if(!environmentOnly)p=copyPanel(s.planPanel,{demandPanel:d,onSample:sample=>onSample(p,sample),onPlan:plan=>onPlan?.(p,plan),onFollow:(sample,options)=>onFollow?.(p,sample,options),
     // Only hand off the editor that submitted this run. A slow response must
     // never dismiss a different page or start the recording for the operator.
     onReplayReady:(controls,origin)=>{
       if(!['single','records'].includes(c.flow)||origin!==p.body||!mainWorkspace?.isVisible?.(node))return;
       mainWorkspace.minimize({focus:false});
       controls.playButton?.focus?.({preventScroll:true});
     }});
   const syncSize=()=>{
     node.dataset.simulationFlow=environmentOnly?'network':c.flow;
     if(!environmentOnly)onOperationsPanel(c.flow);
     mainWorkspace?.updateLayout?.();
   };
   c=copyPanel(s.simulationPanel,{environmentOnly,routePanel:r,planPanel:p??null,card,placeMenu:menu,onFlowChange:syncSize});
   let body=null;const controller={selectView:view=>c.selectFlow(view),render:host=>{body=host;c.render(host);syncSize();},setAssets:catalog=>p?.setAssets(catalog),activate:()=>{if(!c.body&&body)c.render(body);syncSize();onSimulationActive(c,p??null);c.armMap();},escape:()=>c.escape(),
     deactivate:()=>c.leave(),close:()=>{c.leave();c.body=null;},destroy:()=>{c.leave();p?.destroy();routeCard.close();card.close();menu.close?.();},panel:c,plan:p??null};
   if(work.assets)p?.setAssets(work.assets);return controller;
 };
 const work=new WorkWindows({document,workspace:mainWorkspace??workspace,labelPrefix:'UAM / ',singleton:true,activeOnly:Boolean(mainWorkspace),factories:{
  live:({node})=>{let c;const ai=ownAi(()=>c);c=copyPanel(s.livePanel,{aiLibrary:ai,isVisible:()=>mainWorkspace?mainWorkspace.isVisible(node):node.isConnected});return {
   render:body=>c.render(body),observe:snapshot=>c.observe(snapshot),setTransport:v=>c.setTransport(v),deactivate:()=>c.leave(),close:()=>c.leave(),destroy:()=>c.destroy(),panel:c};},
  library:()=>{let c;const ai=ownAi(()=>c);const models=new ModelLibrary({document,allowedKinds:['aircraft','person'],el:(...args)=>c.el(...args),load:s.libraryPanel.models?.load});c=copyPanel(s.libraryPanel,{models,aiLibrary:ai});const catalog=work.assets??s.libraryPanel.models?.catalog;if(catalog)models.setCatalog(catalog);return {
   render:body=>c.render(body),setAssets:catalog=>models.setCatalog(catalog),close:()=>{c.body=null;models.container=null;},destroy:()=>{c.body=null;models.container=null;},panel:c};},
  analysis:({node})=>{const c=copyPanel(s.operationsAnalysis,{...common,onOpen:()=>{focusMode.set(false);mainWorkspace?.paintContext();},onLayoutChange:()=>mainWorkspace?.updateLayout(),isSideVisible:()=>mainWorkspace?mainWorkspace.isVisible(node):node.isConnected});return {
   render:body=>mainWorkspace?c.mountWorkspace(body):c.render(body),
   activate:()=>{onOperationsPanel('analysis');c.activateWorkspace?.();},deactivate:()=>c.deactivateWorkspace?.(),
   close:()=>mainWorkspace?c.unmountWorkspace():c.close(),destroy:()=>c.destroy(),panel:c};},
  stakeholders:()=>{
   const p=copyPanel(s.pilotPanel,common),v=copyPanel(s.vertiportPanel,common),d=copyPanel(s.psuDeckView),u=copyPanel(s.psuPanel,{...common,deckView:d});
   pilot(p);port(v);deck(d);psu(u);const c=copyPanel(s.stakeholderPanel,{pilotPanel:p,vertiportPanel:v,psuPanel:u,hideRoleTabs:false,
    onChange:()=>mainWorkspace?.paintContext()});
   let body=null;return {render:host=>{body=host;c.render(host);},activate:()=>{if(!c.body&&body)c.render(body);},
    deactivate:()=>c.deactivate(),close:()=>c.deactivate(),destroy:()=>{c.destroy();p.destroy();v.destroy();u.destroy();},panel:c};
  },
  simulation:options=>planningController(options),
  environment:options=>planningController(options,true),
 },onActivate:(kind,c)=>{if(kind==='simulation'||kind==='environment'||kind==='analysis'||kind==='stakeholders')c.activate?.();}});
 // Settings are multiple views of one browser preference set, not separate settings stores.
 const openSettings=(template,{docked=false}={})=>{
  const target=docked?mainWorkspace:workspace;
  if(!settings.has(target))settings.set(target,new SettingsWindows({document,workspace:target,template,singleton:true,
    label:template.getAttribute('aria-label')??'설정',...(docked?{kind:'work-settings',width:420,dockButton:document.getElementById('settings')}:{})}));
  return settings.get(target).open();
 };
 return {work,openSettings,destroy(){for(const view of settings.values())view.destroy();work.destroy();for(const g of groups)g.destroy();for(const item of retained)item.destroy?.();}};
}
