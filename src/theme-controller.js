import { normalizeThemePreset } from '../shared-runtime/theme-settings.js';

// 偏好与实际颜色分离：系统变化只刷新显示，不触发账户偏好保存。
export function createThemeController({ onChange, nativeTheme = null }) {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    let preset = normalizeThemePreset();
    let nativeDark = null;
    let resolved = null;
    let started = false;
    let nativeRevision = 0;

    function resolveTheme() {
        return preset === 'system'
            ? ((nativeDark ?? media?.matches ?? false) ? 'dark' : 'light')
            : preset;
    }

    function update() {
        const next = resolveTheme();
        if (next === resolved) return;
        resolved = next;
        onChange(next);
    }

    async function refresh() {
        update();
        if (!nativeTheme) return;
        const revision = ++nativeRevision;
        try {
            const result = await nativeTheme.getTheme();
            if (revision !== nativeRevision || typeof result?.dark !== 'boolean') return;
            nativeDark = result.dark;
            update();
        } catch (error) {
            console.warn('System theme refresh failed:', error);
        }
    }

    function start() {
        if (started) return;
        started = true;
        if (media?.addEventListener) media.addEventListener('change', update);
        else media?.addListener?.(update);
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState !== 'hidden') void refresh();
        });
        window.addEventListener('focus', () => { void refresh(); });
        window.addEventListener('pageshow', () => { void refresh(); });
        if (nativeTheme) {
            void nativeTheme.addListener('themeChanged', result => {
                if (typeof result?.dark !== 'boolean') return;
                nativeRevision += 1;
                nativeDark = result.dark;
                update();
            }).catch(error => console.warn('System theme listener failed:', error));
        }
        void refresh();
    }

    return {
        setPreset(value) {
            preset = normalizeThemePreset(value);
            // 原生端记住偏好，下次冷启动的启动画面直接用网页主题配色；失败不影响网页主题。
            nativeTheme?.setLaunchTheme?.({ preset })
                ?.catch?.(error => console.warn('Launch theme sync failed:', error));
            // 调用方同时应用字体；此处返回实际颜色，避免重复刷新预览。
            resolved = resolveTheme();
            start();
            return resolved;
        }
    };
}
