export const wgs84EccentricitySquared=6.69437999014e-3;

// The aerial camera and schematic map register their paint in the same WGS84
// tangent frame. The map needs horizontal coordinates only.
export class GroundFrame {
  constructor(site,launch=[0,0]){
    const {latitude,longitude}=site.origin,rad=Math.PI/180;
    this.lat=latitude*rad;this.lon=longitude*rad;this.launch=launch;
    const s=Math.sin(this.lat),factor=1-wgs84EccentricitySquared*s*s;
    this.primeVertical=6378137/Math.sqrt(factor);
    this.eScale=this.primeVertical*Math.cos(this.lat);
    this.nScale=6378137*(1-wgs84EccentricitySquared)/factor**1.5;
  }
  ne(lon,lat){return [(lat-this.lat)*this.nScale-this.launch[0],(lon-this.lon)*this.eScale-this.launch[1]];}
}
export function aerialPhotoUrl(x, y, z) {
  return '/api/visualization/vworld/tiles/Satellite/' + z + '/' + y + '/' + x + '.jpeg?v=2';
}
