// 主输入区的离屏测量与增高；长文编辑器保留自身独立的滚动视口。
let sizeProbe = null;
const sizingStates = new WeakMap();
let fontRevision = 0;
document.fonts?.addEventListener('loadingdone', () => { fontRevision += 1; });
const MEASURE_STYLES = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing',
    'wordSpacing', 'whiteSpace', 'wordBreak', 'overflowWrap', 'tabSize', 'textAlign', 'textIndent', 'textTransform',
    'direction', 'paddingTop', 'paddingBottom', 'paddingLeft', 'paddingRight'];

function measureComposerInput(input, width, measureStyles) {
    if (!sizeProbe) {
        sizeProbe = document.createElement('textarea');
        sizeProbe.className = 'composer-size-probe';
        sizeProbe.tabIndex = -1;
        sizeProbe.setAttribute('aria-hidden', 'true');
        document.body.append(sizeProbe);
    }
    for (const [index, property] of MEASURE_STYLES.entries()) {
        if (sizeProbe.style[property] !== measureStyles[index]) sizeProbe.style[property] = measureStyles[index];
    }
    sizeProbe.style.width = `${Math.max(1, width)}px`;
    if (sizeProbe.value !== input.value) sizeProbe.value = input.value;
    if (sizeProbe.placeholder !== input.placeholder) sizeProbe.placeholder = input.placeholder;
    return sizeProbe.scrollHeight;
}

export function resizeComposerInput(input) {
    if (!input || !input.clientWidth) return;

    const inlineEditor = input.closest('.composer-editor-inline:not([open])');
    const row = inlineEditor ? inlineEditor.closest('.input-main-row') : input.closest('.input-main-row');
    if (!row || !input.closest('.composer-editing-row') || input.closest('.composer-editor[open]')) return;

    const previousScroll = input.scrollTop;
    const wasAtBottom = input.scrollHeight - input.clientHeight - previousScroll <= 1;
    const previousState = sizingStates.get(input);
    const style = getComputedStyle(input);
    const measureStyles = MEASURE_STYLES.map(property => style[property]);
    const maxHeight = Number.parseFloat(style.getPropertyValue('--textarea-max-height')) || 212;
    const gap = Number.parseFloat(getComputedStyle(row).columnGap) || 0;
    const rowWidth = row.clientWidth;
    const inlineWidth = rowWidth - row.querySelector('.composer-left-tools').offsetWidth - row.querySelector('#send-button').offsetWidth - gap * 2;
    const key = JSON.stringify([rowWidth, inlineWidth, maxHeight, fontRevision, ...measureStyles]);
    let sizing = previousState;
    if (sizing?.value !== input.value || sizing.placeholder !== input.placeholder || sizing.key !== key) {
        // 同一草稿的焦点、宽度观察和动画收尾共用排版结果。
        const multiline = input.value.includes('\n') || measureComposerInput(input, inlineWidth, measureStyles) > 38;
        let naturalHeight = multiline ? measureComposerInput(input, rowWidth, measureStyles) : 36;
        const showExpand = multiline && naturalHeight > 105;
        // 已超高时，展开按钮和滚动条再挤窄文本也不会改变最终限高。
        if (showExpand && naturalHeight <= maxHeight + 1) {
            naturalHeight = measureComposerInput(input, rowWidth - 42, measureStyles);
        }
        sizing = {
            value: input.value, placeholder: input.placeholder, key, multiline, showExpand,
            overflowing: naturalHeight > maxHeight + 1,
            height: Math.min(maxHeight, Math.max(multiline ? 54 : 36, naturalHeight))
        };
        sizingStates.set(input, sizing);
    }
    const { multiline, showExpand, overflowing, height } = sizing;
    const desktopScrollbar = matchMedia('(min-width: 641px) and (hover: hover) and (pointer: fine)').matches;
    // 先预留最终滚动槽，避免增高结束时出现滚动条才挤窄文本、再次换行。
    const scrollbarGutter = overflowing && desktopScrollbar ? 'stable' : 'auto';
    if (input.style.scrollbarGutter !== scrollbarGutter) input.style.scrollbarGutter = scrollbarGutter;
    row.classList.toggle('is-multiline', multiline);
    const expandButton = row.querySelector('.composer-expand');
    if (expandButton) expandButton.hidden = !showExpand;
    if (Number.parseFloat(input.style.height) !== height) input.style.height = `${height}px`;
    const overflow = overflowing && input.clientHeight >= height - 1 ? 'auto' : 'hidden';
    if (input.style.overflowY !== overflow) input.style.overflowY = overflow;
    const editingAtEnd = document.activeElement === input && input.selectionStart === input.value.length && input.selectionEnd === input.value.length;
    // 宽度变化或增高结束也需保持原有贴底状态；手动上滚回看时保留位置。
    input.scrollTop = overflowing && editingAtEnd && (previousState?.value !== input.value || wasAtBottom)
        ? input.scrollHeight
        : previousScroll;
}

export function disposeComposerInputLayout(input) {
    sizingStates.delete(input);
    sizeProbe?.remove();
    sizeProbe = null;
}
