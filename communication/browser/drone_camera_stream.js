const HEADER_BYTES = 16;
const MAGIC = 0x44525631; // DRV1
const AVC_MAGIC = 0x44525632; // DRV2
const CALIBRATION = 0x41445443; // ADTC inside a JPEG APP15 segment
const MAX_CALIBRATION = 8192;
const MAX_OBSERVATION = 48 * 1024;
export const MAX_CAMERA_JPEG_BYTES = 16 * 1024 * 1024 - HEADER_BYTES - 8 - MAX_OBSERVATION;
export const WIDE_RGB_TILES_TYPE = 'application/vnd.aerodt.wide-traffic-rgb-tiles.v1';

// A full inference queue may refuse a frame before consuming it. Retry the
// identical exposure briefly, within one deadline shared by all attempts.
export async function postStreetExposure(url,body,accept,{signal=AbortSignal.timeout(20000),contentType}={}){
  signal.throwIfAborted();
  const headers={Accept:accept};
  if(contentType)headers['Content-Type']=contentType;
  const request={method:'POST',body,headers,signal};
  let response=await fetch(url,request),retried=false;
  for(const delay of [45,105]){
    if(response.status!==429)break;
    await response.arrayBuffer();
    await new Promise(resolve=>setTimeout(resolve,delay));
    signal.throwIfAborted();
    retried=true;response=await fetch(url,request);
  }
  return {response,retried};
}

const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0]===1;

export function packWideTrafficPixels(rgba,side,bottomUp=false){
  if(!Number.isSafeInteger(side)||side<1||rgba.byteLength!==6*side*side*4){
    throw Error('Unexpected wide camera atlas size');
  }
  const rgb=new Uint8Array(6*side*side*3);
  const stride=2*side;
  const hasAlignedRows=littleEndian&&side%4===0&&rgba.byteOffset%4===0;
  const input=hasAlignedRows?new Uint32Array(rgba.buffer,rgba.byteOffset,rgba.byteLength/4):null;
  const output=hasAlignedRows?new Uint32Array(rgb.buffer):null;
  let index=0;
  for(let tile=0;tile<6;tile++){
    const top=Math.floor(tile/2)*side,column=(tile%2)*side;
    for(let row=0;row<side;row++){
      const atlasRow=top+row;
      const start=(bottomUp?3*side-1-atlasRow:atlasRow)*stride+column;
      const stop=start+side;
      if(input){
        // Four RGBA pixels occupy three RGB words. Alpha bytes are discarded.
        for(let pixel=start;pixel<stop;pixel+=4){
          const a=input[pixel],b=input[pixel+1],c=input[pixel+2],d=input[pixel+3];
          output[index++]=(a&0xffffff)|(b<<24);
          output[index++]=((b>>>8)&0xffff)|(c<<16);
          output[index++]=((c>>>16)&0xff)|(d<<8);
        }
      }else{
        for(let pixel=4*start;pixel<4*stop;pixel+=4){
          rgb[index++]=rgba[pixel];
          rgb[index++]=rgba[pixel+1];
          rgb[index++]=rgba[pixel+2];
        }
      }
    }
  }
  return rgb;
}

export function packWideTrafficRgb(rgba,side,bottomUp=false){
  return new Blob([packWideTrafficPixels(rgba,side,bottomUp)],{type:WIDE_RGB_TILES_TYPE});
}

export function unpackWideTrafficRgb(rgb,side){
  if(!Number.isSafeInteger(side)||side<1||rgb.byteLength!==6*side*side*3){
    throw Error('Unexpected wide camera RGB size');
  }
  const rgba=new Uint8ClampedArray(6*side*side*4);
  const aligned=littleEndian&&side%4===0&&rgb.byteOffset%4===0;
  const input=aligned?new Uint32Array(rgb.buffer,rgb.byteOffset,rgb.byteLength/4):null;
  const output=aligned?new Uint32Array(rgba.buffer):null;
  let index=0;
  for(let tile=0;tile<6;tile++){
    const top=Math.floor(tile/2)*side,column=(tile%2)*side;
    for(let row=0;row<side;row++){
      const start=(top+row)*2*side+column;
      const stop=start+side;
      if(input){
        for(let pixel=start;pixel<stop;pixel+=4){
          const a=input[index++],b=input[index++],c=input[index++];
          output[pixel]=0xff000000|(a&0xffffff);
          output[pixel+1]=0xff000000|(a>>>24)|((b&0xffff)<<8);
          output[pixel+2]=0xff000000|(b>>>16)|((c&0xff)<<16);
          output[pixel+3]=0xff000000|(c>>>8);
        }
      }else{
        for(let pixel=4*start;pixel<4*stop;pixel+=4){
          rgba[pixel]=rgb[index++];
          rgba[pixel+1]=rgb[index++];
          rgba[pixel+2]=rgb[index++];
          rgba[pixel+3]=255;
        }
      }
    }
  }
  return rgba;
}

