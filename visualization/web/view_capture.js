// A still and a film of the picture in sight, for every page that shows a flight: the map (globe.js) and the flight room
// (drone_studio.js). Both are saved at once.
//
// A still is drawn and read in one block: a scene's canvas does not keep its picture after the frame, so a read on the
// next task gives a blank one. It carries the AerODT mark (capture_brand.js).
//
// A film is taken straight off that canvas and carries no mark: a mark would need every frame copied into a canvas of
// our own, and a copy taken later than the render that filled it comes out black, flickering as the two race.
import {drawBranded, loadMark, recordingBitrate, shownMark} from './capture_brand.js';

export const FILM_FPS = 30;
const FILM_TYPES = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];

export class ViewCapture {
  constructor({document = globalThis.document, window = globalThis} = {}) {
    this.document = document; this.window = window; this.recorder = null;
    // A spare copy of the mark, for a picture taken before the page's own has loaded or from a page that shows none.
    // Never awaited by a capture: one without the mark is still a capture.
    this.mark = shownMark(document);
    if (!this.mark) void loadMark(document).then(mark => {this.mark ??= mark;});
  }

  // `draw` draws the scene into `source`, now. The answer is a canvas at the size the scene is drawn.
  still(source, draw) {
    draw();
    const canvas = this.canvas ??= this.document.createElement('canvas');
    if (canvas.width !== source.width || canvas.height !== source.height) {
      canvas.width = source.width; canvas.height = source.height; this.context = null;
    }
    this.context ??= canvas.getContext('2d', {alpha: false});
    return drawBranded(this.context, source, shownMark(this.document) ?? this.mark) ? canvas : source;
  }

  // `onEnd` gets the film once it has ended, or null when nothing of it was kept.
  startFilm(source, onEnd) {
    if (this.recorder) return true;
    const Recorder = this.window.MediaRecorder, stream = Recorder && source.captureStream?.(FILM_FPS);
    if (!stream) return false;
    const type = FILM_TYPES.find(candidate => Recorder.isTypeSupported?.(candidate));
    const end = () => {for (const track of stream.getTracks?.() ?? []) track.stop();};
    try {
      const recorder = new Recorder(stream, {...(type ? {mimeType: type} : {}),
        videoBitsPerSecond: recordingBitrate(source.width, source.height, FILM_FPS)});
      const parts = [], from = this.window.performance.now(), size = {width: source.width, height: source.height};
      recorder.ondataavailable = event => {if (event.data?.size) parts.push(event.data);};
      recorder.onstop = () => {
        end();
        if (this.recorder === recorder) this.recorder = null;
        onEnd(parts.length ? {blob: new this.window.Blob(parts, {type: type ?? 'video/webm'}), ...size,
          durationS: Math.max(0, (this.window.performance.now() - from) / 1000)} : null);
      };
      recorder.start(1000);
      this.recorder = recorder; this.filmingSince = from;
      return true;
    } catch {
      end(); this.recorder = null;
      return false;
    }
  }

  stopFilm() {
    const recorder = this.recorder;
    this.recorder = null;
    try {recorder?.stop();} catch { /* ended by itself */ }
    return Boolean(recorder);
  }

  // How long the film has run, in seconds, or null.
  get filmed() {return this.recorder ? Math.max(0, (this.window.performance.now() - this.filmingSince) / 1000) : null;}
}

// The browser writes the file; nothing is sent anywhere.
export function saveFile(url, name, document = globalThis.document) {
  const link = document.createElement('a');
  link.href = url; link.download = name; document.body.append(link); link.click(); link.remove();
  return true;
}
