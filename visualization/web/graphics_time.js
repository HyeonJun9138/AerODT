// How long the graphics card took over a frame, by its own clock.
//
// The time from one frame to the next comes in whole refreshes of the display. On a 32 Hz display a picture that took
// built-in graphics 47 ms and one that took it 60 both came 62 ms after the one before (measured 2026-12-29), so a rule
// that weighs a smaller picture against a larger one by that time saw no gain where there was a fifth, and could not
// tell a card that is behind from a busy main thread at all. EXT_disjoint_timer_query_webgl2 answers both. Chrome and
// Edge have it on every desktop; where it is missing (Safari, many phones) nothing is ever read here and the callers
// go by the intervals as before. Display only: not a simulation time.
//
// A reading comes two or three frames after its frame, so it carries the `mark` that was set while that frame was
// drawn. A context can run one such clock at a time: a check page that times its own draws sets `held`.
const IN_FLIGHT=3,LONGEST_MS=2000,SILENT_FRAMES=90;
// What the map's picture may take of the time a frame has. The rest is the browser's: the same card puts the page
// together from the map and what lies over it, and that is not in these readings.
export const CARD_SHARE=.95;
// Whether this display's card can tell its time at all.
export function hasGraphicsClock(scene) {
  try{const gl=scene?.context?._gl;return typeof gl?.createQuery==='function'&&Boolean(gl.getExtension?.('EXT_disjoint_timer_query_webgl2'));}catch{return false;}
}
export class GraphicsTime {
  constructor(scene) {
    this.scene=scene;this.gl=scene?.context?._gl;
    this.idle=[];this.waiting=[];this.running=null;this.latest=null;this.mark=null;this.held=false;
    try{this.clock=this.gl?.getExtension?.('EXT_disjoint_timer_query_webgl2')??null;}catch{this.clock=null;}
    if(!this.clock||typeof this.gl.createQuery!=='function'||!scene.preRender||!scene.postRender)return;
    this.removers=[scene.preRender.addEventListener(()=>this.begin()),scene.postRender.addEventListener(()=>this.end())];
  }
  begin() {
    // A frame that failed half way never ended its measure.
    if(this.running)this.end();
    if(this.held||this.waiting.length>=IN_FLIGHT)return;
    // Someone else's clock is running on this context: no reading, and the callers go by the intervals meanwhile.
    if(this.gl.getQuery(this.clock.TIME_ELAPSED_EXT,this.gl.CURRENT_QUERY)){this.answered=false;return;}
    const query=this.idle.pop()??this.gl.createQuery();
    if(!query)return;
    this.gl.beginQuery(this.clock.TIME_ELAPSED_EXT,query);this.running=query;
  }
  end() {
    if(!this.running)return;
    this.gl.endQuery(this.clock.TIME_ELAPSED_EXT);
    this.waiting.push({query:this.running,mark:this.mark});this.running=null;
  }
  // The newest frame the card has finished since this was last asked, {ms, mark}, or null.
  take() {
    const gl=this.gl;let taken=null;
    while(this.waiting.length&&gl.getQueryParameter(this.waiting[0].query,gl.QUERY_RESULT_AVAILABLE)){
      const {query,mark}=this.waiting.shift(),ms=gl.getQueryParameter(query,gl.QUERY_RESULT)/1e6;
      this.idle.push(query);
      if(ms>0&&ms<LONGEST_MS)taken={ms,mark};
    }
    // The card changed its clock (a laptop going to battery): what was measured across that means nothing.
    if(taken&&gl.getParameter(this.clock.GPU_DISJOINT_EXT))taken=null;
    // A clock that falls silent (a check page has it, a card that is reset) is no clock: the callers go by the intervals.
    if(taken){this.answered=true;this.silent=0;}
    else if(this.answered&&(this.silent=(this.silent??0)+1)>SILENT_FRAMES)this.answered=false;
    return taken;
  }
  destroy() {
    for(const remove of this.removers??[])remove();
    this.removers=null;
    if(this.running)this.end();
    for(const query of [...this.idle,...this.waiting.map(entry=>entry.query)])this.gl.deleteQuery(query);
    this.idle.length=this.waiting.length=0;
  }
}
