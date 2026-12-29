import { addPaper } from './original-preview.js';
import { prepareSlideText } from './pptx-preview-compat.js';

// Slides rendered before the first reveal; later slides render near the view.
const SLIDE_INITIAL_COUNT = 2;
// Render slides within this many frame heights above and below the view.
const SLIDE_RENDER_AHEAD_SCREENS = 1.5;
const DRAWINGML_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';

const nextTask = () => new Promise(resolve => setTimeout(resolve, 0));

// The slide library shares a chart disposal bus. Finish a cancelled render
// before starting its successor so old cleanup cannot dispose the new charts.
let slideQueue = Promise.resolve();

export async function renderOfficePages(context) {
    if (context.extension === 'docx') return renderWord(context);
    const task = slideQueue.catch(() => { }).then(() => renderSlides(context));
    slideQueue = task.catch(() => { });
    return task;
}

async function renderWord({ blob, doc, pages, signal }) {
    const { renderAsync } = await import('docx-preview');
    signal.throwIfAborted();
    // renderAsync clears its style container; keep the frame's CSP and layout
    // styles in head, separate from the document's generated style nodes.
    const styles = doc.createElement('div');
    styles.hidden = true;
    doc.body.prepend(styles);
    await renderAsync(await blob.arrayBuffer(), pages, styles, {
        className: 'office-docx', inWrapper: false,
        ignoreWidth: false, ignoreHeight: false, ignoreFonts: false,
        breakPages: true, ignoreLastRenderedPageBreak: false,
        renderHeaders: true, renderFooters: true, renderFootnotes: true,
        renderEndnotes: true, renderAltChunks: false, useBase64URL: true
    });
    signal.throwIfAborted();
    for (const paper of pages.querySelectorAll('section.office-docx')) {
        addPaper(doc, pages, paper, paper.offsetWidth || 794);
    }
    return pages.innerText || pages.textContent;
}

async function preserveChartLabels(nodes, zip, visited = new WeakSet()) {
    for (const node of nodes || []) {
        if (visited.has(node)) continue;
        visited.add(node);
        if (node.nodes) await preserveChartLabels(node.nodes, zip, visited);
        const relationId = node.source?.['a:graphic']?.['a:graphicData']?.['c:chart']?.attrs?.['r:id'];
        const path = node.ctx?.rels?.[relationId]?.target;
        if (!path || !node.options) continue;
        const part = zip.file(path);
        if (!part) throw new Error('pptx_preview_missing_chart');
        const document = new DOMParser().parseFromString(await part.async('string'), 'application/xml');
        const chart = document.getElementsByTagNameNS('*', 'chart')[0];
        const title = [...(chart?.children || [])].find(child => child.localName === 'title');
        const titleText = title ? [...title.getElementsByTagNameNS('*', 't')].map(item => item.textContent).join('') : '';
        // Do not display the library's invented default chart title. Also read
        // literal category caches, used by PptxGenJS and some Office exports.
        node.options.title = { ...(node.options.title || {}), text: titleText, show: !!titleText };
        node.options.animation = false;
        const category = chart?.getElementsByTagNameNS('*', 'cat')[0];
        const labels = category ? [...category.getElementsByTagNameNS('*', 'pt')]
            .sort((a, b) => Number(a.getAttribute('idx')) - Number(b.getAttribute('idx')))
            .map(point => point.getElementsByTagNameNS('*', 'v')[0]?.textContent || '') : [];
        if (labels.length) {
            for (const axis of ['xAxis', 'yAxis']) if (node.options[axis]?.type === 'category') node.options[axis].data = labels;
            for (const series of node.options.series || []) if (series.type === 'pie') {
                series.data?.forEach((item, index) => { if (labels[index] !== undefined) item.name = labels[index]; });
            }
        }
    }
}

