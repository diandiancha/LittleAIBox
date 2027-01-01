(function () {
    var fontOnly = document.currentScript?.hasAttribute('data-font-only');

    function resolveTheme(preset) {
        if (preset === 'light' || preset === 'dark') return preset;
        try {
            return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
        } catch (_) {
            return 'light';
        }
    }

    function setHighlightTheme(preset) {
        var normalizedPreset = preset === 'dark' ? 'dark' : 'light';
        var href = normalizedPreset === 'dark' ? '/libs/github-dark.min.css' : '/libs/github.min.css';
        window.__PREFERRED_HLJS_THEME__ = href;

        var existingLink = document.getElementById('hljs-theme');
        if (existingLink) {
            if (existingLink.getAttribute('href') !== href) {
                existingLink.setAttribute('href', href);
            }
            return;
        }

        var link = document.createElement('link');
        link.id = 'hljs-theme';
        link.rel = 'stylesheet';
        link.href = href;
        document.head.appendChild(link);
    }

    try {
        var preset = 'system';
        var font = 'system';

        // 与主程序按会话选择同一份偏好，在首屏绘制前恢复主题和字体。
        var hasSession = !!localStorage.getItem('sessionId');
        var settingsRaw = localStorage.getItem(hasSession ? 'userThemeSettings' : 'guestThemeSettings');
        if (settingsRaw) {
            try {
                var settings = JSON.parse(settingsRaw);
                if (settings && typeof settings === 'object') {
                    preset = settings.preset || preset;
                    if (typeof settings.font === 'string') {
                        font = settings.font === 'monospace' ? 'mono' : settings.font;
                    }
                }
            } catch (_) { }
        } else if (hasSession) {
            var userPreset = localStorage.getItem('userThemePreset');
            if (userPreset) {
                preset = userPreset;
            }
        }

        document.documentElement.setAttribute('data-app-font', ['system', 'sans', 'serif', 'mono'].includes(font) ? font : 'system');
        if (fontOnly) return;

        preset = preset === 'light' || preset === 'dark' ? preset : 'system';
        document.documentElement.setAttribute('data-theme-preset', preset);
        preset = resolveTheme(preset);
        document.documentElement.setAttribute('data-theme', preset);
        setHighlightTheme(preset);

        var style = document.createElement('style');
        style.id = 'pre-theme-style';
        var bg = preset === 'dark' ? '#1e1e1e' : '#ffffff';
        var colorScheme = preset === 'dark' ? 'dark' : 'light';
        style.textContent = 'html,body{background-color:' + bg + ';}';
        document.head.appendChild(style);
        try {
            document.documentElement.style.setProperty('color-scheme', colorScheme);
        } catch (_) { }
    } catch (e) {
        document.documentElement.setAttribute('data-app-font', 'system');
        if (fontOnly) return;

        var fallbackTheme = resolveTheme('system');
        document.documentElement.setAttribute('data-theme-preset', 'system');
        document.documentElement.setAttribute('data-theme', fallbackTheme);
        try {
            setHighlightTheme(fallbackTheme);
        } catch (_) { }
        try {
            var fallbackStyle = document.createElement('style');
            fallbackStyle.id = 'pre-theme-style';
            fallbackStyle.textContent = 'html,body{background-color:' + (fallbackTheme === 'dark' ? '#1e1e1e' : '#ffffff') + ';}';
            document.head.appendChild(fallbackStyle);
            document.documentElement.style.setProperty('color-scheme', fallbackTheme);
        } catch (_) { }
    }
})();
