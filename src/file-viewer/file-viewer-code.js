// Line-number gutter for the code view, laid out like the canvas code area.
// The gutter is a sibling of <code> inside the scrolling <pre>, so highlighting
// and copy only ever see the source text.
const GUTTER_CLASS = 'file-viewer-code-line-numbers';

// A trailing line break does not render an extra line inside <pre>.
// A lone CR is shown as a space rather than a break, so only LF counts.
export function countFileViewerCodeLines(source) {
    const text = String(source || '').replace(/\r?\n$/, '');
    let count = 1;
    for (let index = text.indexOf('\n'); index !== -1; index = text.indexOf('\n', index + 1)) {
        count += 1;
    }
    return count;
}

export function setFileViewerLineNumbers(container, source) {
    if (!container) return;
    let gutter = container.querySelector(`:scope > .${GUTTER_CLASS}`);
    if (!gutter) {
        gutter = container.ownerDocument.createElement('div');
        gutter.className = GUTTER_CLASS;
        gutter.setAttribute('aria-hidden', 'true');
        container.prepend(gutter);
    }
    const count = countFileViewerCodeLines(source);
    const numbers = new Array(count);
    for (let index = 0; index < count; index += 1) {
        numbers[index] = index + 1;
    }
    gutter.textContent = numbers.join('\n');
}

export function clearFileViewerLineNumbers(container) {
    container?.querySelector(`:scope > .${GUTTER_CLASS}`)?.remove();
}
