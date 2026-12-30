// View the reported infrastructure without changing the saved Simulation files.
export class OperatingEnvironment {
  constructor({readRevision,read,globe,onChange=()=>{}}){Object.assign(this,{readRevision,read,globe,onChange});this.source=null;this.revision=null;this.pending=null;this.closed=false;}
  refresh(options){
    if(this.closed||!this.globe())return Promise.resolve(false);
    this.pending??=this.updateMap(options).finally(()=>{this.pending=null;});
    return this.pending;
  }
  async updateMap({ready,onPlaced}={}){
    try{
      // The first environment already includes its revision. Poll the smaller
      // resource only after there is a displayed map to compare it with.
      if(this.value){
        const stamp=await this.readRevision();if(this.closed)return false;
        if(stamp.revision===this.revision)return true;
      }
      // The document can travel while Cesium prepares the map. Only measure
      // heights after that map's terrain provider and camera are in place.
      const value=ready?(await Promise.all([this.read(),ready]))[0]:await this.read();
      if(this.closed)return false;
      this.source=value.source;
      const globe=this.globe();
      // Terrain samples depend on coordinates only. Settle the deck tops
      // before using them, so a FATO never flashes at terrain height.
      const deck=globe?.showVertiports(value.vertiports||[],onPlaced&&((n,total)=>{
        if(!this.closed)onPlaced(n,total);
      }));
      const survey=globe?.prepareRouteHeights?.(value.network);
      await deck;
      if(this.closed)return false;
      await this.globe()?.showRoutes(value.network,value.segments,survey);
      if(this.closed)return false;
      this.revision=value.revision;this.value=value;
      this.globe()?.setScenarioPassengers?.(true);
      this.onChange(value);
      return true;
    }catch{this.revision=null;return false;}
  }
  // Only the local scenario describes the saved editor contents. The
  // map is already placed. Populate the two planning panels without a
  // second GET, draw, or an editable reference into its reported data.
  prepareEditors(ports,routes){
    const v=this.value;
    if(this.closed||v?.source!=='scenario'||!Array.isArray(v.vertiports)||!v.network||
       v.revision!==this.revision)return false;
    ports.setSavedPorts(structuredClone(v.vertiports));
    routes.setSavedRoutes(structuredClone(v.network));
    return true;
  }
  close(){this.closed=true;}
}
