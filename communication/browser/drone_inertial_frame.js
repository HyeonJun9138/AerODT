// The optical receiver gets calibrated readings only. FRD gyro is rad/s, specific force is m/s².
const STRIDE = 36;
const MAX_SAMPLES = 520;

export class CameraInertialWindow {
  constructor() { this.rows=[]; }

  append(batch) {
    for(const row of batch??[]){
      if(row.length!==8||!row.every(Number.isFinite))throw Error('Invalid native IMU sample');
      if(this.rows.length && row[0]<=this.rows.at(-1)[0])continue;
      this.rows.push(row);
    }
    if(this.rows.length>MAX_SAMPLES)this.rows.splice(0,this.rows.length-MAX_SAMPLES);
  }

  exposure({time_s,sensors},course) {
    const rows=this.rows.filter(row=>row[1]<=time_s);
    const bytes=new Uint8Array(rows.length*STRIDE), view=new DataView(bytes.buffer);
    rows.forEach(([sequence,t,...values],i)=>{
      const at=i*STRIDE;
      view.setUint32(at,sequence,true);view.setFloat64(at+4,t,true);
      values.forEach((value,j)=>view.setFloat32(at+12+4*j,value,true));
    });
    const gps=sensors?.gps, magnet=sensors?.magnetometer, origin=course.origin;
    return {
      reference:[origin.latitude,origin.longitude,origin.orthometric_height_m],
      imu:btoa(String.fromCharCode(...bytes)), count:rows.length,
      gnss:gps?.has_3d_fix?[gps.time_s,gps.latitude_deg,gps.longitude_deg,gps.altitude_m,...gps.velocity_ned_mps]:null,
      magnetic:magnet?[magnet.time_s,...magnet.field_body_ut]:null,
    };
  }
}

export function readInertialWindow(sensors,exposureTime) {
  if(!sensors||!Number.isInteger(sensors.count)||sensors.count<0||sensors.count>MAX_SAMPLES ||
     typeof sensors.imu!=='string'||sensors.imu.length!==4*Math.ceil(sensors.count*STRIDE/3))
    throw Error('Invalid camera IMU window');
  const bytes=Uint8Array.from(atob(sensors.imu),s=>s.charCodeAt(0)), view=new DataView(bytes.buffer);
  const rows=[];
  for(let i=0;i<sensors.count;i++){
    const at=i*STRIDE,seq=view.getUint32(at,true),t=view.getFloat64(at+4,true);
    const row=[seq,t];
    for(let j=0;j<6;j++)row.push(view.getFloat32(at+12+4*j,true));
    if(!seq||!row.every(Number.isFinite)||t<0||t>exposureTime+1e-8 ||
       (i && (seq<=rows.at(-1)[0]||t<=rows.at(-1)[1])))throw Error('Invalid camera IMU time');
    rows.push(row);
  }
  return rows;
}
