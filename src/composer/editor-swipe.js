// 仅手机抽屉的把手响应下拉，正文继续使用 textarea 自身的滚动行为。
export function attachEditorSwipe(handle, card, onClose) {
    const mobile = matchMedia('(max-width: 640px)');
    const listeners = new AbortController();
    const listen = (target, type, callback) => target.addEventListener(type, callback, { signal: listeners.signal });
    let pointer = null;
    let startY = 0;
    let distance = 0;

    function cancel() {
        const captured = pointer;
        pointer = null;
        distance = 0;
        card.classList.remove('is-dragging');
        card.style.removeProperty('transform');
        if (captured !== null && handle.hasPointerCapture(captured)) handle.releasePointerCapture(captured);
    }

    listen(handle, 'pointerdown', event => {
        if (!mobile.matches || !event.isPrimary || event.button !== 0 || card.inert) return;
        pointer = event.pointerId;
        startY = event.clientY;
        distance = 0;
        card.classList.add('is-dragging');
        handle.setPointerCapture(pointer);
    });
    listen(handle, 'pointermove', event => {
        if (event.pointerId !== pointer) return;
        distance = Math.max(0, event.clientY - startY);
        card.style.transform = `translateY(${distance}px)`;
    });
    listen(handle, 'pointerup', event => {
        if (event.pointerId !== pointer) return;
        const shouldClose = distance > 100;
        cancel();
        if (shouldClose) onClose();
    });
    listen(handle, 'pointercancel', cancel);
    listen(handle, 'lostpointercapture', cancel);
    listen(window, 'blur', cancel);
    listen(mobile, 'change', cancel);
    return { cancel, destroy() { cancel(); listeners.abort(); } };
}
