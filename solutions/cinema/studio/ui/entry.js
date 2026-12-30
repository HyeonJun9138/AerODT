// Both ways into Cinema share its flight preview, model catalogue and hardware budget.
import {ModelGalleryStudio} from './model_gallery_studio.js';
import {handheld} from '/visualization/memory_class.js';
import {getJSON,sendJSON} from '../../../../platform/web/startup_resources.js';

export function openGallery({document,window,host,item,sidebar}){
  return new ModelGalleryStudio({document,window,host,groups:item?.groups,handheld:handheld(),
    sidebar:{fill:node=>sidebar?.fill(node),close:()=>sidebar?.closeDrawer()},
    listDesigns:()=>getJSON('/api/v1/flight-lab/designs'),
    listPorts:()=>getJSON('/api/simulation/vertiports'),
    flightOptions:()=>getJSON('/api/simulation/plans/options'),
    previewPlan:body=>sendJSON('POST','/api/simulation/plans/preview',body)}).start();
}
