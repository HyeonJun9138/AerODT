// 설정, one window for every page. tab: 'screen' | 'graphics' | 'sound' | 'control' | 'about'.
import {openViewSettings} from '../view_settings_window.js';
export const openSettings = (tab = 'screen') => openViewSettings(tab);
