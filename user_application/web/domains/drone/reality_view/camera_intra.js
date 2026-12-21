import {independentAvc} from '/communication/drone_camera_stream.js';

// Four native 2048 px square sensors share a single exposure and an independently
// decodable picture. Quantizer mode preserves facade detail as the drone turns.
const codec = 'avc1.64003e';
const encoderConfig = (width, height) => ({codec, width, height, framerate:10, avc:{format:'annexb'},
  bitrateMode:'quantizer', latencyMode:'realtime', hardwareAcceleration:'prefer-hardware'});
// Annex B alone on some hardware omits the full-range flag. DRV2 defines the
// RGB conversion explicitly, including for a single frame opened from disk.
const colorSpace = {primaries:'bt709', transfer:'iec61966-2-1', matrix:'bt709', fullRange:true};
const decoderConfig = {codec, colorSpace, optimizeForLatency:true, hardwareAcceleration:'prefer-hardware'};

export async function canEncodeCameraAvc(rig) {
  try {
    const rows=Math.ceil((rig.mounts.length+(rig.axial_mounts?.length??0))/2);
    const result = await VideoEncoder.isConfigSupported(encoderConfig(rig.width_px*2, rig.height_px*rows));
    return result.supported && result.config.bitrateMode === 'quantizer' && typeof VideoFrame === 'function';
  } catch { return false; }
}

export async function canDecodeCameraAvc() {
  try {
    return (await VideoDecoder.isConfigSupported({...decoderConfig, codedWidth:4096, codedHeight:4096})).supported;
  } catch { return false; }
}

export class CameraIntraEncoder {
  constructor() {
    this.pending = new Map();
    this.serial = 0;
  }

  async encode(canvas, jpeg, budget, qualities) {
    if (this.closed) throw Error('Camera closed');
    if (this.disabled) return jpeg.encode(canvas, budget, qualities);
    const timestamp = ++this.serial;
    let frame;
    try {
      // Freeze before yielding. The next physical exposure can reuse the WebGL target.
      frame = new VideoFrame(canvas, {timestamp});
      if (!this.encoder) {
        this.encoder = new VideoEncoder({
          output: (chunk, metadata) => {
            if (metadata?.decoderConfig) {
              const supplied = metadata.decoderConfig.colorSpace;
              this.correctColor = Object.entries(colorSpace).every(([key,value]) => supplied?.[key] === value);
              if (!this.correctColor) this.disabled = true;
            }
            if (!this.correctColor || !this.pending.has(chunk.timestamp) || chunk.type !== 'key' || chunk.byteLength > budget) return;
            const bytes = new Uint8Array(chunk.byteLength);
            chunk.copyTo(bytes);
            this.pending.set(chunk.timestamp, bytes);
          },
          error: () => {this.disabled = true;},
        });
        this.encoder.configure(encoderConfig(frame.codedWidth, frame.codedHeight));
      }
      this.pending.set(timestamp, null);
      this.encoder.encode(frame, {keyFrame:true, avc:{quantizer:9}});
      await this.encoder.flush();
      const video = this.pending.get(timestamp);
      if (video && independentAvc(video)) {frame.close(); return {avc:video};}
    } catch {
      this.disabled = true;
    } finally {
      this.pending.delete(timestamp);
    }
    if (this.closed) {frame?.close(); throw Error('Camera closed');}
    if (!frame) return jpeg.encode(canvas, budget, qualities);
    // On failure the frozen frame still supplies JPEG at the very same exposure.
    let bitmap;
    try {
      bitmap = await createImageBitmap(frame);
      return await jpeg.encode(bitmap, budget, qualities);
    } finally {bitmap?.close(); frame.close();}
  }

  dispose() {
    this.closed = true;
    if (this.encoder && this.encoder.state !== 'closed') this.encoder.close();
  }
}

export class CameraIntraDecoder {
  constructor() {
    this.pending = new Map();
    this.serial = 0;
  }

  async bitmap(packet, fallback) {
    if (packet.format !== 'avc') return createImageBitmap(packet.jpeg);
    const timestamp = ++this.serial;
    let picture;
    try {
      if (this.disabled) throw Error('Camera AVC decoder unavailable');
      if (!this.decoder) {
        this.decoder = new VideoDecoder({
          output: frame => {
            if (this.pending.has(frame.timestamp)) this.pending.set(frame.timestamp, frame);
            else frame.close();
          },
          error: () => {this.disabled = true;},
        });
        this.decoder.configure(decoderConfig);
      }
      this.pending.set(timestamp, null);
      this.decoder.decode(new EncodedVideoChunk({type:'key', timestamp, data:packet.video}));
      await this.decoder.flush();
      picture = this.pending.get(timestamp);
      if (!picture) throw Error('Missing camera picture');
      return await createImageBitmap(picture);
    } catch (error) {
      if (this.closed || !fallback) throw error;
      return createImageBitmap(await fallback());
    } finally {
      (picture ?? this.pending.get(timestamp))?.close();
      this.pending.delete(timestamp);
    }
  }

  dispose() {
    this.closed = true;
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close();
    for (const frame of this.pending.values()) frame?.close();
    this.pending.clear();
  }
}
