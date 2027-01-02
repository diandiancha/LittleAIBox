const translations = {};
const translationsLoaded = {};
let __runtimeLanguage = null;
let languageApplyRevision = 0;
const SUPPORTED_LANGUAGES = ['en', 'zh-CN', 'zh-TW', 'es', 'ja', 'ko', 'fr'];
const TRANSLATION_CACHE_PREFIX = 'translations_';

function normalizeLanguageCode(language) {
    const value = String(language || '').trim().replaceAll('_', '-');
    if (!value) return null;
    if (SUPPORTED_LANGUAGES.includes(value)) return value;
    const lower = value.toLowerCase();
    if (/^zh(?:-|$)/.test(lower)) return /(?:hant|tw|hk|mo)/.test(lower) ? 'zh-TW' : 'zh-CN';
    const base = lower.split('-')[0];
    return SUPPORTED_LANGUAGES.includes(base) ? base : 'en';
}

function getBrowserLanguage() {
    return normalizeLanguageCode(globalThis.navigator?.language || globalThis.navigator?.languages?.[0]) || 'en';
}

const PUBLIC_BASE_URL = (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.BASE_URL)
    ? import.meta.env.BASE_URL
    : '/';

const normalizeBaseUrl = (base) => (base.endsWith('/') ? base : `${base}/`);
const toPublicUrl = (path) => `${normalizeBaseUrl(PUBLIC_BASE_URL)}${String(path || '').replace(/^\/+/, '')}`;

function getTranslationCacheKey(lang) {
    return `${TRANSLATION_CACHE_PREFIX}${lang}`;
}

function hasRequiredTranslationKeys(data, requiredKeys) {
    return requiredKeys.every(key => {
        const value = key.split('.').reduce((current, part) => (
            current && typeof current === 'object' ? current[part] : undefined
        ), data);
        return typeof value === 'string';
    });
}


/**
 * 尝试从网络或 SW 缓存中获取指定语言的 JSON。
 */
async function fetchLocale(lang, cache = 'default') {
    const url = toPublicUrl(`locales/${lang}.json`);
    const resp = await fetch(url, { cache });
    if (resp.ok) {
        return resp.json();
    }
    return null;
}

async function fetchAndStoreLocale(lang, requiredKeys = []) {
    const data = await fetchLocale(lang);
    if (data && hasRequiredTranslationKeys(data, requiredKeys)) {
        translations[lang] = data;
        translationsLoaded[lang] = true;
        await cacheTranslations(lang, data);
    }
}

/**
 * Loads the translation file for the given language.
 * - preferCacheFirst: 先从 localStorage 使用缓存数据，立即生效
 * - revalidateInBackground: 使用缓存后，后台静默更新到最新
 * - requiredKeys: 页面迁移所需的新键，旧缓存缺少时先同步刷新
 */
async function loadTranslations(lang, { preferCacheFirst = true, revalidateInBackground = true, requiredKeys = [] } = {}) {
    try {
        // 内存已有时，直接返回
        if (translationsLoaded[lang] && translations[lang] && hasRequiredTranslationKeys(translations[lang], requiredKeys)) {
            return true;
        }

        // 优先使用本地缓存，避免网络请求
        if (preferCacheFirst) {
            const cachedData = await getCachedTranslations(lang);
            if (cachedData) {
                translations[lang] = cachedData;
                translationsLoaded[lang] = true;
                if (hasRequiredTranslationKeys(cachedData, requiredKeys)) {
                    if (revalidateInBackground) {
                        void fetchAndStoreLocale(lang, requiredKeys).catch(() => { });
                    }
                    return true;
                }
            }
        }

        // 迁移页面缺少新键时，reload 走 SW 已有的 NetworkFirst 分支。
        const data = await fetchLocale(lang, requiredKeys.length ? 'reload' : 'default');
        if (data) {
            translations[lang] = data;
            translationsLoaded[lang] = true;
            await cacheTranslations(lang, data);
            return true;
        }

        throw new Error(`Failed to load translation file for ${lang}`);
    } catch (error) {
        if (!translations[lang]) {
            translationsLoaded[lang] = false;
        }
        console.warn(`Failed to load translations for ${lang}:`, error);
        // 离线迁移仍显示旧缓存中可用的翻译，新键保留页面默认文本。
        return requiredKeys.length > 0 && !!(translationsLoaded[lang] && translations[lang]);
    }
}

