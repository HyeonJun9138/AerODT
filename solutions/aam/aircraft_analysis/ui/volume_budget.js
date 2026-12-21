// Frame pacing changes the number of physical substeps, never their size.
// Carry only the fractional remainder. Hidden tabs and slow frames must
// not create a backlog of missed steps to be replayed on the next frame.
export class FlowBudget{
  constructor(){
    this.quota=2;this.remainder=0;this.frames=0;
  }
  measured(ms,count){
    if(!(ms>0&&count>0))return;
    const cost=ms/count;
    this.cost=this.cost?this.cost+.25*(cost-this.cost):cost;
  }
  plan(dt,step){
    // Reserve part of 33.3 ms for the airframe, overlays and presentation.
    const available=this.cost?Math.max(1,Math.floor(25/this.cost)):96;
    if(dt>.037)this.quota=Math.max(1,Math.floor(Math.min(this.quota,this.lastCount??2)*.78));
    else if(this.cost||this.frames%4===0){
      this.quota+=this.cost?Math.ceil(this.quota*.25):1;
    }
    this.quota=Math.min(this.quota,available,96);
    const elapsed=this.remainder+Math.min(.035,Math.max(0,dt));
    const due=Math.floor(elapsed/step);
    this.remainder=elapsed-due*step;
    this.frames++;
    if(this.frames===1){
      this.remainder=0;
      return 1;
    }
    this.lastCount=Math.min(due,this.quota);
    return this.lastCount;
  }
  submit(count,step,now=()=>performance.now()){
    // Driver backpressure or a busy main thread can delay submission
    // even when the previous GPU sample was cheap. Stop at a complete
    // projection, never halfway through a physical step.
    const deadline=now()+8;
    for(let i=0;i<count;i++){
      if(i&&i%4===0&&now()>=deadline){
        this.lastCount=this.quota=i;
        return i;
      }
      step();
    }
    return count;
  }
}

// The extension isn't available on all browsers. Poll completed samples
// only. A sparse, bounded queue avoids a synchronous CPU/GPU round trip.
export class FlowTimer{
  constructor(gl){
    this.gl=gl;this.pending=[];
    this.ext=gl.getExtension('EXT_disjoint_timer_query_webgl2');
  }
  begin(budget,count){
    const {gl,ext,pending}=this;
    if(!ext)return;
    if(pending.length&&gl.getParameter(ext.GPU_DISJOINT_EXT))this.dispose();
    while(pending.length&&gl.getQueryParameter(pending[0].query,gl.QUERY_RESULT_AVAILABLE)){
      const sample=pending.shift();
      budget.measured(gl.getQueryParameter(sample.query,gl.QUERY_RESULT)*1e-6,sample.count);
      gl.deleteQuery(sample.query);
    }
    if(!count||pending.length>=4||budget.frames>30&&budget.frames%4||
      gl.getQuery(ext.TIME_ELAPSED_EXT,gl.CURRENT_QUERY))return;
    const query=gl.createQuery();
    if(query){
      gl.beginQuery(ext.TIME_ELAPSED_EXT,query);
      this.current={query,count};
    }
  }
  end(completed){
    if(!this.current)return;
    if(completed!=null)this.current.count=completed;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.pending.push(this.current);this.current=null;
  }
  dispose(){
    this.end();
    for(const {query} of this.pending)this.gl.deleteQuery(query);
    this.pending.length=0;
  }
}
