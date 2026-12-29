import { addPaper } from './original-preview.js';

const PDF_MAX_PAGES = 200;
// Pages rendered before the first reveal; later pages render near the view.
const PDF_INITIAL_PAGES = 2;
// Render pages within this many frame heights above and below the view.
const PDF_RENDER_AHEAD_SCREENS = 1.5;
// Rendered pages farther than this from the view release their bitmap.
const PDF_KEEP_RENDERED_PAGES = 12;
const PDF_SIZE_BATCH = 20;

const nextTask = () => new Promise(resolve => setTimeout(resolve, 0));

export async function renderPdfPages({ blob, doc, pages, signal, loadScript, onDispose, onLayout }) {
    await loadScript('/libs/pdf.min.js', 'pdfjsLib');
    signal.throwIfAborted();
    const pdfjs = window.pdfjsLib;
    pdfjs.GlobalWorkerOptions.workerSrc = '/libs/pdf.worker.min.js';
    const task = pdfjs.getDocument({
        data: await blob.arrayBuffer(), cMapUrl: '/libs/cmaps/', cMapPacked: true,
        useWorkerFetch: true, isEvalSupported: false,
        // Embedded fonts must be registered in the document owning the canvas.
        ownerDocument: doc
    });
    const entries = [];
    let rendering = null;
    let destroyed = false;
    let scheduleTimer = null;
    const view = doc.defaultView;
    const destroy = () => {
        if (destroyed) return;
        destroyed = true;
        clearTimeout(scheduleTimer);
        doc.removeEventListener('scroll', schedule);
        rendering?.cancel();
        entries.forEach(releasePage);
        task.destroy().catch(() => { });
    };
    onDispose(destroy);
    signal.addEventListener('abort', destroy, { once: true });

    function releasePage(entry) {
        if (!entry.url) return;
        entry.paper.querySelector('img.pdf-page')?.remove();
        URL.revokeObjectURL(entry.url);
        entry.url = '';
    }

    async function renderPage(pdf, entry) {
        const page = await pdf.getPage(entry.index);
        const base = page.getViewport({ scale: 1 });
        const scale = Math.min(2, window.devicePixelRatio || 1) * entry.width / base.width;
        const viewport = page.getViewport({ scale: Math.min(scale, 2400 / Math.max(base.width, base.height)) });
        const canvas = doc.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        try {
            rendering = page.render({ canvasContext: canvas.getContext('2d'), viewport, background: 'white' });
            await rendering.promise;
            rendering = null;
            if (destroyed) return;
            const imageBlob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
            if (!imageBlob) throw new Error('pdf_preview_render_failed');
            if (destroyed) return;
            const img = doc.createElement('img');
            img.className = 'pdf-page';
            img.alt = `${entry.index} / ${entries.length}`;
            entry.url = URL.createObjectURL(imageBlob);
            img.src = entry.url;
            entry.paper.append(img);
        } finally {
            rendering = null;
            canvas.width = canvas.height = 0;
            page.cleanup();
        }
    }

    // Visible pages first, then the nearest pages below and above the view.
    function pickNextPage() {
        const height = view.innerHeight || pages.clientHeight || 800;
        const ahead = height * PDF_RENDER_AHEAD_SCREENS;
        let best = null;
        let bestDistance = Infinity;
        for (const entry of entries) {
            if (entry.url || entry.failed) continue;
            const rect = entry.slot.getBoundingClientRect();
            if (rect.bottom < -ahead || rect.top > height + ahead) continue;
            const distance = rect.bottom < 0 ? -rect.bottom + height : Math.max(0, rect.top);
            if (distance < bestDistance) {
                best = entry;
                bestDistance = distance;
            }
        }
        return best;
    }

    function releaseDistantPages() {
        const height = view.innerHeight || 800;
        const anchor = entries.find(entry => entry.slot.getBoundingClientRect().bottom > 0) || entries[0];
        for (const entry of entries) {
            if (entry.url && Math.abs(entry.index - anchor.index) > PDF_KEEP_RENDERED_PAGES) {
                const rect = entry.slot.getBoundingClientRect();
                if (rect.bottom < -height || rect.top > height * 2) releasePage(entry);
            }
        }
    }

    // One unrenderable page stays an empty sheet; the rest still render.
    async function renderPageOrMark(pdf, entry) {
        try {
            await renderPage(pdf, entry);
        } catch (error) {
            if (destroyed) throw error;
            entry.failed = true;
            entry.paper.classList.add('pdf-page-failed');
            console.warn('PDF preview page failed:', entry.index, error?.message || error);
        }
    }

    let pumping = false;
    async function pump(pdf) {
        if (pumping) return;
        pumping = true;
        try {
            while (!destroyed) {
                const entry = pickNextPage();
                if (!entry) break;
                await renderPageOrMark(pdf, entry);
                releaseDistantPages();
                await nextTask();
            }
        } finally {
            pumping = false;
        }
    }

    function schedule() {
        if (destroyed) return;
        clearTimeout(scheduleTimer);
        scheduleTimer = setTimeout(() => {
            scheduleTimer = null;
            pump(pdfDocument).catch(() => { });
        }, 60);
    }

    let pdfDocument = null;
    try {
        const pdf = await task.promise;
        pdfDocument = pdf;
        signal.throwIfAborted();
        if (pdf.numPages > PDF_MAX_PAGES) throw new Error('pdf_preview_page_limit');
        // Lay out every page at its real size first, so scrolling and lazy
        // rendering never shift the document.
        for (let start = 1; start <= pdf.numPages; start += PDF_SIZE_BATCH) {
            const batch = [];
            for (let index = start; index < Math.min(start + PDF_SIZE_BATCH, pdf.numPages + 1); index++) {
                batch.push(pdf.getPage(index).then(page => ({ index, base: page.getViewport({ scale: 1 }) })));
            }
            for (const { index, base } of await Promise.all(batch)) {
                const width = Math.min(960, base.width * 96 / 72);
                const height = width * base.height / base.width;
                const paper = doc.createElement('div');
                paper.style.height = `${height}px`;
                const slot = addPaper(doc, pages, paper, width, height);
                entries.push({ index, width, height, paper, slot, url: '', failed: false });
            }
            signal.throwIfAborted();
        }
        for (const entry of entries.slice(0, PDF_INITIAL_PAGES)) {
            await renderPageOrMark(pdf, entry);
            signal.throwIfAborted();
        }
        // If none of the opening pages renders, the extracted text is more useful.
        if (entries.slice(0, PDF_INITIAL_PAGES).every(entry => entry.failed)) {
            throw new Error('pdf_preview_render_failed');
        }
        onLayout?.(schedule);
        doc.addEventListener('scroll', schedule, { passive: true });

        // Copy needs every page; extract it in the background after the reveal.
        const text = (async () => {
            const parts = [];
            for (let index = 1; index <= pdf.numPages && !destroyed; index++) {
                const page = await pdf.getPage(index);
                const content = await page.getTextContent();
                parts.push(content.items.map(item => item.str + (item.hasEOL ? '\n' : ' ')).join(''));
                if (index % 10 === 0) await nextTask();
            }
            return parts.join('\n\n');
        })().catch(() => '');
        return { text };
    } catch (error) {
        destroy();
        throw error;
    }
}
