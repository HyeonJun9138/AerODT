// One line-icon set for the shell: 24px grid, 1.6 stroke, round caps. Names
// come from the solution manifests, so an unknown name falls back to a dot.
const PATHS=Object.freeze({
  chart:'<path d="M4 4v16h16"/><path d="M7.5 15l3.5-4.5 3 3 4.5-6.5"/>',
  drone:'<circle cx="5.8" cy="5.8" r="2.8"/><circle cx="18.2" cy="5.8" r="2.8"/><circle cx="5.8" cy="18.2" r="2.8"/><circle cx="18.2" cy="18.2" r="2.8"/><path d="m7.8 7.8 8.4 8.4m0-8.4-8.4 8.4"/>',
  calendar:'<rect x="3.5" y="5" width="17" height="16" rx="2"/><path d="M7.5 3v4m9-4v4m-13 3h17M8 14h2m4 0h2m-8 3h2"/>',
  yoke:'<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.5"/><path d="m3.5 9 6.2 2.1m10.8-2.1-6.2 2.1M12 14.5V21"/>',
  lab:'<path d="M8 3h8M10 3v6l-6 9a2 2 0 0 0 1.7 3h12.6a2 2 0 0 0 1.7-3l-6-9V3M7 14h10"/>',
  camera:'<rect x="3" y="6.8" width="18" height="12.2" rx="2.1"/><path d="M8.2 6.8l1.5-2h4.6l1.5 2"/><circle cx="12" cy="12.9" r="3.1"/>',
  plane:'<path d="M10.3 8.3V5a1.7 1.7 0 0 1 3.4 0v3.3l7.3 4.4v2.2l-7.3-2.2v4.4l2.2 2v1.8L12 19.8l-3.9 1.1v-1.8l2.2-2v-4.4L3 14.9v-2.2z"/>',
  radar:'<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><path d="M12 12l6-6"/>',
  network:'<circle cx="12" cy="5" r="2.5"/><circle cx="5" cy="18" r="2.5"/><circle cx="19" cy="18" r="2.5"/><path d="M12 7.5v4.5l-5 4.3M12 12l5 4.3"/>',
  satellite:'<path d="m7 13 4-4 4 4-4 4zM2.5 7.5l3-3 3 3-3 3zM13.5 18.5l3-3 3 3-3 3zM7 9l2 2M13 15l2 2M15 7a3 3 0 0 1 2 2M15 3a7 7 0 0 1 6 6"/>',
  map:'<path d="m3 6 6-2.5 6 2.5 6-2.5V18l-6 2.5-6-2.5-6 2.5zM9 3.5V18M15 6v14.5"/>',
  play:'<rect x="3" y="4.5" width="18" height="15" rx="3"/><path d="M10 8.5v7l5.5-3.5z"/>',
  people:'<circle cx="9" cy="8.2" r="3"/><path d="M3.6 19.2c.4-3.4 2.6-5.3 5.4-5.3s5 1.9 5.4 5.3"/><circle cx="16.6" cy="9.4" r="2.4"/><path d="M15.4 13.6c2.7 0 4.6 1.6 5 4.6"/>',
  forecast:'<path d="M3 19h18M3.5 14.5 9 9l4 4 2-2M17.5 8.5 21 5m-5 0h5v5"/>',
  compare:'<rect x="3.5" y="5" width="7" height="14" rx="1.5"/><rect x="13.5" y="5" width="7" height="14" rx="1.5"/><path d="M6 15l2-3 1.5 1.5M16 14l1.5-3 2 2"/>',
  link:'<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  history:'<path d="M4 8.5a8.4 8.4 0 1 1-.3 6M4 4v4.5h4.5M12 7.5V12l3.2 2"/>',
  globe:'<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="3.6" ry="9"/><path d="M3 12h18"/>',
  branch:'<circle cx="6" cy="5.5" r="2.5"/><circle cx="6" cy="18.5" r="2.5"/><circle cx="18" cy="5.5" r="2.5"/><path d="M6 8v8m.6 0C9 11 17 15 18 8"/>',
  send:'<path d="M4 12 20 4l-5 16-3.5-6.5z"/><path d="m11.5 13.5 3.5-3.5"/>',
  database:'<ellipse cx="12" cy="6" rx="7" ry="2.6"/><path d="M5 6v12c0 1.4 3.1 2.6 7 2.6s7-1.2 7-2.6V6M5 12c0 1.4 3.1 2.6 7 2.6s7-1.2 7-2.6"/>',
  check:'<circle cx="12" cy="12" r="8.5"/><path d="m8 12.3 2.7 2.7L16.2 9"/>',
  library:'<path d="M4 4h4v16H4zM11.5 4v16M14.5 5.5l3.6-.9 3.3 14-3.6.9z"/>',
  layers:'<path d="M4 8.2 12 4l8 4.2-8 4.2zM4 12.2l8 4.2 8-4.2M4 16.2l8 4.2 8-4.2"/>',
  close:'<path d="m6 6 12 12M18 6 6 18"/>',
  home:'<path d="M4 11.2 12 4.5l8 6.7V20h-5v-5.5H9V20H4z"/>',
  sun:'<circle cx="12" cy="12" r="3.6"/><path d="M12 3v2.2M12 18.8V21M3 12h2.2M18.8 12H21M5.6 5.6l1.6 1.6M16.8 16.8l1.6 1.6M18.4 5.6l-1.6 1.6M7.2 16.8l-1.6 1.6"/>',
  moon:'<path d="M19.5 14.6A7.8 7.8 0 0 1 9.4 4.5a7.8 7.8 0 1 0 10.1 10.1z"/>',
  dot:'<circle cx="12" cy="12" r="3"/>',
  vertiport:'<circle cx="12" cy="12" r="8.5"/><path d="M9 8.5v7M15 8.5v7M9 12h6"/>',
  cursor:'<path d="M5.5 4l12 6.2-5 1.6-1.8 5z"/><path d="m13.5 13.5 4.5 4.5"/>',
  pad:'<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.2"/>',
  stand:'<rect x="4.5" y="4.5" width="15" height="15" rx="3"/><path d="M10 16V8h2.6a2.4 2.4 0 0 1 0 4.8H10"/>',
  node:'<circle cx="12" cy="12" r="2.4"/><path d="M12 3.5v4M12 16.5v4M3.5 12h4M16.5 12h4"/>',
  route:'<circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="5.5" r="2.5"/><path d="M8 18.5h9.25a3.25 3.25 0 0 0 0-6.5H6.75a3.25 3.25 0 0 1 0-6.5H16"/>',
  antenna:'<circle cx="12" cy="9" r="1.8"/><path d="M8.2 5.3a5.3 5.3 0 0 0 0 7.4m7.6-7.4a5.3 5.3 0 0 1 0 7.4M5.5 3a8.9 8.9 0 0 0 0 12m13-12a8.9 8.9 0 0 1 0 12M12 11 8.5 21M12 11l3.5 10M10 17.5h4"/>',
  split:'<path d="M12 20v-5a6 6 0 0 0-1.8-4.3L4 4.5m0 5v-5h5M12 15a6 6 0 0 1 1.8-4.3L20 4.5m-5 0h5v5"/>',
  monitor:'<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M6 11h3l2-4 2.5 7 1.5-3h3M12 17v3.5m-4 0h8"/>',
  taxiway:'<circle cx="5.5" cy="17.5" r="2"/><circle cx="18.5" cy="6.5" r="2"/><path d="M7 16 17 8"/>',
  undo:'<path d="m8.5 4.5-5 5 5 5M3.5 9.5h12a5 5 0 0 1 0 10H11"/>',
  redo:'<path d="m15.5 4.5 5 5-5 5m5-5h-12a5 5 0 0 0 0 10H13"/>',
  fit:'<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/><rect x="8.5" y="8.5" width="7" height="7" rx="1"/>',
  locate:'<circle cx="12" cy="12" r="6.4"/><circle cx="12" cy="12" r="2.2"/><path d="M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3"/>',
  trash:'<path d="M5 7h14M10 7V4.5h4V7M7 7l.8 12.5h8.4L17 7M10.3 10.5v5.5M13.7 10.5v5.5"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',
  minus:'<path d="M5 12h14"/>',
  up:'<path d="m6 14.5 6-6 6 6"/>',
  arrow:'<path d="M12 19.5V5"/><path d="m6.5 10.5 5.5-5.5 5.5 5.5"/>',
  down:'<path d="m6 9.5 6 6 6-6"/>',
  help:'<circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.6a2.5 2.5 0 1 1 3.6 2.2c-.8.4-1.2 1-1.2 1.9M12 16.6v.2"/>',
  save:'<path d="M5 4.5h11l3 3v12H5z"/><path d="M8.5 4.5v4.5h6V4.5M8.5 19.5v-6h7v6"/>',
  pause:'<path d="M9 6v12M15 6v12"/>',
  sidebar:'<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M9.5 4.5v15"/>',
  swap:'<path d="M3.5 8h17L16 3.5M20.5 16h-17L8 20.5"/>',
  switch:'<path d="m8.5 9.5 3.5-3.5 3.5 3.5M8.5 14.5l3.5 3.5 3.5-3.5"/>',
  start:'<path d="M8 5.5v13l10.5-6.5z"/>',
  // Panel toggles in the studio frame's bar (shell/scene_panels.js) and the credits line (shell/scene_credits.js).
  info:'<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5M12 7.6v.2"/>',
  download:'<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14"/>',
  list:'<path d="M9 7h11M9 12h11M9 17h11"/><circle cx="4.8" cy="7" r=".9"/><circle cx="4.8" cy="12" r=".9"/><circle cx="4.8" cy="17" r=".9"/>',
  table:'<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 9.5h17M3.5 14.5h17M9.5 9.5v10"/>',
  bolt:'<path d="M13 3 5.5 13.5H12l-1 7.5 7.5-10.5H12z"/>',
  sliders:'<path d="M4 6h6m4 0h6M4 12h2m4 0h10M4 18h10m4 0h2"/><circle cx="12" cy="6" r="2"/><circle cx="8" cy="12" r="2"/><circle cx="16" cy="18" r="2"/>',
  timeline:'<path d="M4 6.5h9M7 12h11M4 17.5h7"/><path d="M3.5 3.5v17"/>',
  gauge:'<path d="M5 18a9 9 0 1 1 14 0H5zM12 7v1M6 12h1m10 0h1M12 14l3.5-5"/>',
  search:'<circle cx="10.8" cy="10.8" r="6.3"/><path d="m15.5 15.5 4.5 4.5"/>',
  orbit:'<ellipse cx="12" cy="12" rx="9" ry="4.2" transform="rotate(-25 12 12)"/><circle cx="12" cy="12" r="2.6"/>',
  // Asked for by the screens' first round of the v3 frame (drone bar, VertiSim 3D, the twins' instruments).
  sound:'<path d="M4.5 9.5h3l4-3.5v12l-4-3.5h-3z"/><path class="sound-waves" d="M15 9.2a4 4 0 0 1 0 5.6M17.6 6.8a7.4 7.4 0 0 1 0 10.4"/>',
  eye:'<path d="M2.8 12s3.4-6 9.2-6 9.2 6 9.2 6-3.4 6-9.2 6-9.2-6-9.2-6z"/><circle cx="12" cy="12" r="2.8"/>',
  image:'<rect x="3.5" y="5" width="17" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m4 17.5 5-4.5 3.5 3 3-2.5 4.5 4"/>',
  building:'<path d="M5 20.5V6.5l7-3v17M12 9.5l7 2.5v8.5M3.5 20.5h17"/><path d="M8 9v.2M8 12.5v.2M8 16v.2M15.5 14.5v.2M15.5 17.5v.2"/>',
  cube:'<path d="M12 3.5 19.5 7.7v8.6L12 20.5l-7.5-4.2V7.7z"/><path d="M4.5 7.7 12 12l7.5-4.3M12 12v8.5"/>',
  back:'<path d="M14.5 5.5 8 12l6.5 6.5"/>',
  forward:'<path d="M9.5 5.5 16 12l-6.5 6.5"/>',
  stop:'<rect x="6.5" y="6.5" width="11" height="11" rx="1.6"/>',
  focus:'<path d="M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9M15 4h3.5A1.5 1.5 0 0 1 20 5.5V9M20 15v3.5a1.5 1.5 0 0 1-1.5 1.5H15M9 20H5.5A1.5 1.5 0 0 1 4 18.5V15"/><circle cx="12" cy="12" r="2.6"/>',
  top_view:'<circle cx="12" cy="12" r="7.5"/><path d="M12 7.5v9M8.5 13l3.5 3.5 3.5-3.5"/>',
  record:'<circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="3"/>',
  to_start:'<path d="M7 6v12"/><path d="M18 6.5 9.8 12l8.2 5.5z"/>',
  expand:'<path d="M14 4.5h5.5V10M19.5 4.5 13 11M10 19.5H4.5V14M4.5 19.5 11 13"/>',
  contract:'<path d="M19.5 10.5H13V4M13 10.5 20 3.5M4.5 13.5H11V20M11 13.5 4 20.5"/>',
  external:'<path d="M14 4.5h5.5V10M19.5 4.5 11 13"/><path d="M17.5 14v4a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 18V8A1.5 1.5 0 0 1 6 6.5h4"/>',
  power:'<path d="M12 4v8"/><path d="M7.6 6.8a7 7 0 1 0 8.8 0"/>',
  rotate_left:'<path d="M4 8.5a8.4 8.4 0 1 1-.3 6M4 4v4.5h4.5"/>',
  rotate_right:'<path d="M20 8.5a8.4 8.4 0 1 0 .3 6M20 4v4.5h-4.5"/>',
  rotor:'<circle cx="12" cy="12" r="2.4"/><path d="M10.5 10c-1-3.5-.5-7.5 2.7-7.5a1.7 1.7 0 0 1 1.6 2.3L13 9.8m1.5 1.9c3.6.9 6.8 3.3 5.2 6.1a1.7 1.7 0 0 1-2.8.2l-3.4-4m-2.6.2c-2.6 2.6-6.3 4.2-7.9 1.4a1.7 1.7 0 0 1 1.2-2.5l5.4-1"/>',
  upload:'<path d="M12 15V4M7.5 8.5 12 4l4.5 4.5M5 19.5h14"/>',
  battery:'<rect x="3.5" y="7.5" width="15" height="9" rx="2"/><path d="M20.5 10.5v3M7.2 10.6v2.8M10.4 10.6v2.8M13.6 10.6v2.8"/>',
  motor:'<rect x="3.5" y="7.5" width="12.5" height="9" rx="1.8"/><path d="M7.7 7.5v9M11.8 7.5v9M16 12h4.5M6 16.5v2.3M13.5 16.5v2.3"/>',
  // 홈 화면에 추가 (shell/home_install.js): a browser's own share and menu controls as it draws them, and the icon set on a home screen.
  share:'<path d="M12 14.5V3.5M8.2 7 12 3.5 15.8 7"/><path d="M8.5 10.5h-2A1.5 1.5 0 0 0 5 12v7a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19v-7a1.5 1.5 0 0 0-1.5-1.5h-2"/>',
  add_home:'<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 8.5v7M8.5 12h7"/>',
  more:'<circle cx="12" cy="5.5" r=".9"/><circle cx="12" cy="12" r=".9"/><circle cx="12" cy="18.5" r=".9"/>',
});
export function iconSvg(name,{size=24,className='adt-icon'}={}){
  const body=PATHS[name]??PATHS.dot;
  return `<svg class="${className}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}
export function iconNode(document,name,options){
  const holder=document.createElement('span');holder.innerHTML=iconSvg(name,options);
  return holder.firstElementChild;
}
// A control's face: the line icon, then its word. Writing the face again keeps the icon (textContent alone
// would wipe it) and does nothing when it has not changed; a document without markup keeps the word.
export function iconLabel(document,node,name,text=''){
  if(!node)return node;
  if(node.getAttribute?.('data-line-icon')===name&&node.textContent===text)return node;
  node.textContent=text;
  const icon=iconNode(document,name,{size:14});
  if(icon&&typeof node.prepend==='function')node.prepend(icon);
  node.setAttribute?.('data-line-icon',name);node.setAttribute?.('data-face',text?'both':'icon');
  return node;
}
export const ICON_NAMES=Object.freeze(Object.keys(PATHS));
