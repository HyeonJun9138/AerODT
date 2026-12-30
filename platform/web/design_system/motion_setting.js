// Puts the chosen motion in force before the application starts; the rule itself lives in motion.js.
import {DEFAULT_MOTION,installMotion} from './motion.js';

// Called by the page before the application is loaded, so the first screen the
// application draws already moves the way that was chosen.
export function installScreenMotion(document=globalThis.document,{storage}={}){
  return installMotion({window:document?.defaultView??globalThis.window,document,storage});
}
export {DEFAULT_MOTION};