export async function openWideTrafficPhoto(source,side){
  const packed=source instanceof Uint8Array?source:new Uint8Array(await source.arrayBuffer());
  const image=new ImageData(unpackWideTrafficRgb(packed,side),2*side,3*side);
  return createImageBitmap(image);
}

export function expandTrafficTiles(raw,side){
  const tile=16,area=tile*tile,n=side*side,grid=side/tile;
  if(!Number.isInteger(grid)||grid<2||grid%2||side>4096)throw Error('Unexpected traffic atlas size');
  const header=Math.ceil(grid*grid/8),src=new Uint8Array(raw);
  if(src.length<header||(src.length-header)%(5*area))throw Error('Invalid traffic tiles length');
  const pixels=new Uint8ClampedArray(4*n),intervals=new Uint8ClampedArray(4*n);
  let start=header;
  for(let i=0;i<grid*grid;i++){
    if(!(src[i>>3]&(1<<(i&7))))continue;
    if(start+5*area>src.length)throw Error('Missing traffic tile');
    const origin=(Math.floor(i/grid)*side+i%grid)*tile;
    for(let y=0;y<tile;y++){
      let k=4*(origin+y*side),j=start+y*tile;
      for(let x=0;x<tile;x++,j++,k+=4){
        const d=src[j+area];pixels[k]=src[j];pixels[k+1]=d;pixels[k+2]=src[j+2*area];pixels[k+3]=255;
        intervals[k]=d-src[j+3*area];intervals[k+1]=d+src[j+4*area];intervals[k+3]=255;
      }
    }
    start+=5*area;
  }
  if(start!==src.length)throw Error('Unexpected trailing traffic tiles');
  return {pixels,intervals};
}

export function expandOpticalPlanes(raw,side){
  const n=side*side;
  if(!Number.isSafeInteger(side)||side<=0||raw.byteLength!==5*n)throw Error('Unexpected optical planes');
  const src=new Uint8Array(raw),out=new Uint8Array(8*n);
  for(let i=0,k=0,j=4*n;i<n;i++,k+=4,j+=4){
    const depth=src[n+i];
    out[k]=src[i];out[k+1]=depth;out[k+2]=src[2*n+i];out[k+3]=255;
    out[j]=depth-src[3*n+i];out[j+1]=depth+src[4*n+i];out[j+3]=255;
  }
  return out.buffer;
}

export function socketUrl(path, location, workspace) {
  const url = new URL(path, location.href);
  if (workspace) url.searchParams.set('adt_workspace', workspace);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url;
}

// Each camera packet must be decodable after an arbitrary seek or a dropped exposure.
export function independentAvc(bytes) {
  let sps = false, pps = false, offset = 0;
  while (offset < bytes.length) {
    let end = offset;
    while (bytes[end] === 0) end++;
    if (end - offset < 2 || bytes[end] !== 1 || end + 2 >= bytes.length) return false;
    const type = bytes[end + 1] & 31;
    if (type >= 1 && type <= 5) return type === 5 && sps && pps;
    if (type === 7) sps = true;
    if (type === 8) pps = true;
    offset = end + 2;
    do {
      offset = bytes.indexOf(0, offset);
      if (offset < 0) return false;
      if (bytes[offset + 1] === 0 && (bytes[offset + 2] === 0 || bytes[offset + 2] === 1)) break;
      offset++;
    } while (offset < bytes.length);
  }
  return false;
}

export function packCameraAvcFrame(sequence, time, video, observation) {
  if (!Number.isFinite(time) || time < 0 || !independentAvc(video)) throw Error('Invalid AVC exposure');
  const metadata = new TextEncoder().encode(JSON.stringify(observation));
  if (!observation || metadata.length > MAX_OBSERVATION || video.length > MAX_CAMERA_JPEG_BYTES) {
    throw Error('Invalid camera observation or picture size');
  }
  const bytes = new Uint8Array(20 + metadata.length + video.length);
  const header = new DataView(bytes.buffer);
  header.setUint32(0, AVC_MAGIC);
  header.setUint32(4, sequence, true);
  header.setFloat64(8, time, true);
  header.setUint32(16, metadata.length, true);
  bytes.set(metadata, 20);
  bytes.set(video, 20 + metadata.length);
  return bytes;
}