/**
 * 从 localStorage 读取缓存翻译
 */
async function getCachedTranslations(lang) {
    try {
        const cached = localStorage.getItem(getTranslationCacheKey(lang));
        if (cached) {
            return JSON.parse(cached);
        }
    } catch (error) {
        console.warn(`Failed to load cached translations for ${lang}:`, error);
    }
    return null;
}

/**
 * 将翻译数据写入 localStorage
 */
async function cacheTranslations(lang, data) {
    try {
        localStorage.setItem(getTranslationCacheKey(lang), JSON.stringify(data));
    } catch (error) {
        console.warn(`Failed to cache translations for ${lang}:`, error);
    }
}

/**
 * 清理所有语言缓存，强制重新加载翻译文件
 */
async function clearTranslationCache() {
    try {
        // 清除 localStorage 中的翻译缓存
        for (const lang of SUPPORTED_LANGUAGES) {
            localStorage.removeItem(getTranslationCacheKey(lang));
            delete translations[lang];
            translationsLoaded[lang] = false;
        }

        // 清除 CacheStorage 中的语言文件缓存
        if ('caches' in window) {
            try {
                await caches.delete('locales-cache');
            } catch (error) {
                // 如果缓存不存在，忽略错误
            }
        }
    } catch (error) {
        console.warn('Failed to clear translation cache:', error);
    }
}

/**
 * 后台预加载所有语言文件：
 * - 预热 CacheStorage（命中 SW 的 CacheFirst）
 * - 写入 localStorage，确保切换语言无需再请求网络
 */
async function preloadAllTranslations() {
    try {
        await Promise.allSettled(
            SUPPORTED_LANGUAGES.map(async (l) => {
                if (translationsLoaded[l] && translations[l]) return;
                let data = await getCachedTranslations(l);
                if (!data) data = await fetchLocale(l);
                if (data) {
                    translations[l] = data;
                    translationsLoaded[l] = true;
                    await cacheTranslations(l, data);
                }
            })
        );
    } catch (error) {
        console.warn('Failed to preload translations:', error);
    }
}

/**
 * Gets a translation value by key path (supports nested keys like 'common.cancel')
 */
function t(lang, keyPath, params = {}) {
    if (!translationsLoaded[lang] || !translations[lang]) {
        return keyPath;
    }

    const keys = keyPath.split('.');
    let value = translations[lang];

    for (const key of keys) {
        if (value && typeof value === 'object' && key in value) {
            value = value[key];
        } else {
            return keyPath;
        }
    }

    if (typeof value !== 'string') {
        return keyPath;
    }

    return value.replace(/\{(\w+)\}/g, (match, paramKey) => {
        return params[paramKey] !== undefined ? params[paramKey] : match;
    });
}

/**
 * Translates the page content based on the loaded translations.
 */
