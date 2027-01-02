import { Capacitor } from '@capacitor/core';
import { getCurrentLanguage, onAfterLanguageApplied, t } from '../i18n.js';
import { observeTextareaLayout } from '../keyboard/textarea-auto-grow.js';
import { attachEditorSwipe } from './editor-swipe.js';
import { disposeComposerInputLayout, resizeComposerInput } from './input-layout.js';
import { deferDuringLayoutShift } from '../layout/main-layout-shift.js';
import { isChatPinnedToBottom } from '../scroll/chat-bottom-pin.js';

const EXPAND_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>';
const COLLAPSE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/></svg>';
const COPY_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const CLEAR_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m2 0v13a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V6h12z"/></svg>';
const COPIED_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 13 4 4L19 7"/></svg>';

function label(key, fallback) {
    const value = t(getCurrentLanguage(), key);
    return value && value !== key ? value : fallback;
}

function labelButton(button, text) {
    button.title = text;
    button.setAttribute('aria-label', text);
}

export function createComposer({ input, registerHistory, copyText = text => navigator.clipboard.writeText(text), onCopyError }) {
    const isNative = Capacitor.isNativePlatform();
    const mobileEditor = matchMedia('(max-width: 640px), (pointer: coarse)');
    const keepInputMounted = isNative || mobileEditor.matches;
    const outer = input.closest('.input-outer-wrapper');
    const inputWrap = input.closest('.message-input-wrap');
    const highlight = inputWrap.querySelector('.message-input-highlight');
    const toolsButton = document.getElementById('tools-menu-btn');
    const toolsMenu = document.getElementById('tools-menu');
    const modelButton = document.getElementById('model-select-btn');
    const modelMenus = [document.getElementById('model-select-menu'), document.getElementById('relay-model-select-menu')];
    const uploadMenu = document.getElementById('upload-menu');
    const addButton = document.getElementById('add-file-btn');
    const counter = document.getElementById('char-counter');
    const sendButton = document.getElementById('send-button');
    const chatArea = outer.closest('.chat-area') || outer.closest('.app-container');
    const chat = chatArea.querySelector('#chat-container');
    const listeners = new AbortController();
    const listen = (element, type, handler, options = {}) => element.addEventListener(type, handler, { ...options, signal: listeners.signal });

    const bottomPanel = outer.closest('.bottom-panel');
    const expandButton = document.createElement('button');
    expandButton.type = 'button';
    expandButton.className = 'composer-expand';
    expandButton.hidden = true;
    expandButton.innerHTML = EXPAND_ICON;
    const editingRow = inputWrap.closest('.composer-editing-row');
    editingRow.append(expandButton);

    const editor = document.createElement('dialog');
    editor.className = 'composer-editor';
    editor.tabIndex = -1;
    editor.setAttribute('aria-labelledby', 'composer-editor-title');
    editor.innerHTML = `
        <div class="composer-editor-card">
            <div class="composer-editor-drag" aria-hidden="true"><span></span></div>
            <header class="composer-editor-header">
                <div class="composer-editor-heading"><h2 id="composer-editor-title"></h2><span class="char-counter visible"></span></div>
                <button type="button" class="composer-editor-close">${COLLAPSE_ICON}</button>
            </header>
            <div class="composer-editor-body chat-composer">
                <div class="input-wrapper"><div class="input-main-row"></div></div>
            </div>
            <footer class="composer-editor-footer">
                <div class="composer-editor-actions">
                    <button type="button" class="composer-editor-copy">${COPY_ICON}</button>
                    <button type="button" class="composer-editor-clear">${CLEAR_ICON}</button>
                </div>
                <div class="composer-editor-submit">
                    <span class="composer-editor-shortcut"></span>
                    <span class="composer-send-target"><button type="button" class="composer-editor-send ui-primary-surface"></button></span>
                </div>
            </footer>
        </div>`;
    // 浏览器弹窗放在应用壳内；原生端保持 textarea 挂载，仅切换区域归属。
    outer.closest('.app-container').append(editor);
    const closeButton = editor.querySelector('.composer-editor-close');
    const copyButton = editor.querySelector('.composer-editor-copy');
    const clearButton = editor.querySelector('.composer-editor-clear');
    const editorActions = editor.querySelector('.composer-editor-actions');
    const card = editor.querySelector('.composer-editor-card');
    const editorRow = editor.querySelector('.input-main-row');
    const editorCounter = editor.querySelector('.char-counter');
    const editorSend = editor.querySelector('.composer-editor-send');
    if (keepInputMounted) {
        editor.classList.add('composer-editor-inline');
        editor.setAttribute('role', 'group');
        inputWrap.before(editor);
        editorRow.append(inputWrap);
    }
    let previewWrap = null;
    let previewInput = null;
    let editorScrollTop = 0;
    let editorDraft = null;
    let historyCleanup = null;
    let focusBeforeOpen = null;
    let backgroundViewportTop = null;
    let closing = false;
    let openingFrame = null;
    let focusTimer = null;
    let closeTimer = null;
    let finishPendingClose = null;
    let copyFeedbackTimer = null;
    let copyRequest = 0;
    let disposed = false;
    const shouldKeepEditingFocus = () => !mobileEditor.matches || document.body.classList.contains('keyboard-is-open');
    const collapsedEnterKeyHint = input.getAttribute('enterkeyhint');
    let collapsedPlaceholder = input.placeholder;

    function syncEnterKeyHint() {
        if (keepInputMounted && document.activeElement === input) return;
        const hint = previewWrap ? 'enter' : collapsedEnterKeyHint;
        if (hint === null) input.removeAttribute('enterkeyhint');
        else if (input.getAttribute('enterkeyhint') !== hint) input.setAttribute('enterkeyhint', hint);
    }

    function freezeBackgroundLayout() {
        const { height, top, translate } = getComputedStyle(chatArea);
        backgroundViewportTop = window.visualViewport?.offsetTop ?? 0;
        const safeBottom = getComputedStyle(bottomPanel).getPropertyValue('--safe-bottom');
        const scrollbarWidth = !isNative && chat ? getComputedStyle(chat).scrollbarWidth : null;
        const scrollbarSize = scrollbarWidth && getComputedStyle(chat, '::-webkit-scrollbar').width;
        chatArea.style.setProperty('--composer-background-height', height);
        chatArea.style.setProperty('--composer-background-top', top);
        chatArea.style.setProperty('--composer-background-translate', translate.split(' ')[1] || '0px');
        bottomPanel.style.setProperty('--composer-background-safe-bottom', safeBottom);
        if (scrollbarWidth) {
            chat.style.setProperty('--composer-background-scrollbar-width', scrollbarWidth);
            chat.style.setProperty('--composer-background-scrollbar-size', scrollbarSize);
        }
        chatArea.classList.add('composer-editor-background-frozen');
    }

    function syncFrozenBackgroundViewport() {
        if (backgroundViewportTop === null) return;
        const offset = (window.visualViewport?.offsetTop ?? 0) - backgroundViewportTop;
        const value = `${offset}px`;
        if (chatArea.style.getPropertyValue('--composer-background-viewport-shift') !== value) {
            chatArea.style.setProperty('--composer-background-viewport-shift', value);
        }
    }

    function releaseBackgroundLayout() {
        if (!chatArea.classList.contains('composer-editor-background-frozen')) return;
        const scrollTop = chat?.scrollTop || 0;
        const atBottom = chat && isChatPinnedToBottom(chatArea, 6);
        const transition = chatArea.style.transition;
        // 背景仍被抽屉遮挡时一次对齐，避免退出后再播放一遍键盘压缩。
        chatArea.style.transition = 'none';
        backgroundViewportTop = null;
        chatArea.classList.remove('composer-editor-background-frozen');
        for (const property of ['height', 'top', 'translate', 'viewport-shift']) {
            chatArea.style.removeProperty(`--composer-background-${property}`);
        }
        bottomPanel.style.removeProperty('--composer-background-safe-bottom');
        chat?.style.removeProperty('--composer-background-scrollbar-width');
        chat?.style.removeProperty('--composer-background-scrollbar-size');
        void chatArea.offsetHeight;
        if (chat) chat.scrollTop = atBottom ? chat.scrollHeight - chat.clientHeight : scrollTop;
        chatArea.style.transition = transition;
    }

    function refreshLabels() {
        labelButton(expandButton, label('composer.expand', 'Expand editor'));
        labelButton(closeButton, label('composer.collapse', 'Collapse editor'));
        labelButton(copyButton, label('composer.copy', 'Copy text'));
        labelButton(clearButton, label('composer.clear', 'Clear text'));
        editor.querySelector('.composer-editor-shortcut').textContent = label('composer.sendShortcut', '⌘ / Ctrl + Enter to send');
        editor.querySelector('h2').textContent = label('composer.title', 'Long-text editing mode');
        const sendLabel = label('composer.send', 'Send message');
        labelButton(sendButton, sendLabel);
        labelButton(editorSend, sendLabel);
        if (editor.open) input.placeholder = label('composer.placeholder', 'Write or paste a long message here…');
    }

    function syncEditorBounds() {
        if (disposed || !previewWrap || closing) return;
        const rect = chatArea.getBoundingClientRect();
        const left = Math.max(0, rect.left);
        const width = `${Math.max(0, Math.min(innerWidth, rect.right) - left)}px`;
        if (editor.style.getPropertyValue('--composer-editor-left') !== `${left}px`) editor.style.setProperty('--composer-editor-left', `${left}px`);
        if (editor.style.getPropertyValue('--composer-editor-width') !== width) editor.style.setProperty('--composer-editor-width', width);
    }

    function closeMenus() {
        [uploadMenu, toolsMenu, ...modelMenus].forEach(menu => menu?.classList.remove('visible'));
        [toolsButton, addButton, modelButton].forEach(button => button.setAttribute('aria-expanded', 'false'));
        addButton.classList.remove('menu-open');
    }

    function close({ restoreFocus = true, immediate = false, onClosed = null } = {}) {
        if (!previewWrap) return false;
        if (closing) {
            if (immediate) finishPendingClose?.();
            return true;
        }
        closing = true;
        swipe.cancel();
        resetCopyFeedback();
        if (openingFrame !== null) cancelAnimationFrame(openingFrame);
        openingFrame = null;
        clearTimeout(focusTimer);
        const shouldRestoreFocus = restoreFocus && shouldKeepEditingFocus()
            && (!mobileEditor.matches || document.activeElement === input);
        const selection = [input.selectionStart, input.selectionEnd, input.selectionDirection];
        editorScrollTop = input.scrollTop;
        editorDraft = input.value;
        closeMenus();

        const bounds = editor.getBoundingClientRect();
        const slideDistance = card.offsetHeight;
        editor.style.top = `${bounds.top}px`;
        editor.style.height = `${bounds.height}px`;
        editor.style.bottom = 'auto';
        editor.style.translate = 'none';
        editor.style.transition = 'none';
        card.style.setProperty('--composer-editor-slide-distance', `${slideDistance}px`);
        // inert 会立即使输入框失焦；复用同一个输入时只屏蔽指针。
        card.inert = !keepInputMounted;
        editor.classList.add('is-closing');
        editor.classList.remove('is-open');
        if (keepInputMounted && !restoreFocus && document.activeElement === input) input.blur();
        const cleanup = historyCleanup;
        historyCleanup = null;
        cleanup?.();
        finishPendingClose = () => {
            clearTimeout(closeTimer);
            closeTimer = null;
            finishPendingClose = null;
            editor.querySelectorAll(':scope > .message-toast-wrapper').forEach(toast => document.body.append(toast));
            const collapsedScrollTop = previewInput.scrollTop;
            const restoreEditingFocus = shouldRestoreFocus && shouldKeepEditingFocus();
            textGeometryObserver.unobserve(previewInput);
            if (keepInputMounted) {
                // close() 会恢复 showModal() 前的焦点
                const restoreTarget = focusBeforeOpen;
                const suppressDialogFocus = restoreTarget instanceof HTMLElement &&
                    restoreTarget !== document.activeElement &&
                    (restoreTarget === input || !restoreTarget.contains(input)) &&
                    (document.activeElement === input || restoreTarget === input);
                const wasInert = restoreTarget?.inert;
                if (suppressDialogFocus) restoreTarget.inert = true;
                editor.close();
                editor.setAttribute('role', 'group');
                if (suppressDialogFocus) restoreTarget.inert = wasInert;
                previewWrap.remove();
            } else {
                editor.close();
                previewWrap.replaceWith(inputWrap);
            }
            previewWrap = null;
            previewInput = null;
            focusBeforeOpen = null;
            input.placeholder = label('ui.askAnyQuestion', collapsedPlaceholder);
            syncEnterKeyHint();
            closing = false;
            card.inert = false;
            for (const property of ['top', 'height', 'bottom', 'translate', 'transition']) editor.style.removeProperty(property);
            card.style.removeProperty('--composer-editor-slide-distance');
            resizeComposerInput(input);
            if (keepInputMounted) void input.offsetHeight;
            editor.classList.remove('is-closing', 'is-preparing', 'is-opening-with-keyboard');
            releaseBackgroundLayout();
            if (restoreEditingFocus && !keepInputMounted) {
                input.focus({ preventScroll: true });
                input.setSelectionRange(...selection);
            }
            input.scrollTop = collapsedScrollTop;
            if (highlight) highlight.scrollTop = collapsedScrollTop;
            onClosed?.();
        };
        if (immediate || matchMedia('(prefers-reduced-motion: reduce)').matches) finishPendingClose();
        else closeTimer = setTimeout(() => finishPendingClose?.(), 340);
        return true;
    }

    function open() {
        if (disposed || editor.open || expandButton.hidden) return;
        const keepEditing = shouldKeepEditingFocus();
        const selection = [input.selectionStart, input.selectionEnd, input.selectionDirection];
        const collapsedScrollTop = input.scrollTop;
        const collapsedHeight = getComputedStyle(input).height;
        if (editorDraft !== input.value) editorScrollTop = 0;
        closeMenus();
        focusBeforeOpen = document.activeElement;
        freezeBackgroundLayout();
        // 行内模式的 transform/bottom 不能参与入场插值；每次展开都先建立同一个静止起点。
        editor.classList.add('is-preparing');
        const revealAtRest = keepInputMounted && mobileEditor.matches && keepEditing && focusBeforeOpen === input;
        editor.classList.toggle('is-opening-with-keyboard', revealAtRest);
        editor.classList.remove('is-open', 'is-closing');
        card.style.removeProperty('transform');
        card.style.removeProperty('--composer-editor-slide-distance');
        // 复用挂载的输入框时，只切换 dialog 布局和底部占位。
        previewWrap = inputWrap.cloneNode(true);
        previewWrap.classList.add('composer-editor-preview');
        previewWrap.inert = true;
        previewWrap.setAttribute('aria-hidden', 'true');
        previewWrap.querySelectorAll('[id]').forEach(node => node.removeAttribute('id'));
        previewInput = previewWrap.querySelector('textarea');
        previewInput.style.height = collapsedHeight;
        previewInput.removeAttribute('name');
        previewInput.value = input.value;
        collapsedPlaceholder = input.placeholder;
        input.placeholder = label('composer.placeholder', 'Write or paste a long message here…');
        syncEnterKeyHint();
        if (keepInputMounted) {
            // CSS 在 dialog 打开前隐藏预览；[open] 生效时与原输入区同步交换占位。
            editor.before(previewWrap);
            editor.setAttribute('role', 'dialog');
        } else {
            inputWrap.before(previewWrap);
            editorRow.append(inputWrap);
        }
        syncEditorBounds();

        const hadAutofocus = input.hasAttribute('autofocus');
        if (keepEditing) input.setAttribute('autofocus', '');
        else {
            input.removeAttribute('autofocus');
            // showModal 自带焦点步骤；让 dialog 接住焦点，不触发手机输入法。
            editor.setAttribute('autofocus', '');
        }
        editor.showModal();
        syncFrozenBackgroundViewport();
        editor.removeAttribute('autofocus');
        if (hadAutofocus) input.setAttribute('autofocus', '');
        else input.removeAttribute('autofocus');
        if (!keepEditing) editor.focus({ preventScroll: true });
        textGeometryObserver.observe(previewInput);
        syncEditorState();
        previewInput.scrollTop = collapsedScrollTop;
        document.querySelectorAll('body > .message-toast-wrapper').forEach(toast => editor.append(toast));
        historyCleanup = registerHistory(() => close({ restoreFocus: false }));

        // 键盘可能同时弹出；入场位移使用一次测得的像素距离，避免百分比随面板高度逐帧变化。
        if (!revealAtRest) card.style.setProperty('--composer-editor-slide-distance', `${card.offsetHeight}px`);
        void card.offsetHeight;
        openingFrame = requestAnimationFrame(() => {
            openingFrame = null;
            editor.classList.remove('is-preparing');
            editor.classList.add('is-open');
        });
        const focusEditor = () => {
            if (!editor.open || closing || !shouldKeepEditingFocus()) return;
            input.focus({ preventScroll: true });
            input.setSelectionRange(...selection);
            input.scrollTop = editorScrollTop;
        };
        if (keepEditing && !keepInputMounted) {
            focusTimer = setTimeout(focusEditor, 60);
        } else {
            if (!keepInputMounted) input.setSelectionRange(...selection);
            input.scrollTop = editorScrollTop;
        }
    }

    function syncEditorState() {
        if (disposed) return;
        editorCounter.textContent = counter.textContent;
        editorCounter.classList.toggle('over-limit', counter.classList.contains('over-limit'));
        editorSend.disabled = sendButton.disabled;
        const hasText = input.value.length > 0;
        editorActions.classList.toggle('is-visible', hasText);
        editorActions.inert = !hasText;
        if (editorSend.innerHTML !== sendButton.innerHTML) editorSend.innerHTML = sendButton.innerHTML;
        if (!previewInput) return;
        if (previewInput.value !== input.value) previewInput.value = input.value;
        previewInput.classList.toggle('slash-highlight-active', input.classList.contains('slash-highlight-active'));
        const previewHighlight = previewWrap.querySelector('.message-input-highlight');
        if (highlight && previewHighlight) {
            previewHighlight.innerHTML = highlight.innerHTML;
            previewHighlight.className = highlight.className;
        }
        if (previewHighlight) previewHighlight.scrollTop = previewInput.scrollTop;
    }

    function resetCopyFeedback() {
        copyRequest += 1;
        clearTimeout(copyFeedbackTimer);
        copyButton.innerHTML = COPY_ICON;
        copyButton.classList.remove('is-copied');
        labelButton(copyButton, label('composer.copy', 'Copy text'));
    }

    const swipe = attachEditorSwipe(editor.querySelector('.composer-editor-drag'), card, () => close({ restoreFocus: false }));

    if (keepInputMounted) {
        const keepEditingFocus = event => {
            if (document.activeElement !== input || !event.cancelable) return;
            if (event.target === editor || event.target.closest('button, .composer-editor-drag')) event.preventDefault();
        };
        listen(expandButton, 'pointerdown', keepEditingFocus);
        listen(editor, 'pointerdown', keepEditingFocus);
    }
    listen(expandButton, 'click', open);
    listen(closeButton, 'click', () => close());
    listen(copyButton, 'click', async () => {
        if (!input.value || closing) return;
        const request = ++copyRequest;
        try {
            await copyText(input.value);
            if (request !== copyRequest || !editor.open || closing) return;
            copyButton.innerHTML = COPIED_ICON;
            copyButton.classList.add('is-copied');
            labelButton(copyButton, label('status.copied', 'Copied'));
            clearTimeout(copyFeedbackTimer);
            copyFeedbackTimer = setTimeout(resetCopyFeedback, 1500);
        } catch (error) {
            if (request === copyRequest && editor.open && !closing) onCopyError?.(error);
        }
    });
    listen(clearButton, 'click', () => {
        if (!input.value || closing) return;
        resetCopyFeedback();
        input.value = '';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus({ preventScroll: true });
    });
    listen(editorSend, 'click', () => sendButton.click());
    listen(editor, 'keydown', event => {
        if (!editor.open || event.isComposing || event.keyCode === 229 || closing) return;
        if (event.key !== 'Enter' || (!event.ctrlKey && !event.metaKey)) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat && !sendButton.disabled) sendButton.click();
    });
    listen(input, 'input', () => queueMicrotask(syncEditorState));
    listen(input, 'blur', () => queueMicrotask(() => {
        if (!disposed) syncEnterKeyHint();
    }));
    // 主输入框增高动画完成后再刷新它的滚动状态。
    listen(outer, 'transitionend', event => {
        if (event.propertyName === 'height' && event.target === input) resizeComposerInput(input);
    });
    listen(card, 'transitionend', event => {
        if (closing && event.target === card && event.propertyName === 'transform') finishPendingClose?.();
    });
    listen(editor, 'cancel', event => { event.preventDefault(); close(); });
    listen(editor, 'click', event => {
        if (event.target !== editor) return;
        close();
    });
    // Escape 优先关闭输入区菜单，下一次再退出编辑器。
    listen(outer, 'keydown', event => {
        if (event.key !== 'Escape' || event.isComposing) return;
        if ([uploadMenu, toolsMenu, ...modelMenus].some(menu => menu?.classList.contains('visible'))) {
            event.preventDefault();
            event.stopPropagation();
            closeMenus();
        }
    });
    let chatAreaWidth = -1;
    const syncHorizontalBounds = deferDuringLayoutShift(syncEditorBounds);
    const boundsObserver = new ResizeObserver(([entry]) => {
        const width = entry?.contentRect.width || 0;
        // 键盘只压缩高度时，和主聊天区一样交给 CSS；不逐帧读取整个聊天区再写样式。
        if (Math.abs(width - chatAreaWidth) < 0.5) return;
        chatAreaWidth = width;
        syncHorizontalBounds();
    });
    boundsObserver.observe(chatArea);
    // 原生滚动条占据 textarea 宽度，高亮层和正文羽化跟随实际文本宽度。
    const textWidths = new WeakMap();
    const textGeometryObserver = new ResizeObserver(entries => {
        for (const { target, contentRect } of entries) {
            if (textWidths.get(target) === contentRect.width) continue;
            textWidths.set(target, contentRect.width);
            const wrap = target.closest('.message-input-wrap');
            const width = `${target.clientWidth}px`;
            if (wrap?.style.getPropertyValue('--composer-text-width') !== width) wrap?.style.setProperty('--composer-text-width', width);
        }
    });
    textGeometryObserver.observe(input);
    listen(window, 'resize', syncEditorBounds);
    if (window.visualViewport) {
        for (const event of ['resize', 'scroll']) {
            listen(window.visualViewport, event, syncFrozenBackgroundViewport, { passive: true });
        }
    }
    const editorObserver = new MutationObserver(syncEditorState);
    editorObserver.observe(counter, { attributes: true, childList: true, characterData: true, subtree: true });
    editorObserver.observe(sendButton, { attributes: true, childList: true, subtree: true });
    if (highlight) editorObserver.observe(highlight, { attributes: true, childList: true, characterData: true, subtree: true });
    refreshLabels();
    const unsubscribe = onAfterLanguageApplied(refreshLabels);
    const stopInputLayoutObservation = observeTextareaLayout(input, () => resizeComposerInput(input));
    return {
        close,
        isOpen: () => editor.open,
        destroy() {
            if (disposed) return;
            stopInputLayoutObservation();
            close({ restoreFocus: false, immediate: true });
            closeMenus();
            disposed = true;
            if (openingFrame !== null) cancelAnimationFrame(openingFrame);
            clearTimeout(focusTimer);
            clearTimeout(closeTimer);
            listeners.abort();
            editorObserver.disconnect();
            boundsObserver.disconnect();
            textGeometryObserver.disconnect();
            swipe.destroy();
            resetCopyFeedback();
            disposeComposerInputLayout(input);
            unsubscribe?.();
            if (keepInputMounted) editor.before(inputWrap);
            editor.remove();
            expandButton.remove();
            inputWrap.style.removeProperty('--composer-text-width');
        }
    };
}
