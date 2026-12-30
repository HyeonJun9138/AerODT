import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../../../platform/web/app.js',import.meta.url),'utf8');
// Execute the application's own callback of the full screen (shell/stage_only.js) with camera spies.
const body=source.match(/document\.addEventListener\('aerodt-stage-only',\(\{detail:\{on\}\}\)=>\{([\s\S]*?)\n\}\);/)[1];
const change=new Function('liveGlobe','on',body);
test('the full screen leaves a cockpit alone, of one aircraft or of many',()=>{
 for(const single of [false,true])for(const on of [true,false])
  change({cockpit:{active:true,single},tracking:false,approaching:false,focus:()=>assert.fail('the seat is kept')},on);
});
test('an unfollowed external view starts following, but existing tracking and approach stay intact',()=>{
 for(const flags of [{},{tracking:true},{approaching:true}]){
  let followed=0;const globe={cockpit:{active:false},focus:()=>followed++,...flags};
  change(globe,true);assert.equal(followed,Object.keys(flags).length?0:1);
  change(globe,false);assert.equal(followed,Object.keys(flags).length?0:1);
 }
});
