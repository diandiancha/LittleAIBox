const MIN_LOADING_MS = 1500;
// Per-image cap for silent lazy loads after the reveal.
const IMAGE_TIMEOUT_MS = 30000;
// Total budget of the initial load, from opening a file to its reveal. Every
// phase (original fetch and render, extracted text, first-screen images)
// waits only for what is left of it.
export const FILE_VIEWER_LOAD_BUDGET_MS = 10000;
// Initial load: CID images in the first screen, handled behind the loading bar.
const INITIAL_IMAGE_CONCURRENCY = 4;
// The first screen plus this share of a screen counts as the initial view.
const INITIAL_IMAGE_EXTRA_SCREEN = 0.25;
// Used when the container has no height yet.
const INITIAL_IMAGE_FALLBACK_COUNT = 3;

// Lazy load: later images, loaded silently near the viewport.
const LAZY_IMAGE_CONCURRENCY = 2;
const LAZY_IMAGE_ROOT_MARGIN = '1200px 0px';
const CID_IMAGE_RETRY_DELAY_MS = 300;

function createViewerError(code) {
    const error = new Error(code);
    error.code = code;
    return error;
}

function waitFor(promise, signal, { timeoutMs = 0, timeoutCode = 'file_viewer_timeout' } = {}) {
    if (signal.aborted) return Promise.reject(signal.reason);
    return new Promise((resolve, reject) => {
        let timer;
        const cleanup = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', onAbort);
        };
        const onAbort = () => { cleanup(); reject(signal.reason); };
        signal.addEventListener('abort', onAbort, { once: true });
        if (timeoutMs > 0) {
            timer = setTimeout(() => { cleanup(); reject(createViewerError(timeoutCode)); }, timeoutMs);
        }
        Promise.resolve(promise).then(
            value => { cleanup(); resolve(value); },
            error => { cleanup(); reject(error); }
        );
    });
}

function pause(ms, signal, afterPaint = false) {
    return new Promise((resolve, reject) => {
        let frame;
        let timer;
        const cleanup = () => {
            clearTimeout(timer);
            if (frame !== undefined) cancelAnimationFrame(frame);
            signal.removeEventListener('abort', onAbort);
        };
        const finish = () => { cleanup(); resolve(); };
        const onAbort = () => { cleanup(); reject(signal.reason); };
        if (signal.aborted) return onAbort();
        signal.addEventListener('abort', onAbort, { once: true });
        if (afterPaint) {
            // A task after rAF lets the loading UI paint before parsing starts.
            frame = requestAnimationFrame(() => {
                clearTimeout(timer);
                timer = setTimeout(finish, 0);
            });
            timer = setTimeout(finish, 100);
        } else {
            timer = setTimeout(finish, ms);
        }
    });
}

export function createFileViewerLoadingController({
    minimumMs = MIN_LOADING_MS,
    budgetMs = FILE_VIEWER_LOAD_BUDGET_MS
} = {}) {
    let current = null;
    function setLoading(dom, loading) {
        dom.viewer.classList.toggle('is-file-loading', loading);
        dom.content?.setAttribute('aria-busy', String(loading));
        if (dom.content) dom.content.inert = loading;
        dom.loader?.classList.toggle('loading', loading);
        dom.loader?.setAttribute('aria-hidden', String(!loading));
        if (dom.copyButton) dom.copyButton.disabled = loading;
        if (loading && dom.downloadButton) dom.downloadButton.disabled = true;
    }
    function cancel() {
        if (!current) return;
        current.controller.abort();
        setLoading(current.dom, false);
        current = null;
    }
    return {
        cancel,
        get isLoading() { return !!current?.loading; },
        get hasActive() { return !!current; },
        begin(dom) {
            cancel();
            const openedAt = performance.now();
            const state = { dom, controller: new AbortController(), loading: true, startedAt: openedAt };
            current = state;
            const signal = state.controller.signal;
            setLoading(dom, true);
            return {
                signal,
                get active() { return current === state && !signal.aborted; },
                // Milliseconds left of the load budget, keeping `reserveMs` for
                // a later phase. At least 1 so a spent budget still times out.
                remaining(reserveMs = 0) {
                    return Math.max(1, Math.round(openedAt + budgetMs - reserveMs - performance.now()));
                },
                markVisible() { if (current === state) state.startedAt = performance.now(); },
                wait: (promise, options) => waitFor(promise, signal, options),
                afterPaint: () => pause(0, signal, true),
                // The bar covers the initial load only; lazy and retry work after
                // the reveal runs silently.
                async finish() {
                    await pause(Math.max(0, minimumMs - (performance.now() - state.startedAt)), signal);
                    if (current !== state || signal.aborted) return false;
                    state.loading = false;
                    setLoading(dom, false);
                    return true;
                }
            };
        }
    };
}

