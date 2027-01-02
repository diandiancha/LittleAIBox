import { deferDuringLayoutShift } from '../layout/main-layout-shift.js';

export function observeTextareaLayout(textarea, resize) {
    if (!textarea) return () => {};
    let frame = null;
    let disposed = false;
    let lastWidth = -1;
    let lastMeasuredValue;
    const scheduleResize = () => {
        if (disposed || frame !== null) return;
        frame = requestAnimationFrame(() => {
            frame = null;
            if (textarea.clientWidth > 0) {
                resize();
                lastMeasuredValue = textarea.value;
            }
        });
    };
    const refreshAfterFocus = () => {
        if (textarea.value !== lastMeasuredValue) scheduleResize();
    };
    const scheduleWidthResize = deferDuringLayoutShift(scheduleResize);
    const sizeObserver = new ResizeObserver(([entry]) => {
        const width = entry?.contentRect.width || 0;
        // 只响应宽度，避免高度变化再次触发测量形成循环。
        if (Math.abs(width - lastWidth) < 0.5) return;
        lastWidth = width;
        scheduleWidthResize();
    });
    const placeholderObserver = new MutationObserver(scheduleResize);
    sizeObserver.observe(textarea);
    placeholderObserver.observe(textarea, { attributes: true, attributeFilter: ['placeholder'] });
    textarea.addEventListener('input', scheduleResize);
    textarea.addEventListener('focus', refreshAfterFocus);
    document.fonts?.addEventListener('loadingdone', scheduleResize);
    document.fonts?.ready.then(scheduleResize).catch(() => {});
    scheduleResize();

    return () => {
        disposed = true;
        if (frame !== null) cancelAnimationFrame(frame);
        sizeObserver.disconnect();
        placeholderObserver.disconnect();
        textarea.removeEventListener('input', scheduleResize);
        textarea.removeEventListener('focus', refreshAfterFocus);
        document.fonts?.removeEventListener('loadingdone', scheduleResize);
    };
}
