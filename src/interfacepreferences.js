import { setFontScale } from './font.js';

export const PANEL_DIVIDER_WIDTH_ID = 'interface.controllerPanelDividerWidth';
export const GLOBAL_FONT_SCALING_ID = 'interface.globalFontScaling';
export const LAUNCH_FULLSCREEN_ID = 'interface.launchFullscreen';
export const DEFAULT_LAUNCH_FULLSCREEN = true;

export function registerInterfacePreferences(preferencesManager, redraw = () => {}) {
  preferencesManager.register({
    id: LAUNCH_FULLSCREEN_ID,
    category: 'Interface',
    label: 'Launch in full screen',
    type: 'boolean',
    defaultValue: DEFAULT_LAUNCH_FULLSCREEN,
    description: 'Applies on the next Electron app launch. When unchecked, the app starts as a maximized window. F11 still toggles full screen.',
  });
  preferencesManager.register({
    id: GLOBAL_FONT_SCALING_ID,
    category: 'Interface',
    label: 'Global Font Scaling',
    type: 'number',
    defaultValue: 1.25,
    min: 0.25,
    max: 4,
    step: 0.01,
    description: 'Scale all text independently of Electron zoom (0.25-4). 1.25 is default; higher values enlarge text and lower values shrink it.',
    apply: (scale) => { setFontScale(scale); redraw(); },
  });
  preferencesManager.register({
    id: PANEL_DIVIDER_WIDTH_ID,
    category: 'Interface',
    label: 'Controller Panel Divider Width',
    type: 'number',
    defaultValue: 48,
    min: 10,
    max: 128,
    step: 1,
    validate: Number.isInteger,
    description: 'Width in px (10-128). The minimum fits the grip with padding. App scaling still applies; other dividers are unchanged.',
    apply: (width) => document.documentElement.style.setProperty('--panel-divider-width', `${width}px`),
  });
}
