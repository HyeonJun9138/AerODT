import {trimPortrait} from './aircraft_portrait.js';

self.onmessage = ({data: pixels}) => {
  const box = trimPortrait(pixels);
  self.postMessage({pixels, box}, [pixels.data.buffer]);
};