async function renderSlides({ blob, doc, pages, signal, onDispose, onLayout }) {
    const [{ init }, { default: JSZip }, charts] = await Promise.all([
        import('pptx-preview'), import('jszip'), import('echarts')
    ]);
    signal.throwIfAborted();
    let buffer = await blob.arrayBuffer();
    const zip = await JSZip.loadAsync(buffer);
    const xml = await zip.file('ppt/presentation.xml')?.async('string');
    const presentation = new DOMParser().parseFromString(xml || '', 'application/xml');
    const size = presentation.getElementsByTagNameNS('*', 'sldSz')[0];
    // Some producers leave an unused master in [Content_Types].xml. The
    // renderer aborts on that stale entry, even though no slide references it.
    // Repair only the in-memory preview package, never the downloaded original.
    const types = new DOMParser().parseFromString(await zip.file('[Content_Types].xml').async('string'), 'application/xml');
    let repaired = false;
    for (const part of [...types.getElementsByTagNameNS('*', 'Override')]) {
        const name = part.getAttribute('PartName')?.replace(/^\//, '');
        if (zip.file(name)) continue;
        if (!part.getAttribute('ContentType')?.endsWith('.slideMaster+xml')) throw new Error('pptx_preview_missing_part');
        const basename = name.split('/').pop();
        const relationships = await Promise.all(Object.keys(zip.files).filter(path => path.endsWith('.rels')).map(path => zip.file(path).async('string')));
        if (relationships.some(rels => rels.includes(basename))) throw new Error('pptx_preview_missing_master');
        part.remove(); repaired = true;
    }
    if (repaired) {
        zip.file('[Content_Types].xml', new XMLSerializer().serializeToString(types));
        buffer = await zip.generateAsync({ type: 'arraybuffer' });
    }
    const ratio = Number(size?.getAttribute('cy')) / Number(size?.getAttribute('cx')) || 9 / 16;
    const slideWidth = 960;
    const slideHeight = slideWidth * ratio;
    const viewer = init(pages, { width: slideWidth, height: slideHeight, mode: 'list' });
    // The library renders into its wrapper; each slide is then moved into its
    // slot. The wrapper stays in the document so slides lay out while they
    // render, but it takes no space.
    viewer.wrapper.style.setProperty('height', '0');
    viewer.wrapper.style.setProperty('min-height', '0');
    viewer.wrapper.style.setProperty('overflow', 'hidden');
    const view = doc.defaultView;
    const entries = [];
    let disposed = false;
    let scheduleTimer = null;
    let pumping = false;
    const dispose = () => {
        if (disposed) return;
        disposed = true;
        clearTimeout(scheduleTimer);
        doc.removeEventListener('scroll', schedule);
        viewer.destroy();
        for (const url of Object.values(viewer.pptx?.medias || {})) if (typeof url === 'string' && url.startsWith('blob:')) URL.revokeObjectURL(url);
    };
    onDispose(dispose);

    // One unrenderable slide stays an empty sheet; the rest still render.
    async function renderEntry(entry) {
        entry.state = 'rendering';
        try {
            await preserveChartLabels(entry.slide.nodes, zip);
            if (disposed) return;
            viewer.htmlRender.renderSlide(entry.index);
            const element = viewer.wrapper.querySelector(`:scope > .pptx-preview-slide-wrapper-${entry.index}`);
            if (!element) throw new Error('pptx_preview_empty');
            element.style.margin = '0';
            entry.paper.append(element);
            entry.state = 'rendered';
            // Charts are created in the library's next task after slide markup.
            await nextTask();
            if (disposed) return;
            for (const chart of element.querySelectorAll('[_echarts_instance_]')) {
                charts.getInstanceByDom(chart)?.setOption({ animation: false });
            }
        } catch (error) {
            if (disposed) return;
            entry.state = 'failed';
            entry.paper.classList.add('pptx-slide-failed');
            console.warn('PPTX preview slide failed:', entry.index + 1, error?.message || error);
        }
    }

    // Visible slides first, then the nearest slides below and above the view.
    function pickNextEntry() {
        const height = view.innerHeight || pages.clientHeight || 800;
        const ahead = height * SLIDE_RENDER_AHEAD_SCREENS;
        let best = null;
        let bestDistance = Infinity;
        for (const entry of entries) {
            if (entry.state !== 'idle') continue;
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

    async function pump() {
        if (pumping) return;
        pumping = true;
        try {
            while (!disposed) {
                const entry = pickNextEntry();
                if (!entry) break;
                await renderEntry(entry);
                await nextTask();
            }
        } finally {
            pumping = false;
        }
    }

    function schedule() {
        if (disposed) return;
        clearTimeout(scheduleTimer);
        scheduleTimer = setTimeout(() => {
            scheduleTimer = null;
            pump().catch(() => { });
        }, 60);
    }

    try {
        const presentationData = await viewer.load(buffer);
        const relationships = new DOMParser().parseFromString(await zip.file('ppt/_rels/presentation.xml.rels').async('string'), 'application/xml');
        const targets = new Map([...relationships.getElementsByTagNameNS('*', 'Relationship')].map(rel => [rel.getAttribute('Id'), rel.getAttribute('Target')]));
        const ordered = [...presentation.getElementsByTagNameNS('*', 'sldId')].map(id => {
            const target = targets.get(id.getAttribute('r:id')) || '';
            const name = new URL(target, 'https://preview.invalid/ppt/presentation.xml').pathname.slice(1);
            return presentationData.slides.find(slide => slide.name === name);
        });
        if (!ordered.length || ordered.some(slide => !slide)) throw new Error('pptx_preview_incomplete');
        presentationData.slides = ordered;
        prepareSlideText(viewer, ordered);
        // Lay out every slide at its real size first, so lazy rendering never
        // shifts the document.
        ordered.forEach((slide, index) => {
            const paper = doc.createElement('div');
            paper.style.height = `${slideHeight}px`;
            const slot = addPaper(doc, pages, paper, slideWidth, slideHeight);
            entries.push({ index, slide, paper, slot, state: 'idle' });
        });
        for (const entry of entries.slice(0, SLIDE_INITIAL_COUNT)) {
            signal.throwIfAborted();
            await renderEntry(entry);
        }
        signal.throwIfAborted();
        // If none of the opening slides renders, the extracted text is more useful.
        if (entries.slice(0, SLIDE_INITIAL_COUNT).every(entry => entry.state === 'failed')) {
            throw new Error('pptx_preview_render_failed');
        }
        onLayout?.(schedule);
        doc.addEventListener('scroll', schedule, { passive: true });
        return { text: extractSlideText(zip, ordered, () => disposed) };
    } catch (error) {
        dispose();
        throw error;
    }
}

// Copy text for every slide, read from the slide XML in the background, since
// slides further down may not be rendered yet.
async function extractSlideText(zip, slides, isDisposed) {
    const parts = [];
    for (const slide of slides) {
        if (isDisposed()) break;
        const xml = await zip.file(slide.name)?.async('string');
        if (!xml) continue;
        const document = new DOMParser().parseFromString(xml, 'application/xml');
        const paragraphs = [...document.getElementsByTagNameNS(DRAWINGML_NS, 'p')]
            .map(paragraph => [...paragraph.getElementsByTagNameNS(DRAWINGML_NS, 't')].map(run => run.textContent).join(''))
            .filter(Boolean);
        parts.push(paragraphs.join('\n'));
        await nextTask();
    }
    return parts.join('\n\n');
}