export function packCameraFrame(sequence, time, jpeg, observation) {
  const header = new DataView(new ArrayBuffer(HEADER_BYTES));
  header.setUint32(0, MAGIC);
  header.setUint32(4, sequence, true);
  header.setFloat64(8, time, true);
  const parts = [header];
  if (observation) {
    const bytes = new TextEncoder().encode(JSON.stringify(observation));
    if (bytes.length > (observation.version === 2 ? MAX_OBSERVATION : MAX_CALIBRATION)) throw new Error('Camera observation too large');
    const marker = new DataView(new ArrayBuffer(8));
    marker.setUint16(0, 0xffef);
    marker.setUint16(2, bytes.length + 6);
    marker.setUint32(4, CALIBRATION);
    if (jpeg instanceof Uint8Array) parts.push(jpeg.subarray(0, 2), marker, bytes, jpeg.subarray(2));
    else parts.push(jpeg.slice(0, 2), marker, bytes, jpeg.slice(2));
  } else parts.push(jpeg);
  // A compressor running in workers already owns bytes. Send the same DRV1 packet
  // directly so the browser does not spool its large Blob through a second IPC path.
  if (jpeg instanceof Uint8Array) {
    const packet = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0));
    let offset = 0;
    for (const part of parts) {
      packet.set(new Uint8Array(part.buffer, part.byteOffset, part.byteLength), offset);
      offset += part.byteLength;
    }
    return packet;
  }
  return new Blob(parts, {type: 'application/octet-stream'});
}

export function readCameraFrame(buffer) {
  const header = new DataView(buffer);
  if (buffer.byteLength < HEADER_BYTES + 2) throw new Error('Invalid camera frame');
  const time = header.getFloat64(8, true);
  if (!Number.isFinite(time) || time < 0) throw new Error('Invalid simulation time');
  if (header.getUint32(0) === AVC_MAGIC) {
    if (buffer.byteLength <= 20 || buffer.byteLength > 16 * 1024 * 1024) throw Error('Invalid AVC frame');
    const length = header.getUint32(16, true);
    if (!length || length > MAX_OBSERVATION || 20 + length >= buffer.byteLength) throw Error('Invalid camera observation');
    const observation = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, length)));
    const video = new Uint8Array(buffer, 20 + length);
    if (!observation || typeof observation !== 'object' || Array.isArray(observation) || !independentAvc(video)) throw Error('Invalid AVC exposure');
    return {sequence: header.getUint32(4, true), time, observation, format: 'avc', video};
  }
  if (header.getUint32(0) !== MAGIC || header.getUint16(HEADER_BYTES) !== 0xffd8) throw new Error('Invalid DRV1 frame');
  const start = HEADER_BYTES + 2;
  let observation = null;
  if (header.byteLength >= start + 8 && header.getUint16(start) === 0xffef && header.getUint32(start + 4) === CALIBRATION) {
    const length = header.getUint16(start + 2) - 6;
    if (length < 1 || length > MAX_OBSERVATION || start + 8 + length > buffer.byteLength) throw new Error('Invalid camera observation');
    observation = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, start + 8, length)));
    if (length > MAX_CALIBRATION && observation?.version !== 2) throw new Error('Invalid camera observation');
  }
  let image;
  return {sequence: header.getUint32(4, true), time, observation, format: 'jpeg',
    get jpeg() { return image ??= new Blob([new Uint8Array(buffer, HEADER_BYTES)], {type: 'image/jpeg'}); }};
}

// This socket carries pictures only. Reconnecting it never opens another aircraft.
export class CameraStream {
  constructor(scope, session, role, onMessage, onStatus, capacity = 1, avc = false) {
    this.scope = scope;
    this.url = socketUrl('/api/v1/drone/reality-view/' + session + '/' + role, scope.location, scope.aerodtWorkspace);
    if (role === 'publisher' && capacity === 2) this.url.searchParams.set('capacity', '2');
    if (avc) this.url.searchParams.set('intra', 'avc');
    this.onMessage = onMessage;
    this.onStatus = onStatus;
  }

  connect() {
    this.onStatus('connecting');
    const socket = this.socket = new this.scope.WebSocket(this.url);
    socket.binaryType = 'arraybuffer';
    socket.onopen = () => {if (this.socket === socket) this.onStatus('open');};
    socket.onmessage = event => {if (this.socket === socket) this.onMessage(event.data, socket);};
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.onStatus('disconnected');
      this.retry = this.scope.setTimeout(() => this.connect(), 1500);
    };
  }

  close() {
    this.scope.clearTimeout(this.retry);
    const socket = this.socket;
    this.socket = null;
    socket?.close();
  }
}

