import './original-preview.css';
import scrollbarStyles from '../styles/scrollbars.css?inline';

const ORIGINAL_FORMATS = new Set(['pdf', 'docx', 'xlsx', 'xls', 'csv', 'pptx']);
// Embedded assets decorate the original; past this the preview is revealed
// with whatever has loaded instead of waiting on (or failing for) one asset.
// The caller can pass a shorter limit (what is left of its load budget).
const ORIGINAL_ASSETS_TIMEOUT_MS = 10000;
// App scrollbar tokens copied into the frame, which cannot see the app's CSS.
const FRAME_THEME_VARIABLES = [
    '--app-scrollbar-size',
    '--app-scrollbar-radius',
    '--app-scrollbar-border',
    '--app-scrollbar-thumb',
    '--app-scrollbar-thumb-hover',
    '--app-scrollbar-track'
];

export function supportsOriginalPreview(filename) {
    return ORIGINAL_FORMATS.has(String(filename || '').split('.').pop().toLowerCase());
}

function currentTheme() {
    return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

function applyFrameTheme(doc) {
    const root = doc?.documentElement;
    if (!root) return;
    root.dataset.theme = currentTheme();
    const styles = getComputedStyle(document.documentElement);
    for (const name of FRAME_THEME_VARIABLES) {
        const value = styles.getPropertyValue(name).trim();
        if (value) root.style.setProperty(name, value);
        else root.style.removeProperty(name);
    }
}

// Office styles and embedded markup live in a separate document. The frame
// cannot execute document scripts, open popups, submit forms or fetch websites.
export async function renderOriginalPreview({ blob, filename, container, signal, loadScript, assetsTimeoutMs }) {
    signal.throwIfAborted();
    const frame = document.createElement('iframe');
    frame.className = 'file-viewer-original-frame';
    frame.title = filename;
    frame.setAttribute('sandbox', 'allow-same-origin');
    // Pages stay white like paper; only the desk behind them follows the app theme.
    // Document markup keeps the browser default box model: docx-preview and
    // pptx-preview size padded text boxes and table cells as content-box, and a
    // global border-box narrows them, so text wraps early and overlaps.
    // Text autosizing is off for the same reason: mobile browsers would enlarge
    // text inside fixed-size slide and page boxes.
    // Scrollbars use the app's custom style on the desk's right edge with a
    // pointer, and are hidden on touch devices like the rest of the viewer.
    const theme = currentTheme();
    frame.srcdoc = `<!doctype html><html data-theme="${theme}"><head><meta charset="utf-8">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; font-src data: blob:; style-src 'unsafe-inline'; script-src 'none'; form-action 'none'; base-uri 'none'">
        <style>
        html{-webkit-text-size-adjust:100%;text-size-adjust:100%}
        html,body{margin:0;min-height:100%;background:#e8eaed;color:#202124;font-family:Arial,'Microsoft YaHei','PingFang SC','Hiragino Sans GB','Noto Sans CJK SC','Source Han Sans SC',sans-serif}
        #pages,.page-slot{box-sizing:border-box}
        #pages{padding:24px 16px 40px}.page-slot{margin:0 auto 20px;position:relative}
        .paper{background:white;box-shadow:0 1px 2px rgba(60,64,67,.18),0 2px 8px rgba(60,64,67,.12);transform-origin:top left}
        .pdf-page{display:block;width:100%;height:auto}.page-number{text-align:center;color:#73777e;font:12px Arial;padding:8px}
        img{max-width:none}a{color:inherit}button{font:inherit;cursor:pointer}
        .pdf-page-failed,.pptx-slide-failed{outline:1px dashed #c5c8cc;outline-offset:-16px}
        html[data-theme=dark],html[data-theme=dark] body{background:#202124}html[data-theme=dark] .page-number{color:#9aa0a6}
        @media(max-width:600px){#pages{padding:12px 8px 24px}.page-slot{margin-bottom:12px}}
        html[data-theme=dark] .paper{box-shadow:0 1px 3px rgba(0,0,0,.5),0 4px 12px rgba(0,0,0,.35)}
        ${scrollbarStyles}
        @media(hover:none),(pointer:coarse){
            *{scrollbar-width:none}
            ::-webkit-scrollbar{display:none;width:0;height:0}
        }
        </style></head><body><main id="pages"></main></body></html>`;
    container.classList.add('has-original-preview');
    const disposers = [];
    const dispose = () => {
        disposers.splice(0).forEach(cleanup => { try { cleanup(); } catch (_) { } });
        frame.remove();
    };
    signal.addEventListener('abort', dispose, { once: true });
    try {
        await new Promise((resolve, reject) => {
            const onAbort = () => reject(signal.reason);
            signal.addEventListener('abort', onAbort, { once: true });
            frame.onload = () => { signal.removeEventListener('abort', onAbort); resolve(); };
            container.append(frame);
        });
        signal.throwIfAborted();
        const doc = frame.contentDocument;
        applyFrameTheme(doc);
        const pages = doc.getElementById('pages');
        doc.addEventListener('click', event => {
            const anchor = event.target.closest('a');
            if (anchor && !anchor.getAttribute('href')?.startsWith('#')) event.preventDefault();
        });
        // Renderers that keep working after the first reveal (lazy PDF pages)
        // re-check what is in view whenever the pages are refitted.
        const layoutListeners = [];
        const context = {
            blob, doc, pages, signal, loadScript,
            onDispose: cleanup => signal.aborted ? cleanup() : disposers.push(cleanup),
            onLayout: listener => layoutListeners.push(listener)
        };
        const extension = filename.split('.').pop().toLowerCase();
        let result = '';
        if (extension === 'pdf') {
            const { renderPdfPages } = await import('./pdf-preview.js');
            result = await renderPdfPages(context);
        } else if (extension === 'docx' || extension === 'pptx') {
            const { renderOfficePages } = await import('./office-preview.js');
            result = await renderOfficePages({ ...context, extension });
        } else {
            const { renderWorkbook } = await import('./spreadsheet-preview.js');
            result = await renderWorkbook({ ...context, extension });
        }
        // A renderer returns its text, or { text } where text may still be a
        // promise while later pages are extracted in the background.
        const text = typeof result === 'string' ? result : (result?.text ?? '');
        signal.throwIfAborted();
        // Read the caller's limit only now: rendering has used part of its budget.
        const callerLimit = typeof assetsTimeoutMs === 'function' ? assetsTimeoutMs() : assetsTimeoutMs;
        await waitForOriginalAssets(doc, pages, signal,
            Math.min(ORIGINAL_ASSETS_TIMEOUT_MS, Number(callerLimit) > 0 ? Number(callerLimit) : ORIGINAL_ASSETS_TIMEOUT_MS));
        signal.throwIfAborted();
        const fitPages = () => {
            for (const slot of pages.querySelectorAll('.page-slot[data-width]')) {
                const paper = slot.querySelector('.paper');
                const width = Number(slot.dataset.width);
                const scale = Math.min(1, (pages.clientWidth - (frame.clientWidth <= 600 ? 16 : 32)) / width);
                // Fixed PDF/slide pages must not grow to include clipped or
                // off-slide content. Word pages can still size to their flow.
                const height = Number(slot.dataset.height) || Math.max(paper.offsetHeight, paper.scrollHeight);
                paper.style.transform = `scale(${Math.max(0.05, scale)})`;
                slot.style.width = `${width * scale}px`;
                slot.style.height = `${height * scale}px`;
            }
            layoutListeners.forEach(listener => listener());
        };
        fitPages();
        const observer = new ResizeObserver(fitPages);
        observer.observe(container);
        disposers.push(() => observer.disconnect());
        return { text };
    } catch (error) {
        dispose();
        signal.removeEventListener('abort', dispose);
        throw error;
    }
}

// Waits so the first paint is laid out with its images and fonts. Every wait
// settles: a broken, external (blocked by the frame CSP) or undecodable image
// stays broken in place, and the whole wait is capped. Only cancellation throws.
async function waitForOriginalAssets(doc, pages, signal, timeoutMs) {
    const images = [...pages.querySelectorAll('img')];
    const extraUrls = new Set();
    for (const element of pages.querySelectorAll('[style], image')) {
        const style = doc.defaultView.getComputedStyle(element).backgroundImage;
        for (const match of style.matchAll(/url\(["']?(.*?)["']?\)/g)) extraUrls.add(match[1]);
        if (element.localName === 'image') extraUrls.add(element.getAttribute('href') || element.getAttribute('xlink:href'));
    }
    for (const url of extraUrls) {
        if (!url || !/^(blob:|data:image\/)/i.test(url)) continue;
        const image = doc.createElement('img'); image.src = url; images.push(image);
    }
    const waits = images.map(img => new Promise(resolve => {
        const cleanup = () => {
            img.removeEventListener('load', loaded);
            img.removeEventListener('error', settle);
        };
        const settle = () => { cleanup(); resolve(); };
        const loaded = () => {
            cleanup();
            Promise.resolve(img.decode?.()).catch(() => { }).then(resolve);
        };
        img.addEventListener('load', loaded, { once: true });
        img.addEventListener('error', settle, { once: true });
        img.loading = 'eager';
        if (img.complete) img.naturalWidth ? loaded() : settle();
    }));
    let timer;
    let onAbort;
    try {
        await Promise.race([
            Promise.all([...waits, doc.fonts.ready.catch(() => { })]),
            new Promise(resolve => { timer = setTimeout(resolve, timeoutMs); }),
            new Promise((_, reject) => {
                onAbort = () => reject(signal.reason);
                if (signal.aborted) onAbort();
                else signal.addEventListener('abort', onAbort, { once: true });
            })
        ]);
    } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
    }
}

export function addPaper(doc, pages, paper, width, height) {
    const slot = doc.createElement('section');
    slot.className = 'page-slot';
    slot.dataset.width = String(width);
    if (Number.isFinite(height) && height > 0) slot.dataset.height = String(height);
    paper.classList.add('paper');
    paper.style.width = `${width}px`;
    paper.style.margin = '0';
    paper.parentNode?.insertBefore(slot, paper);
    slot.append(paper);
    if (!slot.isConnected) pages.append(slot);
    return slot;
}
