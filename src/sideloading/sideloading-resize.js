import { beginChatResizePin, preserveChatPositionDuringLayout } from '../scroll/chat-bottom-pin.js';

const widthProperty = '--sideloading-preferred-width';

// 画布与文件共用同一条边界，宽度只在当前会话内保留。
export function resetSideloadingWidth() {
    document.body.style.removeProperty(widthProperty);
}

export function installSideloadingResize(chrome, getChatAnchor) {
    const handle = document.createElement('div');
    handle.className = 'sideloading-resize-handle';
    handle.tabIndex = 0;
    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-orientation', 'vertical');
    chrome.appendChild(handle);
    const desktop = window.matchMedia('(min-width: 721px)');
    let drag = null;
    let frame = 0;

    // 用户可能已经滚到别的消息，只有来源卡片还在视口里才固定它。
    function visibleChatAnchor() {
        const card = getChatAnchor?.();
        const chat = document.getElementById('chat-container');
        if (!card || !chat?.contains(card)) return null;
        const bounds = chat.getBoundingClientRect();
        const rect = card.getBoundingClientRect();
        return rect.height > 0 && rect.bottom > bounds.top && rect.top < bounds.bottom ? card : null;
    }

    function setWidth(width) {
        // 上下限由 CSS 计算，侧栏或浏览器尺寸变化时也会自动收紧。
        document.body.style.setProperty(widthProperty, Math.max(0, width) + 'px');
    }

    function applyDrag() {
        frame = 0;
        setWidth(drag.width);
        drag.pin?.sync();
    }

    function finish(event) {
        if (!drag || (event?.pointerId != null && event.pointerId !== drag.id)) return;
        if (frame) {
            cancelAnimationFrame(frame);
            applyDrag();
            // 先在关闭过渡的状态下让最后一帧宽度生效，再移除 sideloading-resizing；
            // 否则两者同时生效，恢复的宽度过渡会把这段距离补成 0.4s 动画。
            void chrome.offsetWidth;
        }
        const { id, pin } = drag;
        drag = null;
        document.body.classList.remove('sideloading-resizing');
        pin?.finish();
        if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
        window.removeEventListener('blur', finish);
    }

    handle.addEventListener('pointerdown', event => {
        if (!desktop.matches || !event.isPrimary || event.button !== 0 || drag) return;
        event.preventDefault();
        const width = chrome.getBoundingClientRect().width;
        handle.setPointerCapture(event.pointerId);
        drag = {
            id: event.pointerId, width, origin: width + event.clientX,
            pin: beginChatResizePin(document.body, visibleChatAnchor())
        };
        document.body.classList.add('sideloading-resizing');
        window.addEventListener('blur', finish);
    });
    handle.addEventListener('pointermove', event => {
        if (drag?.id !== event.pointerId) return;
        drag.width = drag.origin - event.clientX;
        if (!frame) frame = requestAnimationFrame(applyDrag);
    });
    handle.addEventListener('pointerup', finish);
    handle.addEventListener('pointercancel', finish);
    handle.addEventListener('lostpointercapture', finish);
    desktop.addEventListener('change', finish);
    handle.addEventListener('dblclick', () => {
        preserveChatPositionDuringLayout(document.body, visibleChatAnchor());
        resetSideloadingWidth();
    });
    handle.addEventListener('keydown', event => {
        if (drag || !['Home', 'End', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
        preserveChatPositionDuringLayout(document.body, visibleChatAnchor());
        if (event.key === 'Home') setWidth(0);
        else if (event.key === 'End') resetSideloadingWidth();
        else setWidth(chrome.getBoundingClientRect().width + (event.key === 'ArrowLeft' ? 24 : -24));
        event.preventDefault();
        event.stopPropagation();
    });
    new ResizeObserver(() => {
        handle.setAttribute('aria-valuenow', String(Math.round(chrome.offsetWidth * 100 / window.innerWidth)));
    }).observe(chrome);
    return { handle, finish };
}
