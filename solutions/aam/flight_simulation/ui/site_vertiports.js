// A flying site that is a vertiport (VehicleTwin, the Jamsil deck): the decks the flight uses are drawn as AAM's
// OpsSim draws them (vertiport_layer.js, from the same compiled layout), and every other vertiport of the area
// is marked where it stands by an arrow and its name.
import {VertiportLayer, footprintsOf, insideFootprint, overlapsFootprint} from '/visualization/vertiport_layer.js';
import {HOST_OUTSET_M, HOST_RETRIES, HOST_RETRY_MS, HostBuildings} from '/visualization/deck_host_buildings.js';

const PIN_FONT = '600 26px Pretendard, "Segoe UI", system-ui, sans-serif';
// How far above its deck (or the ground) a name stands, and from how far it is read.
const PIN_LIFT_M = 70, PIN_FAR_M = 60000;

// A name over a down arrow, drawn once per vertiport. The destination is the accent colour.
export function pinCanvas(document, name, {accent = false} = {}) {
  const canvas = document.createElement('canvas'), measure = canvas.getContext('2d');
  measure.font = PIN_FONT;
  const width = Math.ceil(measure.measureText(name).width) + 36, height = 74;
  canvas.width = width; canvas.height = height;
  const g = canvas.getContext('2d');
  const fill = accent ? '#0b84cc' : 'rgba(22,34,44,.86)';
  g.fillStyle = fill; g.strokeStyle = 'rgba(255,255,255,.9)'; g.lineWidth = 2;
  g.beginPath(); g.roundRect(1, 1, width - 2, 44, 9); g.fill(); g.stroke();
  // The arrow under the name points at the deck.
  g.beginPath(); g.moveTo(width / 2 - 11, 46); g.lineTo(width / 2 + 11, 46); g.lineTo(width / 2, 72); g.closePath(); g.fill(); g.stroke();
  g.font = PIN_FONT; g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(name, width / 2, 24);
  return canvas;
}

export class SiteVertiports {
  // `onDeck(id, top)` hears the height (m above the ellipsoid) a drawn deck's top came to stand at. The decks are
  // measured once `ready` resolves (the ground is attached); one measured too early is measured again (tick).
  constructor(C, viewers, site, {document, language = 'ko', onDeck = () => {}, ready = null}) {
    this.C = C; this.site = site; this.entities = []; this.layers = [];
    const records = site.vertiports.filter(item => item.record).map(item => item.record);
    viewers.forEach((viewer, index) => {
      const scene = viewer.scene;
      const layer = new VertiportLayer(C, viewer, {
        groundHeights: async points => {
          const provider = scene.terrainProvider;
          const places = points.map(point => C.Cartographic.fromDegrees(point.longitude, point.latitude));
          try {
            if (provider?.availability) return (await C.sampleTerrainMostDetailed(provider, places)).map(place => place.height ?? null);
            if (Number.isFinite(provider?.metadata?.max_level)) {
              return (await C.sampleTerrain(provider, provider.metadata.max_level, places)).map(place => place.height ?? null);
            }
          } catch { /* the drawn ground answers below */ }
          return places.map(place => scene.globe.getHeight(place) ?? null);
        },
        heightAt: (longitude, latitude) => scene.globe.getHeight(C.Cartographic.fromDegrees(longitude, latitude)),
        // The first picture is the one the flight is stood on. A deck whose ground is not measured yet is not said.
        onPlaced: (id, info) => {if (index === 0 && Number.isFinite(info?.top) && !layer.grounds.get(id)?.uncertain) onDeck(id, info.top);},
      });
      layer.setLabelsVisible?.(false);
      void Promise.resolve(ready).catch(() => {}).then(() => layer.show(records)).catch(() => {});
      this.layers.push(layer);
    });
    // The marks are in the main picture only: the onboard camera's is a camera's.
    const [viewer] = viewers;
    this.pins=[];
    for (const item of site.vertiports) {
      if (item.role === 'origin') continue;
      const name = language === 'en' ? item.name_en : item.name;
      const goal=item.role==='destination',image=pinCanvas(document,name,{accent:goal});
      this.entities.push(viewer.entities.add({
        position: C.Cartesian3.fromDegrees(item.longitude, item.latitude, item.platform_height_m + PIN_LIFT_M),
        billboard: {
          image,
          verticalOrigin: C.VerticalOrigin.BOTTOM, heightReference: C.HeightReference.RELATIVE_TO_GROUND,
          disableDepthTestDistance: goal ? Number.POSITIVE_INFINITY : 0,
          scaleByDistance: new C.NearFarScalar(400, .62, 30000, .38),
          distanceDisplayCondition: new C.DistanceDisplayCondition(250, PIN_FAR_M),
        },
      }));
      const place=C.Cartographic.fromDegrees(item.longitude,item.latitude);
      this.pins.push({goal,item,place,entity:this.entities.at(-1),width:image.width*.62,height:image.height*.62});
    }
    this.pins.sort((a,b)=>Number(b.goal)-Number(a.goal));
    this.viewer = viewer;
  }

