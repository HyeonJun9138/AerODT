// UI navigation only: no simulation commands or replay clock changes.
export class OperationsFocus {
  constructor({globe,readDeck,notice=()=>{}}){Object.assign(this,{globe,readDeck,notice});this.revision=0;}
  releaseCarrier(owner){
    if(this.pendingCarrier===owner){this.pendingCarrier=null;++this.revision;}
    const globe=this.globe();
    if(globe?.carrierTarget?.owner===owner)globe.stopTracking();
  }
  carrierControls(owner,record,live,paint){
    const globe=this.globe(),track=globe?.carrierTarget;
    const units=live?.stale?null:live?.carriers?.units;
    if(track?.owner===owner){
      const next=units?.find(u=>u.equipment===track.unit.equipment);
      if(next&&record?.id===track.record.id){track.unit=next;track.deckM=live.deck_m;}
      else this.releaseCarrier(owner);
    }
    if(!globe||!units)return null;
    return {
      selected:globe.carrierTarget?.unit.equipment,
      locate:unit=>globe.carrierPosition(record,unit,live.deck_m),
      pick:async(unit,event)=>{
        const revision=++this.revision;
        if(globe.carrierTarget?.unit.equipment===unit.equipment){
          globe.stopTracking();paint();return;
        }
        const bounds=event?.currentTarget?.closest?.('.ww-shell,.vp-selection-info,.stakeholder-console,.deck-detail')?.getBoundingClientRect();
        const view=globe.viewer?.canvas?.getBoundingClientRect?.();
        let shift=0;
        if(bounds&&view?.width&&bounds.width<view.width*.7){
          const left=bounds.left-view.left,right=view.right-bounds.right;
          if(Math.min(left,right)<view.width*.24)shift=left<right?(bounds.right-view.left)/view.width/2:(bounds.left-view.right)/view.width/2;
        }
        this.pendingCarrier=owner;
        try{
          if(globe.is2D()&&!await globe.setSceneMode('3d'))return;
          if(this.revision!==revision||globe!==this.globe())return;
          if(!globe.followCarrier({record,unit,owner,shift,deckM:live.deck_m}))this.notice('장비 위치 미확인');
          paint();
        }catch{
          if(this.revision===revision)this.notice('장비 위치 미확인');
        }finally{if(this.revision===revision)this.pendingCarrier=null;}
      }
    };
  }
  aircraft(id){
    ++this.revision;
    const globe=this.globe(),key=String(id).includes(':')?id:
      (globe?.items?.has(`physical:${id}`)?`physical:${id}`:`scenario:${id}`);
    if(!id||!globe?.items?.has(key)){this.notice('현재 기체 위치 미확인');return;}
    globe.select(key);
    globe.focus(true); // Explicit focus, not the map's click-to-toggle action.
  }
  async deck(id){
    const revision=++this.revision;
    try{
      const record=await this.readDeck(id);
      if(revision!==this.revision)return;
      const frame=record?.layout?.frame??record;
      if(!Number.isFinite(frame?.latitude)||!Number.isFinite(frame?.longitude))throw new Error('no position');
      this.globe()?.flyToVertiport(frame);
    }catch{
      if(revision===this.revision)this.notice('버티포트 위치 수신 실패');
    }
  }
}