function waitForImageLoad(img, signal) {
    return new Promise((resolve, reject) => {
        const cleanup = () => {
            img.removeEventListener('load', onLoad);
            img.removeEventListener('error', onError);
            signal.removeEventListener('abort', onAbort);
        };
        const onLoad = () => { cleanup(); resolve(); };
        const onError = () => { cleanup(); reject(new Error('image_load_failed')); };
        const onAbort = () => { cleanup(); reject(signal.reason); };
        if (signal.aborted) return onAbort();
        img.addEventListener('load', onLoad, { once: true });
        img.addEventListener('error', onError, { once: true });
        signal.addEventListener('abort', onAbort, { once: true });
        if (img.complete) img.naturalWidth > 0 ? onLoad() : onError();
    });
}

function markImageFailed(img) {
    img.classList.add('file-viewer-image-failed');
}

// External links, inline data and empty sources never block the document.
function bindPassiveImage(img) {
    img.decoding = 'async';
    if (!img.getAttribute('src')) {
        markImageFailed(img);
        return;
    }
    if (img.complete && img.naturalWidth === 0) {
        markImageFailed(img);
        return;
    }
    img.addEventListener('error', () => markImageFailed(img), { once: true });
    img.addEventListener('load', () => img.classList.remove('file-viewer-image-failed'), { once: true });
}

function applyCidAsset(img, asset) {
    if (asset.width && asset.height) {
        if (Math.max(asset.width, asset.height) > 300) img.classList.add('cid-image-large');
        if (!img.classList.contains('pdf-page-image')) {
            img.width = asset.width;
            img.height = asset.height;
        }
    }
    img.src = asset.url;
    if (img.classList.contains('pdf-page-image')) {
        img.removeAttribute('width');
        img.removeAttribute('height');
        img.style.maxWidth = '';
        img.style.maxHeight = '';
        img.style.height = '';
        img.style.display = '';
        img.style.verticalAlign = '';
    } else {
        img.style.maxWidth = '100%';
        img.style.height = 'auto';
        img.style.verticalAlign = 'middle';
    }
}

async function loadCidImage(img, { signal, resolveCid, timeoutMs }) {
    const controller = new AbortController();
    const imageSignal = controller.signal;
    const onAbort = () => controller.abort(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    let timer;
    try {
        imageSignal.throwIfAborted();
        img.decoding = 'async';
        const asset = await waitFor(resolveCid(img.dataset.cid, imageSignal), imageSignal);
        imageSignal.throwIfAborted();
        if (!asset?.url) throw new Error('image_missing');
        applyCidAsset(img, asset);
        timer = setTimeout(() => controller.abort(new Error('image_load_timeout')), timeoutMs);
        await waitForImageLoad(img, imageSignal);
        img.dataset.cidLoaded = '1';
        img.classList.remove('file-viewer-image-failed');
        return true;
    } catch (error) {
        if (signal.aborted) throw error;
        return false;
    } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        controller.abort();
    }
}

async function loadCidBatch(images, options, concurrency) {
    let next = 0;
    const failures = [];
    await Promise.all(Array.from({ length: Math.min(concurrency, images.length) }, async () => {
        while (next < images.length) {
            options.signal.throwIfAborted();
            const img = images[next++];
            if (!await loadCidImage(img, options)) failures.push(img);
        }
    }));
    return failures;
}

// CID images in the first screen (plus a margin) of the scroll container.
// Measured while the content is laid out but still hidden by the loading state.
function selectInitialImages(images, root) {
    const height = root?.clientHeight || 0;
    if (!height || typeof root.getBoundingClientRect !== 'function') {
        return images.slice(0, INITIAL_IMAGE_FALLBACK_COUNT);
    }
    const top = root.getBoundingClientRect().top;
    const limit = height * (1 + INITIAL_IMAGE_EXTRA_SCREEN);
    return images.filter(img => img.getBoundingClientRect().top - top < limit);
}