  // Nameplates stay attached to their geographic anchor. Never move a pin
  // onto a different deck to make space. Reserve the destination first.
  layoutPins(reserved) {
    const {C,viewer:{scene},pins}=this;
    const {clientWidth:w,clientHeight:h}=scene.canvas;
    const project=C.SceneTransforms.worldToWindowCoordinates;
    const boxes=reserved.slice();
    for(const pin of pins){
      const at=pin.position,eye=scene.camera?.positionWC;
      const distance=eye&&at?C.Cartesian3.distance(at,eye):null;
      const p=at&&(distance==null||distance>=250&&distance<=PIN_FAR_M)
        ?project(scene,at,pin.screen??=new C.Cartesian2()):null;
      const extra=pin.entity.show?4:12;
      const box=pin.box??={};
      let show=false;
      if(p){
        box.left=p.x-pin.width/2;box.right=p.x+pin.width/2;
        box.top=p.y-pin.height;box.bottom=p.y;
        show=box.left>=extra && box.top>=extra && box.right<=w-extra && box.bottom<=h-extra &&
          !boxes.some(b=>box.left<b.right+extra && box.right>b.left-extra && box.top<b.bottom+extra && box.bottom>b.top-extra);
        if(show)boxes.push(box);
      }
      if(pin.entity.show!==show)pin.entity.show=show;
    }
  }

  // One admission per rendered frame per viewer. A hidden camera must not
  // fill its queue or hold up the main view. The frame time is in ms.
  drawFacilities(index, time) {
    this.layers[index]?.tickFacilityDetail(time, time);
  }

  facilitiesReady(feed) {
    return !this.layers[0]?.facilityDetail?.pendingVisible && (!feed || !this.layers[1]?.facilityDetail?.pendingVisible);
  }

  // The layers' own beat: their lamps, and the measuring again of a deck that stood on unmeasured ground.
  tick(seconds) {
    for (const layer of this.layers) {
      const sky = layer.scene?.aerodtAtmosphere;
      layer.tickLights(seconds, sky?.active ? sky.parameters : null);
    }
    if(this.pins && !(seconds-this.pinsAt<1)){
      this.pinsAt=seconds;
      for(const pin of this.pins){
        const h=this.viewer.scene.globe.getHeight(pin.place)??0;
        if(pin.ground===h)continue;
        pin.ground=h;
        const {longitude,latitude,platform_height_m}=pin.item;
        pin.position=this.C.Cartesian3.fromDegrees(longitude,latitude,h+platform_height_m+PIN_LIFT_M);
      }
    }
  }

  clearBuildings(buildings) {
    const collection = this.C.ClippingPolygonCollection;
    if (this.buildingRequest || !collection || !this.C.ClippingPolygon) return;
    const layers = buildings.filter(layer => collection.isSupported(layer.viewer.scene));
    if (!layers.length) return;
    const sites = [];
    for (const {record} of this.site.vertiports) {
      const layout = record?.layout;
      const [deck] = footprintsOf([layout], 0);
      if (deck) sites.push({layout, deck});
    }
    if (!sites.length) return;

    const decks = sites.map(site => site.deck);
    const clips = footprintsOf(sites.map(site => site.layout));
    const apply = rings => layers.forEach(layer => layer.setDeckFootprints(rings));
    apply(clips);
    // Both views draw the same decks. Look up their buildings once, including any stands or
    // walls outside a deck, using the same footprints and neighbour clearance as the operations map.
    const hosts = new HostBuildings({overlaps: overlapsFootprint, inside: insideFootprint});
    this.buildingRequest = new AbortController();
    const {signal} = this.buildingRequest;
    const resolve = async attempt => {
      const result = await hosts.under(decks, clips, {signal});
      if (signal.aborted) return;
      if (result.hosts.length || result.reaches.some(reach => reach > 0)) {
        const outlines = sites.map(({layout}, i) => result.reaches[i] > 0
          ? footprintsOf([layout], HOST_OUTSET_M + result.reaches[i])[0] : clips[i]);
        apply([...outlines, ...result.hosts]);
      }
      if (result.failed.length && attempt < HOST_RETRIES) {
        this.buildingRetry = setTimeout(() => resolve(attempt + 1), HOST_RETRY_MS);
      }
    };
    void resolve(0);
  }

  destroy() {
    this.buildingRequest?.abort();
    clearTimeout(this.buildingRetry);
    for (const entity of this.entities.splice(0)) this.viewer.entities.remove(entity);
    if(this.pins)this.pins.length=0;
    for (const layer of this.layers.splice(0)) layer.destroy?.();
  }
}

// Where a deck lies about the flight's origin: its centre in local metres and the radius its top reaches.
export function deckDisc(site, id) {
  const item = site.vertiports?.find(port => port.id === id);
  const platform = item?.record?.layout?.platform;
  if (!item || !platform) return null;
  const [east = 0, north = 0] = platform.outline_center_m ?? [0, 0];
  const radius = platform.outline_radius_m ?? Math.hypot(...(platform.size_m ?? [60, 60])) / 2;
  return {north: item.north_m + north, east: item.east_m + east, radius};
}