function translatePage(lang) {
    if (!translations[lang]) {
        return;
    }

    document.querySelectorAll('[data-i18n-key]').forEach(element => {
        const key = element.getAttribute('data-i18n-key');
        const translatedText = t(lang, key);
        if (translatedText !== key) {
            element.innerText = translatedText;
        }
    });

    // Support for HTML content translation (use with caution - only for trusted content)
    document.querySelectorAll('[data-i18n-html]').forEach(element => {
        const key = element.getAttribute('data-i18n-html');
        const translatedText = t(lang, key);
        if (translatedText !== key) {
            element.innerHTML = translatedText;
        }
    });

    document.querySelectorAll('[data-i18n-placeholder-key]').forEach(element => {
        const key = element.getAttribute('data-i18n-placeholder-key');
        const translatedText = t(lang, key);
        if (translatedText !== key) {
            element.placeholder = translatedText;
        }
    });

    document.querySelectorAll('[data-i18n-title]').forEach(element => {
        const key = element.getAttribute('data-i18n-title');
        const translatedText = t(lang, key);
        if (translatedText !== key) {
            element.title = translatedText;
        }
    });

    document.querySelectorAll('[data-i18n-tooltip]').forEach(element => {
        const key = element.getAttribute('data-i18n-tooltip');
        const translatedText = t(lang, key);
        if (translatedText !== key) {
            element.setAttribute('data-tooltip', translatedText);
        }
    });

    document.querySelectorAll('[data-placeholder-key]').forEach(element => {
        const key = element.getAttribute('data-placeholder-key');
        const translatedText = t(lang, key);
        if (translatedText !== key) {
            element.setAttribute('data-placeholder', translatedText);
        }
    });

    document.querySelectorAll('[data-i18n-aria-label]').forEach(element => {
        const key = element.getAttribute('data-i18n-aria-label');
        const translatedText = t(lang, key);
        if (translatedText !== key) {
            element.setAttribute('aria-label', translatedText);
        }
    });

    // Alt attribute translation support
    document.querySelectorAll('[data-i18n-alt]').forEach(element => {
        const key = element.getAttribute('data-i18n-alt');
        const translatedText = t(lang, key);
        if (translatedText !== key) {
            element.setAttribute('alt', translatedText);
        }
    });
}

/**
 * Prefer the language already applied to the page, then saved preferences and browser language.
 * Server preferences take effect through applyLanguage, not by writing the cache alone.
 */
function getCurrentLanguage() {
    if (__runtimeLanguage) {
        return __runtimeLanguage;
    }
    try {
        const guestLang = sessionStorage.getItem('guest_selectedLanguage');
        if (guestLang) {
            return guestLang;
        }
    } catch (_) { }
    const storedLang = localStorage.getItem('selectedLanguage');
    if (storedLang) {
        return storedLang;
    }

    return getBrowserLanguage();
}

const __afterApplyCallbacks = new Set();
function onAfterLanguageApplied(cb) {
    if (typeof cb === 'function') {
        __afterApplyCallbacks.add(cb);
    }
    return () => __afterApplyCallbacks.delete(cb);
}


async function applyLanguage(lang, { requiredKeys = [], prepareCommit, canApply = () => true } = {}) {
    const revision = ++languageApplyRevision;
    const isCurrent = () => revision === languageApplyRevision && canApply();
    try {
        if (document.getElementById('message-input')) {
            requiredKeys = [...new Set([...requiredKeys, 'composer.title', 'composer.expand'])];
        }
        if (document.getElementById('theme-settings-page')) {
            requiredKeys = [...new Set([...requiredKeys, 'ui.themeAppearanceHint', 'ui.fontResources.styles.system'])];
        }
        if (document.getElementById('language-settings-page')) {
            requiredKeys = [...new Set([...requiredKeys, 'ui.languageHeading', 'ui.currentLanguage'])];
        }
        const loadSuccess = await loadTranslations(lang, { preferCacheFirst: true, revalidateInBackground: true, requiredKeys });

        if (!loadSuccess || !translations[lang] || !translationsLoaded[lang]) {
            console.warn(`Failed to load translations for ${lang}`);
            return false;
        }

        await new Promise(resolve => setTimeout(resolve, 10));
        if (!isCurrent()) return false;
        const commit = prepareCommit ? await prepareCommit(isCurrent) : null;
        if (!isCurrent() || commit === false) return false;
        __runtimeLanguage = lang;
        document.documentElement.lang = lang;
        translatePage(lang);
        commit?.();

        try {
            __afterApplyCallbacks.forEach(cb => {
                try { cb(); } catch (_) { }
            });
        } catch (_) { }

        await new Promise(resolve => setTimeout(resolve, 50));

        return true;
    } catch (error) {
        console.error('Error applying language:', error);
        return false;
    }
}

// Export the functions for use in other modules
export { applyLanguage, clearTranslationCache, getBrowserLanguage, getCurrentLanguage, normalizeLanguageCode, onAfterLanguageApplied, preloadAllTranslations, t, translatePage };

