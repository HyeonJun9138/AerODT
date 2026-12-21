// The top view is an orthographic render of projectairsim_airtaxi/model.glb.
// Coordinates are in model metres, +Z right and +X up. The image origin is
// offset from the aircraft origin because the frame is centred on the mesh.
import {AIRCRAFT_VISUALS} from './aircraft_visuals.js';
const airTaxi=AIRCRAFT_VISUALS.find(spec=>spec.id==='projectairsim_airtaxi');
export const AIR_TAXI_PLAN=airTaxi.plan;
export const PLAN_FRAME=airTaxi.frame;
export const AIRCRAFT_SPAN=8.123138783; // asset.json display.native_extent
