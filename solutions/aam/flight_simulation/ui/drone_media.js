const MIME_TYPES = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
// Said in Korean with the English beside it; the studio shows the one of the page's language.
const unsupported = () => Object.assign(new Error('WebM 녹화 미지원 브라우저'), {message_en: 'WebM recording not supported by this browser'});

export class FlightMedia {
  constructor(window, onSaved) {
    this.window = window;
    this.onSaved = onSaved;
    this.items = [];
    this.disposed = false;
  }

  save(blob, kind, state, size = {}) {
    if (this.disposed) return null;
    const index = this.items.length + 1;
    const title = 'AerODT-Flight-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + index;
    const item = {kind, name: title + (kind === 'video' ? '.webm' : '.png'),
      url: this.window.URL.createObjectURL(blob), time: state.time_s, altitude: state.altitude_m,
      heading: state.heading_deg, ...size};
    this.items.unshift(item);
    this.onSaved(item);
    return item;
  }

  start(canvas, state, onStop) {
    if (this.recorder) return;
    if (typeof canvas.captureStream !== 'function' || !this.window.MediaRecorder) {
      throw unsupported();
    }
    const mimeType = MIME_TYPES.find(type => this.window.MediaRecorder.isTypeSupported(type));
    if (!mimeType) throw unsupported();
    const stream = canvas.captureStream(24);
    let recorder;
    try {
      recorder = new this.window.MediaRecorder(stream, {mimeType, videoBitsPerSecond: 4_500_000});
      const parts = [];
      const size = {width: canvas.width, height: canvas.height};
      recorder.addEventListener('dataavailable', event => {if (event.data.size) parts.push(event.data);});
      recorder.addEventListener('stop', () => {
        stream.getTracks().forEach(track => track.stop());
        this.recorder = null;
        const durationS = Math.max(0, (this.window.performance.now() - startedAt) / 1000);
        if (parts.length) this.save(new this.window.Blob(parts, {type: mimeType}), 'video', state, {...size, durationS});
        onStop(Boolean(parts.length));
      }, {once: true});
      recorder.addEventListener('error', () => {
        if (recorder.state === 'inactive') {
          stream.getTracks().forEach(track => track.stop());
          this.recorder = null;
          onStop(false);
        }
      }, {once: true});
      const startedAt = this.window.performance.now();
      recorder.start(200);
      this.recorder = recorder;
    } catch (error) {
      stream.getTracks().forEach(track => track.stop());
      throw error;
    }
  }

  stop() {
    if (this.recorder?.state === 'recording') this.recorder.stop();
  }

  destroy() {
    this.disposed = true;
    this.stop();
    for (const item of this.items) this.window.URL.revokeObjectURL(item.url);
    this.items = [];
  }
}
