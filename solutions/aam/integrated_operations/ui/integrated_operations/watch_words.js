// The words of the monitored day: the stage of a flight, the names of the vertiports, the regions and the weather.
import {updateReadout} from '../../../../../platform/web/dom_builder.js';

// The Korean words are those of the names on the map.
const {uamPhaseName}=await import(import.meta.url.startsWith('file:')?'../../../../../visualization/web/entity_labels.js':'/visualization/entity_labels.js');

const PHASES={parked:'Parked',connecting:'Connecting',charging:'Charging',complete:'Charged',unavailable:'Charger unavailable',
  gate_out:'Taxi',takeoff:'Takeoff',climb:'To cruise',cruise:'Cruise',hold:'Holding',descent:'To landing',landing:'Landing',gate_in:'Taxi'};
const CHARGE={connecting:'충전 연결 중',unavailable:'충전 불가'};
export const phaseWord=(phase,english,charge=null)=>english?PHASES[phase==='parked'&&PHASES[charge]?charge:phase]??'':
  phase==='parked'&&CHARGE[charge]||uamPhaseName(phase,['charging','complete'].includes(charge)?{charging_connection:{state:charge}}:{});
export const REGIONS={all:['전체','All'],seoul:['수도권','Seoul'],ulsan:['울산','Ulsan']};
const WEATHER={sun:'Clear',partly:'Few clouds',broken:'Broken clouds',cloud:'Overcast',snow:'Snow',rain:'Rain',fog:'Fog',storm:'Storm'};
const CITIES={'여의도':'Yeouido','잠실':'Jamsil','상암':'Sangam','용산':'Yongsan','목동':'Mokdong','미아':'Mia',
  '봉천':'Bongcheon','사당':'Sadang','성수':'Seongsu','연신내':'Yeonsinnae','천호':'Cheonho','광화문':'Gwanghwamun',
  '강남':'Gangnam','가산':'Gasan','마곡':'Magok','망우':'Mangu','수서':'Suseo','인천':'Incheon',
  '태화강역':'Taehwagang Station','울산역':'Ulsan Station','울산 UAM 클러스터':'Ulsan UAM Cluster',
  '중구 우정혁신도시':'Ujeong Innovation City','효문역, 울산공항':'Hyomun Station, Ulsan Airport',
  '일산 선착장':'Ilsan Pier','덕하역':'Deokha Station','여천, 신정2동':'Yeocheon, Sinjeong 2-dong',
  '신명로':'Sinmyeong-ro','남창역':'Namchang Station'};
export const portName=(name,english)=>english?CITIES[name]??name:name;

// The weather as it is said over the map: its name, the temperature and the wind. Empty while nothing was received.
export function weatherWords(point,kind,label,english){
  if(!point||point.stale)return {sky:'',wind:''};
  const warm=Number.isFinite(point.temperature_c)?' '+Math.round(point.temperature_c)+'°C':'';
  const speed=point.wind_speed_ms,from=point.wind_direction_deg;
  return {sky:(english?WEATHER[kind]??'Unknown':label)+warm,
    wind:Number.isFinite(speed)&&speed>=0?(speed>0&&Number.isFinite(from)?Math.round(from)%360+'° ':'')+speed.toFixed(1)+' m/s':''};
}
export const set=updateReadout;