// Text fallback CID images, in two phases:
//
// Initial load (behind the loading bar). The first-screen images decide
// whether the document displays properly, so they get two rounds:
//   round 1  loads them all and records the failures;
//   round 2  re-extracts from the original (when the chat still has it),
//            then retries only the failures.
// What still fails is marked in place; it never blocks the document.
// `ready` settles when both rounds are done, or at `deadlineMs` (what is left
// of the load budget), after which unfinished images continue in the background.
//
// Lazy load (silent, after the reveal). Later images load near the viewport,
// with the same two attempts each. Re-extraction runs at most once per open.
//
// Loaded images are never fetched again.
export function hydrateFileViewerImages(container, {
    signal,
    resolveCid,
    recover,
    deadlineMs = FILE_VIEWER_LOAD_BUDGET_MS,
    timeoutMs = IMAGE_TIMEOUT_MS,
    root = container
}) {
    const cidImages = [];
    container.querySelectorAll('img').forEach(img => {
        if (img.dataset.cid) cidImages.push(img);
        else bindPassiveImage(img);
    });
    if (cidImages.length === 0 || signal.aborted) return { ready: Promise.resolve() };

    const options = { signal, resolveCid, timeoutMs };
    let recovery = null;
    const recoverOnce = hashes => {
        if (!recover) return Promise.resolve();
        if (!recovery) {
            recovery = Promise.resolve()
                .then(() => recover(hashes))
                .catch(error => { if (signal.aborted) throw error; });
        }
        return waitFor(recovery, signal);
    };
    const retryOnce = async failures => {
        if (failures.length === 0) return failures;
        await recoverOnce(failures.map(img => img.dataset.cid));
        await pause(CID_IMAGE_RETRY_DELAY_MS, signal);
        return loadCidBatch(failures, options, INITIAL_IMAGE_CONCURRENCY);
    };

    const initialImages = selectInitialImages(cidImages, root);
    const initialSet = new Set(initialImages);
    const lazyImages = cidImages.filter(img => !initialSet.has(img));

    const initial = (async () => {
        const failures = await retryOnce(await loadCidBatch(initialImages, options, INITIAL_IMAGE_CONCURRENCY));
        failures.forEach(markImageFailed);
    })().catch(() => { /* Closing or switching files aborts the initial images. */ });

    let deadlineTimer;
    const ready = Promise.race([
        initial,
        new Promise(resolve => { deadlineTimer = setTimeout(resolve, deadlineMs); })
    ]).finally(() => clearTimeout(deadlineTimer));
    // Lazy loading starts with the reveal so it never competes with the first screen.
    ready.then(() => {
        if (!signal.aborted) startLazyImages(lazyImages, { options, retryOnce, root, signal });
    });
    return { ready };
}

function startLazyImages(images, { options, retryOnce, root, signal }) {
    if (images.length === 0) return;
    const queue = [];
    let active = 0;
    const pump = () => {
        while (!signal.aborted && active < LAZY_IMAGE_CONCURRENCY && queue.length > 0) {
            const img = queue.shift();
            if (!img.isConnected) continue;
            active += 1;
            loadCidImage(img, options)
                .then(async loaded => {
                    if (loaded) return;
                    const failures = await retryOnce([img]);
                    failures.forEach(markImageFailed);
                })
                .catch(() => { /* Closing or switching files aborts pending images. */ })
                .finally(() => {
                    active -= 1;
                    pump();
                });
        }
    };
    const enqueue = img => {
        queue.push(img);
        pump();
    };
    if (typeof IntersectionObserver !== 'function') {
        images.forEach(enqueue);
        return;
    }
    const observer = new IntersectionObserver(entries => {
        entries.forEach(entry => {
            if (!entry.isIntersecting) return;
            observer.unobserve(entry.target);
            enqueue(entry.target);
        });
    }, { root: root || null, rootMargin: LAZY_IMAGE_ROOT_MARGIN });
    images.forEach(img => observer.observe(img));
    signal.addEventListener('abort', () => {
        observer.disconnect();
        queue.length = 0;
    }, { once: true });
}

export async function waitForFileViewerImage(img, signal, timeoutMs = IMAGE_TIMEOUT_MS) {
    const controller = new AbortController();
    const onAbort = () => controller.abort(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    const timer = setTimeout(() => controller.abort(new Error('image_load_timeout')), timeoutMs);
    try {
        await waitForImageLoad(img, controller.signal);
    } catch (error) {
        if (signal.aborted) throw error;
        throw createViewerError('file_viewer_images_unavailable');
    } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
    }
}
