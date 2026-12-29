import { selectionIntersectsNode } from '../stream-selection-guard.js';

// 静态与流式消息共用的选区交互；自动跟随状态仍由 ScrollManager 管理。
export function bindChatTextSelection({ root, scrollManager }) {
    if (!root) return () => { };

    const cleanup = [];
    const listen = (target, type, listener, options) => {
        target.addEventListener(type, listener, options);
        cleanup.push(() => target.removeEventListener(type, listener, options));
    };
    let scrollRaf = null;
    let scrollSpeed = 0;
    let scrollLastTs = 0;
    let chatAreaRect = null;
    let chatAreaRectAt = 0;
    let isSelecting = false;
    let isTouchSession = false;
    let selectionPointerDown = false;
    let selectionClickCandidate = null;
    let selectionPointerOrigin = null;

    const isSelectionInChatArea = (selection) => {
        return !!selection && selectionIntersectsNode(scrollManager.container);
    };

    const checkSelection = () => {
        const selection = window.getSelection();
        const newIsSelecting = !!selection && !selection.isCollapsed && isSelectionInChatArea(selection);

        isSelecting = newIsSelecting && (selectionPointerDown || isTouchSession);
    };

    const getChatAreaRect = () => {
        const now = performance.now();
        if (!chatAreaRect || now - chatAreaRectAt > 100) {
            chatAreaRect = (scrollManager.container || root).getBoundingClientRect();
            chatAreaRectAt = now;
        }
        return chatAreaRect;
    };

    const handleMoveForSelectionScroll = (e) => {
        if (selectionClickCandidate && !e.touches
            && Math.hypot(e.clientX - selectionClickCandidate.x, e.clientY - selectionClickCandidate.y) > 4) {
            selectionClickCandidate.moved = true;
        }
        if (!isSelecting || (!e.touches && (e.buttons & 1) === 0)) {
            stopSmoothScroll();
            return;
        }

        const clientY = e.touches ? e.touches[0].clientY : e.clientY;
        const rect = getChatAreaRect();

        const edgeSize = 80;
        const pointerDeltaY = selectionPointerOrigin ? clientY - selectionPointerOrigin.y : 0;
        let speed = 0;

        if (clientY < rect.top + edgeSize && pointerDeltaY < -4) {
            const intensity = Math.min(1, (rect.top + edgeSize - clientY) / edgeSize);
            speed = -2 - (intensity * 10);
        } else if (clientY > rect.bottom - edgeSize && pointerDeltaY > 4) {
            const intensity = Math.min(1, (clientY - (rect.bottom - edgeSize)) / edgeSize);
            speed = 2 + (intensity * 10);
        }

        if (speed !== 0) {
            startSmoothScroll(speed);
            if (e.cancelable) {
                e.preventDefault();
            }
        } else {
            stopSmoothScroll();
        }
    };

    const startSmoothScroll = (speed) => {
        if (speed < 0 && scrollSpeed >= 0 && scrollManager.container?.scrollTop > 0) {
            scrollManager.markUserScrollIntent({ deltaY: -1 });
        }
        scrollSpeed = speed;
        if (scrollRaf) return;
        scrollLastTs = 0;
        const step = (ts) => {
            if (!scrollRaf) return;
            if (!scrollLastTs) scrollLastTs = ts;
            const delta = Math.min(64, ts - scrollLastTs);
            scrollLastTs = ts;
            const container = scrollManager.container;
            if (!container || !isSelecting) {
                stopSmoothScroll();
                return;
            }
            const previousTop = container.scrollTop;
            const nextTop = Math.max(0, Math.min(scrollManager.getMaxScrollTop(), previousTop + scrollSpeed * (delta / 16.67)));
            if (Math.abs(nextTop - previousTop) > 0.5) {
                scrollManager.markUserScrollIntent({ deltaY: nextTop - previousTop });
                container.scrollTop = nextTop;
            }
            scrollRaf = requestAnimationFrame(step);
        };
        scrollRaf = requestAnimationFrame(step);
    };

    const stopSmoothScroll = () => {
        if (scrollRaf) {
            cancelAnimationFrame(scrollRaf);
            scrollRaf = null;
        }
        scrollSpeed = 0;
        scrollLastTs = 0;
    };

    listen(root, 'touchstart', (event) => {
        selectionClickCandidate = null;
        isTouchSession = true;
        selectionPointerOrigin = event.touches[0] ? { y: event.touches[0].clientY } : null;
        checkSelection();
    }, { passive: true });

    listen(root, 'mousedown', (event) => {
        isTouchSession = false;
        selectionPointerDown = event.button === 0;
        selectionPointerOrigin = selectionPointerDown ? { y: event.clientY } : null;
        selectionClickCandidate = null;
        const selection = window.getSelection();
        const target = event.target instanceof Element ? event.target : event.target?.parentElement;
        if (event.button !== 0 || event.detail !== 1 || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey
            || !target?.closest('.message .content')
            || target.closest('a, button, input, textarea, select, summary, [contenteditable="true"]')
            || !isSelectionInChatArea(selection)) return;
        selectionClickCandidate = {
            x: event.clientX,
            y: event.clientY,
            moved: false
        };
    }, { passive: true });
    listen(root, 'click', (event) => {
        const candidate = selectionClickCandidate;
        selectionClickCandidate = null;
        if (!candidate || candidate.moved || event.button !== 0 || event.detail !== 1
            || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey
            || Math.hypot(event.clientX - candidate.x, event.clientY - candidate.y) > 4) return;
        const selection = window.getSelection();
        if (selection && !selection.isCollapsed) {
            selection.removeAllRanges();
            checkSelection();
        }
    });
    listen(root, 'dragstart', () => { selectionClickCandidate = null; }, { passive: true });
    listen(root, 'selectstart', (event) => {
        const container = scrollManager.container;
        if (!container?.contains(event.target)) return;
        selectionPointerDown = true;
    }, { passive: true });

    listen(document, 'selectionchange', checkSelection);
    listen(document, 'mousemove', handleMoveForSelectionScroll);
    listen(document, 'touchmove', handleMoveForSelectionScroll, { passive: false });

    const handleEndSession = (event) => {
        if (event?.type !== 'mouseup') selectionClickCandidate = null;
        stopSmoothScroll();
        chatAreaRect = null;
        isSelecting = false;
        isTouchSession = false;
        selectionPointerDown = false;
        selectionPointerOrigin = null;
        checkSelection();
    };

    listen(document, 'mouseup', handleEndSession);
    listen(document, 'touchend', handleEndSession);
    listen(document, 'touchcancel', handleEndSession);
    listen(window, 'blur', handleEndSession);

    return () => {
        cleanup.forEach(removeListener => removeListener());
        stopSmoothScroll();
        selectionClickCandidate = null;
    };
}
