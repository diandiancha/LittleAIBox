export const THEME_PRESETS = Object.freeze(['light', 'dark', 'system']);
export const APP_FONT_IDS = Object.freeze(['system', 'sans', 'serif', 'mono']);
export const DEFAULT_THEME_SETTINGS = Object.freeze({ preset: 'system', font: 'system' });

// 保持现有 theme_settings.font 字段；system 在所有版本中统一按设备字体处理。
export function readFontPreference(settings) {
    if (settings?.font === 'monospace') return 'mono';
    return APP_FONT_IDS.includes(settings?.font) ? settings.font : 'system';
}

export function normalizeThemePreset(preset) {
    return THEME_PRESETS.includes(preset) ? preset : DEFAULT_THEME_SETTINGS.preset;
}

export function readThemeSettings(value) {
    try {
        const settings = typeof value === 'string' ? JSON.parse(value) : value;
        if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return { ...DEFAULT_THEME_SETTINGS };
        return { ...DEFAULT_THEME_SETTINGS, ...settings, preset: normalizeThemePreset(settings.preset),
            font: readFontPreference(settings) };
    } catch (_) {
        return { ...DEFAULT_THEME_SETTINGS };
    }
}
