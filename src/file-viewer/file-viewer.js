import { wakeLayoutPanel, sleepLayoutPanel } from '../layout/main-layout-shift.js';
import { installCjkFriendlyEmphasis } from '../mathrender/markdown-cjk-emphasis.js';
import { parseMarkdownWithInlineMath, protectMarkdownMathPlaceholders } from '../mathrender/markdown-math-protection.js';
import { preserveChatPositionDuringLayout } from '../scroll/chat-bottom-pin.js';
import { openSideloading, closeSideloading, isSideloadingPendingOpen } from '../sideloading/sideloading-controller.js';
import { buildDownloadFilename, downloadBlob, downloadTextFile } from '../sideloading/sideloading-download.js';
import { createSideloadingHeader, showSideloadingCopySuccess } from '../sideloading/sideloading-header.js';
import {
    detectViewerType,
    formatFileContentForViewer,
    getFileViewerImageSource,
    getFileViewerTypeLabel,
    isFileViewerDocument
} from './file-viewer-format.js';
import { clearFileViewerLineNumbers, setFileViewerLineNumbers } from './file-viewer-code.js';
import {
    createFileViewerLoadingController,
    hydrateFileViewerImages,
    waitForFileViewerImage
} from './file-viewer-loading.js';

import { supportsOriginalPreview, renderOriginalPreview } from './original-preview.js';
import './file-viewer.css';

const FILE_VIEWER_STATE_ICONS = {
    error: '<svg viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="12" y1="12" x2="12" y2="15"></line><line x1="12" y1="18" x2="12.01" y2="18"></line></svg>',
    empty: '<svg viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="9" y1="15" x2="15" y2="15"></line></svg>',
    retry: '<svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="23 4 23 10 17 10"></polyline><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path></svg>'
};
const ORIGINAL_FALLBACK_MESSAGES = {
    unavailable: 'fileManagement.originalPreviewUnavailable',
    failed: 'fileManagement.originalPreviewFailed'
};

export function createFileViewer({
    data,
    getCurrentChatId,
    getToastMessage,
    showToast,
    mathRenderer,
    normalizeMarkdownForRendering,
    ensurePlaintextHighlightLanguage,
    buildCopyTextFromContent,
    clearTextSelection,
    showImageModal,
    loadScript,
    onOpen,
    onHide
}) {
    let fileViewerNavigationParts = [];
    let fileViewerNavigationIndex = -1;
    let fileViewerActivePart = null;
    let fileViewerAnchorCard = null;
    let fileViewerDownload = null;
    let originalPreviewText = null;
    let loadedTheme = '';
    let removeFileViewerLinkHandler = null;
    let closeAfterOpen = false;
    const fileViewerLoading = createFileViewerLoadingController();
    const boundButtons = new WeakSet();

    function ensureFileViewerHeader() {
        const host = document.getElementById('file-viewer-header-host');
        if (!host) return;
        const header = createSideloadingHeader({
            titleId: 'file-viewer-filename',
            typeId: 'file-viewer-type',
            actions: [
                {
                    type: 'group',
                    className: 'sideloading-pager',
                    actions: [
                        { id: 'file-viewer-prev', icon: 'prev', i18nKey: 'common.previous', title: 'Previous' },
                        { id: 'file-viewer-next', icon: 'next', i18nKey: 'common.next', title: 'Next' }
                    ]
                },
                { type: 'divider' },
                { id: 'file-viewer-copy', icon: 'copy', i18nKey: 'common.copy', title: 'Copy' },
                { id: 'file-viewer-download', icon: 'download', i18nKey: 'common.download', title: 'Download' },
                { id: 'file-viewer-close', icon: 'close', i18nKey: 'common.close', title: 'Close', placement: 'trailing' }
            ]
        });
        host.replaceWith(header.header);
    }

    function collectFileViewerNavigationParts() {
        return Array.from(document.querySelectorAll('#chat-container .file-chip-display'))
            .map(card => card.__fileViewerPart)
            .filter(Boolean);
    }

    function findFileViewerCard(part) {
        return Array.from(document.querySelectorAll('#chat-container .file-chip-display'))
            .find(card => card.__fileViewerPart === part) || null;
    }

    function getFileViewerAnchorCard() {
        let anchorCard = fileViewerAnchorCard;
        if (!anchorCard?.isConnected) {
            anchorCard = findFileViewerCard(fileViewerActivePart);
            fileViewerAnchorCard = anchorCard;
        }
        return anchorCard;
    }

    function preserveFileViewerAnchorDuringLayout() {
        const anchorCard = getFileViewerAnchorCard();
        if (!anchorCard) return false;
        const host = document.querySelector('.app-container') || document.body;
        return preserveChatPositionDuringLayout(host, anchorCard);
    }

    function syncFileViewerNavigation(part) {
        fileViewerNavigationParts = collectFileViewerNavigationParts();
        fileViewerNavigationIndex = fileViewerNavigationParts.indexOf(part);

        const previousButton = document.getElementById('file-viewer-prev');
        const nextButton = document.getElementById('file-viewer-next');
        if (previousButton) previousButton.disabled = fileViewerNavigationIndex <= 0;
        if (nextButton) {
            nextButton.disabled = fileViewerNavigationIndex < 0 || fileViewerNavigationIndex >= fileViewerNavigationParts.length - 1;
        }
    }

    async function openSentAttachmentInFileViewer(part, anchorCard = null) {
        if (!part) return;
        return showFileViewer(part, anchorCard || findFileViewerCard(part));
    }

    async function navigateFileViewer(direction) {
        const nextIndex = fileViewerNavigationIndex + direction;
        if (nextIndex < 0 || nextIndex >= fileViewerNavigationParts.length) return;
        const nextPart = fileViewerNavigationParts[nextIndex];
        await openSentAttachmentInFileViewer(nextPart, findFileViewerCard(nextPart));
    }

    function getFileViewerTextDownloadFilename(filename, text) {
        // Text-mode files hold their raw source, so they keep their own name.
        if (!isFileViewerDocument(filename)) return buildDownloadFilename(filename);
        const baseName = String(filename || '').replace(/\.[^.]+$/, '') || 'file';
        return buildDownloadFilename(baseName, /^\s*<DocumentContext\b/.test(text) ? 'xml' : 'md');
    }

    function setFileViewerDownload(filename, content, part) {
        const text = typeof content === 'string' && content.trim() ? content : '';
        const blob = data.getOriginal(part);
        fileViewerDownload = text || blob
            ? {
                blob,
                filename: buildDownloadFilename(filename || 'file'),
                text,
                textFilename: getFileViewerTextDownloadFilename(filename, text)
            }
            : null;
        const button = document.getElementById('file-viewer-download');
        if (button) button.disabled = !fileViewerDownload || fileViewerLoading.isLoading;
    }

    function unregisterFileViewerLinkHandler() {
        if (typeof removeFileViewerLinkHandler === 'function') {
            removeFileViewerLinkHandler();
            removeFileViewerLinkHandler = null;
        }
    }

    function normalizeFileViewerAnchorTarget(rawHref) {
        if (!rawHref) return null;
        let href = rawHref.trim();
        if (!href) return null;

        if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href) || href.startsWith('//')) {
            return null;
        }

        if (href.startsWith('#')) {
            href = href.slice(1);
        }

        if (!href || href.includes('/')) {
            return null;
        }

        try {
            return decodeURIComponent(href);
        } catch (_) {
            return href;
        }
    }

    function registerFileViewerLinkHandler(container) {
        unregisterFileViewerLinkHandler();
        if (!container) return;

        const handler = (event) => {
            const anchor = event.target.closest('a');
            if (!anchor) return;
            const href = anchor.getAttribute('href');
            const targetId = normalizeFileViewerAnchorTarget(href);
            if (!targetId) return;
            event.preventDefault();

            const escapedId = (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(targetId) : targetId.replace(/"/g, '\\"');
            const selector = `[id="${escapedId}"], a[name="${escapedId}"]`;
            const target = container.querySelector(selector);
            if (target) {
                target.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
        };

        container.addEventListener('click', handler);
        removeFileViewerLinkHandler = () => container.removeEventListener('click', handler);
    }

    function getFileViewerDom() {
        const viewer = document.getElementById('file-viewer');
        return {
            viewer,
            filename: document.getElementById('file-viewer-filename'),
            host: document.querySelector('.app-container') || document.body,
            overlay: document.getElementById('file-viewer-overlay'),
            content: viewer?.querySelector('.file-viewer-content') || null,
            codeContainer: document.getElementById('file-viewer-code-container'),
            textContainer: document.getElementById('file-viewer-text-container'),
            codeElement: document.getElementById('file-viewer-code'),
            loader: viewer?.querySelector('.file-viewer-loader'),
            copyButton: document.getElementById('file-viewer-copy'),
            downloadButton: document.getElementById('file-viewer-download')
        };
    }

    function resetFileViewerScroll(dom = getFileViewerDom()) {
        [dom.viewer, dom.content, dom.codeContainer, dom.textContainer].forEach(element => {
            if (!element) return;
            element.scrollTop = 0;
            element.scrollLeft = 0;
        });
    }

    function clearFileViewerContent(dom = getFileViewerDom()) {
        originalPreviewText = null;
        dom.content?.querySelector(':scope > .file-viewer-original-notice')?.remove();
        if (dom.codeContainer) {
            dom.codeContainer.style.display = 'none';
            clearFileViewerLineNumbers(dom.codeContainer);
        }
        if (dom.textContainer) {
            dom.textContainer.classList.remove('has-original-preview', 'is-rich-text');
            dom.textContainer.style.display = 'none';
            dom.textContainer.style.textAlign = '';
            dom.textContainer.replaceChildren();
        }
        if (dom.codeElement) {
            dom.codeElement.textContent = '';
            dom.codeElement.className = 'hljs';
            dom.codeElement.removeAttribute('data-highlighted');
        }
    }

    function showFileViewerError(dom, message) {
        clearFileViewerContent(dom);
        if (!fileViewerDownload?.blob) fileViewerDownload = null;
        const error = createFileViewerState('error', message, FILE_VIEWER_STATE_ICONS.error);
        error.setAttribute('role', 'alert');
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'file-viewer-retry';
        retry.innerHTML = FILE_VIEWER_STATE_ICONS.retry;
        const label = document.createElement('span');
        label.textContent = getToastMessage('common.retry');
        retry.append(label);
        const part = fileViewerActivePart;
        retry.addEventListener('click', () => openSentAttachmentInFileViewer(part, fileViewerAnchorCard));
        error.append(retry);
        dom.textContainer.style.display = 'block';
        dom.textContainer.append(error);
    }

    // Shared layout for full-panel states (error, empty file).
    function createFileViewerState(kind, message, icon) {
        const state = document.createElement('div');
        state.className = `file-viewer-state file-viewer-${kind}`;
        const badge = document.createElement('span');
        badge.className = 'file-viewer-state-icon';
        badge.setAttribute('aria-hidden', 'true');
        badge.innerHTML = icon;
        const description = document.createElement('p');
        description.className = 'file-viewer-state-message';
        description.textContent = message;
        state.append(badge, description);
        return state;
    }

    function showFileViewerNotice(dom, message) {
        dom.textContainer.style.display = 'block';
        dom.textContainer.append(createFileViewerState('notice', message, FILE_VIEWER_STATE_ICONS.empty));
    }

    // Sits above both the code and the text container, so every fallback type shows it.
    function showOriginalFallbackNotice(dom, reason) {
        if (!dom.content) return;
        const notice = document.createElement('div');
        notice.className = 'file-viewer-original-notice';
        notice.setAttribute('role', 'note');
        notice.textContent = getToastMessage(ORIGINAL_FALLBACK_MESSAGES[reason] || ORIGINAL_FALLBACK_MESSAGES.unavailable);
        dom.content.prepend(notice);
    }

    async function tryShowOriginalPreview(dom, filename, request) {
        const blob = fileViewerDownload?.blob;
        if (!blob) return 'unavailable';
        dom.textContainer.style.display = 'block';
        try {
            const rendered = await request.wait(renderOriginalPreview({
                blob, filename, container: dom.textContainer, signal: request.signal, loadScript,
                assetsTimeoutMs: () => request.remaining()
            }));
            originalPreviewText = Promise.resolve(rendered.text).catch(() => '');
            const frame = dom.textContainer.querySelector('iframe');
            frame.contentDocument.addEventListener('keydown', event => {
                if (event.key === 'Escape') requestFileViewerCloseFromUser();
            }, { signal: request.signal });
            return '';
        } catch (error) {
            if (!request.active) throw error;
            console.warn('Original preview failed, showing extracted content:', error?.message || error);
            clearFileViewerContent(dom);
            return 'failed';
        }
    }

    // Image files render inside the panel so the open panel and its route stay consistent.
    function renderFileViewerImage(dom, filename, source) {
        const image = document.createElement('img');
        image.className = 'file-viewer-image';
        image.alt = filename;
        image.decoding = 'async';
        image.src = source;
        image.addEventListener('click', () => showImageModal(source, filename, source));
        dom.textContainer.style.display = 'block';
        dom.textContainer.style.textAlign = 'center';
        dom.textContainer.append(image);
        return image;
    }

    async function showFileViewer(meta, anchorCard) {
        const filename = meta.filename || '';
        let content = meta.content;
        const dom = getFileViewerDom();
        const {
            viewer: viewerModal,
            host,
            overlay: viewerOverlay,
            codeContainer,
            textContainer,
            codeElement
        } = dom;
        if (!viewerModal || !viewerOverlay || !codeContainer || !textContainer || !codeElement) return;

        wakeLayoutPanel(viewerModal);

        // 每次打开时先清空和隐藏
        clearFileViewerContent(dom);
        resetFileViewerScroll(dom);
        dom.filename.textContent = filename;
        const fileViewerType = document.getElementById('file-viewer-type');
        if (fileViewerType) fileViewerType.textContent = getFileViewerTypeLabel(filename);
        fileViewerActivePart = meta;
        fileViewerAnchorCard = anchorCard?.isConnected ? anchorCard : findFileViewerCard(fileViewerActivePart);
        syncFileViewerNavigation(fileViewerActivePart);
        unregisterFileViewerLinkHandler();
        closeAfterOpen = false;
        loadedTheme = getFileViewerTheme();

        const request = fileViewerLoading.begin(dom);
        const previewChatId = getCurrentChatId();
        dom.loader?.setAttribute('aria-label', getToastMessage('common.loading'));
        setFileViewerDownload(filename, '', fileViewerActivePart);
        const wasDrawerOpen = viewerModal.classList.contains('is-open');
        if (!wasDrawerOpen) preserveFileViewerAnchorDuringLayout();
        viewerOverlay.classList.add('visible');
        const opened = new Promise((resolve, reject) => {
            openSideloading({
                drawer: viewerModal,
                host,
                getChatAnchor: getFileViewerAnchorCard,
                animated: !wasDrawerOpen,
                requestClose: ({ mode = 'slide', animated = true } = {}) => new Promise(settled => {
                    hideFileViewerUI({ transitionMode: mode, onSettled: settled, animated });
                }),
                onOpen: () => {
                    if (!request.active) {
                        if (!fileViewerLoading.hasActive) hideFileViewerUI({ animated: false });
                        return;
                    }
                    request.markVisible();
                    onOpen();
                    if (closeAfterOpen) {
                        closeAfterOpen = false;
                        // The controller clears its pending swap right after onOpen returns.
                        queueMicrotask(requestFileViewerCloseFromUser);
                    }
                },
                onSettled: resolve
            }).catch(reject);
        });

        let loadFailed = false;
        let copyDisabled = false;
        try {
            // Let the panel finish opening before recovery, parsing and layout work.
            await request.wait(opened);
            await request.afterPaint();
            let originalFallback = '';
            if (supportsOriginalPreview(filename)) {
                originalFallback = await tryShowOriginalPreview(dom, filename, request);
                if (!originalFallback) return;
            }
            content = String(content || '');

            const extension = filename?.split('.').pop()?.toLowerCase();
            const isPdf = extension === 'pdf';
            const isEmptyContent = !(content || '').trim();
            const isScanPdf = isPdf && meta?.allowEmpty === true && isEmptyContent;
            if (isScanPdf) {
                content = getToastMessage('fileManagement.pdfScanVersion');
            }
            setFileViewerDownload(filename, isEmptyContent ? '' : content, fileViewerActivePart);
            let viewerType = 'empty';
            if (!isEmptyContent || isScanPdf) {
                content = formatFileContentForViewer(filename, content);
                viewerType = detectViewerType(filename, content);
            }
            await request.afterPaint();

            switch (viewerType) {
                case 'empty':
                    showFileViewerNotice(dom, getToastMessage('fileManagement.fileEmpty'));
                    copyDisabled = true;
                    break;

                case 'image':
                    await waitForFileViewerImage(
                        renderFileViewerImage(dom, filename, getFileViewerImageSource(filename, content)),
                        request.signal,
                        request.remaining()
                    );
                    copyDisabled = true;
                    break;

                case 'code':
                    codeContainer.style.display = 'grid';
                    codeElement.textContent = content;
                    setFileViewerLineNumbers(codeContainer, content);
                    await request.afterPaint();
                    try {
                        ensurePlaintextHighlightLanguage();
                        window.hljs.highlightElement(codeElement);
                    } catch (error) {
                        console.error(`${getToastMessage('console.codeHighlightFailed')}:`, error);
                    }
                    break;

                case 'rich_text':
                default:
                    textContainer.style.display = 'block';
                    textContainer.style.textAlign = 'left';
                    // Rendered HTML lays out its own lines; the plain-text
                    // fallback in the catch below drops this class again.
                    textContainer.classList.add('is-rich-text');
                    try {
                        let htmlToRender = content;
                        // Comparison operators inside formulas must not switch the preview to raw HTML.
                        let formatProbe = content;
                        if (content.includes('<') && /\$|\\[([]/.test(content)) {
                            const { text } = protectMarkdownMathPlaceholders(content);
                            formatProbe = text.replace(/(`+)[^\n]*?\1/g, '');
                        }
                        const looksLikeHtml = /<\/?[a-z][\s\S]*>/i.test(formatProbe);
                        if (!looksLikeHtml) {
                            installCjkFriendlyEmphasis(window.marked);
                            const normalizedMarkdown = normalizeMarkdownForRendering(content);
                            const mathProtection = protectMarkdownMathPlaceholders(normalizedMarkdown, {
                                normalizeMath: value => mathRenderer.normalizeDelimited(value)
                            });
                            htmlToRender = mathProtection.restore(
                                parseMarkdownWithInlineMath(window.marked, mathProtection.text, { breaks: true }),
                                { escapeHtml: true }
                            );
                        }

                        const sanitizedHtml = window.DOMPurify.sanitize(htmlToRender, {
                            ADD_TAGS: ['img', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'div', 'p', 'h1', 'h2', 'h3', 'ul', 'ol', 'li', 'strong', 'em', 'br', 'pre', 'code'],
                            ADD_ATTR: ['class', 'style', 'src', 'alt', 'data-cid']
                        });

                        const tempContainer = document.createElement('div');
                        tempContainer.innerHTML = sanitizedHtml;
                        tempContainer.querySelectorAll('img').forEach(img => {
                            const src = img.getAttribute('src') || '';
                            if (src.startsWith('cid:')) {
                                img.setAttribute('data-cid', src.slice(4));
                                img.setAttribute('src', '');
                                img.classList.add('cid-image-placeholder');
                            }
                        });
                        textContainer.innerHTML = tempContainer.innerHTML;

                        // 使用数组避免在迭代时修改DOM导致的问题
                        const tables = Array.from(textContainer.querySelectorAll('table'));
                        tables.forEach(table => {
                            if (table.parentNode && !table.parentNode.classList.contains('table-wrapper')) {
                                const wrapper = document.createElement('div');
                                wrapper.className = 'table-wrapper';
                                table.parentNode.insertBefore(wrapper, table);
                                wrapper.appendChild(table);
                            }
                        });
                        await request.afterPaint();
                        mathRenderer.renderElement(textContainer, true);
                        // First-screen images are part of the initial load; later
                        // images load silently after the reveal.
                        const images = hydrateFileViewerImages(textContainer, {
                            signal: request.signal,
                            resolveCid: (hash, signal) => data.resolveCid(hash, signal, previewChatId),
                            deadlineMs: request.remaining()
                        });
                        await request.wait(images.ready);
                        if (!request.active) return;
                        registerFileViewerLinkHandler(textContainer);
                    } catch (error) {
                        if (!request.active) return;
                        console.error(`${getToastMessage('console.richTextRenderFailed')}:`, error);
                        textContainer.classList.remove('is-rich-text');
                        textContainer.textContent = content;
                        unregisterFileViewerLinkHandler();
                    }
                    break;
            }
            if (originalFallback && request.active) showOriginalFallbackNotice(dom, originalFallback);

        } catch (error) {
            if (!request.active) return;
            console.warn('File viewer loading failed:', error);
            loadFailed = true;
            showFileViewerError(dom, getToastMessage(error?.code === 'file_viewer_images_unavailable'
                ? 'console.imageLoadFailed'
                : 'console.readFileFailed'));
        } finally {
            if (request.active) {
                try {
                    await request.afterPaint();
                    if (await request.finish()) {
                        resetFileViewerScroll(dom);
                        if (dom.copyButton) dom.copyButton.disabled = loadFailed || copyDisabled;
                        if (dom.downloadButton) dom.downloadButton.disabled = !fileViewerDownload;
                    }
                } catch (_) { /* Closing or switching files cancels the pending reveal. */ }
            }
        }
    }

    function hideFileViewerUI({
        transitionMode = 'slide',
        onSettled,
        animated = true
    } = {}) {
        onHide();
        clearTextSelection();
        closeAfterOpen = false;
        const dom = getFileViewerDom();
        const { viewer: viewerModal, overlay: viewerOverlay, host } = dom;
        const wasLoading = fileViewerLoading.isLoading;
        fileViewerLoading.cancel();
        if (wasLoading) clearFileViewerContent(dom);
        if (!viewerModal || !viewerOverlay) {
            onSettled?.();
            return;
        }
        unregisterFileViewerLinkHandler();
        preserveFileViewerAnchorDuringLayout();
        const resetViewerContent = () => {
            resetFileViewerScroll(dom);
            clearFileViewerContent(dom);
            fileViewerDownload = null;
            fileViewerNavigationParts = [];
            fileViewerActivePart = null;
            fileViewerAnchorCard = null;
        };

        closeSideloading({
            drawer: viewerModal,
            host,
            animated,
            mode: transitionMode,
            onSettled: () => {
                viewerOverlay.classList.remove('visible');
                wakeLayoutPanel(viewerModal);
                resetViewerContent();
                sleepLayoutPanel(viewerModal);
                onSettled?.();
            }
        });
    }

    function closeFileViewerIfOpen() {
        if (document.getElementById('file-viewer-overlay')?.classList.contains('visible')) {
            requestFileViewerCloseFromUser();
            return true;
        }
        return false;
    }

    function requestFileViewerCloseFromUser() {
        const viewer = document.getElementById('file-viewer');
        if (viewer && fileViewerLoading.hasActive && isSideloadingPendingOpen(viewer)) {
            closeAfterOpen = true;
            return;
        }
        closeAfterOpen = false;
        hideFileViewerUI();
    }

    function getFileViewerTheme() {
        return document.documentElement.getAttribute('data-theme') || 'light';
    }

    function reloadFileViewerForTheme() {
        const theme = getFileViewerTheme();
        if (theme === loadedTheme) return;
        loadedTheme = theme;
        const part = fileViewerActivePart;
        if (!part || !document.getElementById('file-viewer-overlay')?.classList.contains('visible')) return;
        if (!supportsOriginalPreview(part.filename || '')) return;
        if (originalPreviewText === null && !fileViewerLoading.isLoading) return;
        openSentAttachmentInFileViewer(part, fileViewerAnchorCard).catch(error => {
            console.warn('File viewer theme reload failed:', error?.message || error);
        });
    }

    function bindButton(button, listener) {
        if (!button || boundButtons.has(button)) return;
        boundButtons.add(button);
        button.addEventListener('click', listener);
    }

    function bindControls() {
        const fileViewerPreviousButton = document.getElementById('file-viewer-prev');
        const fileViewerNextButton = document.getElementById('file-viewer-next');
        const fileViewerCloseButton = document.getElementById('file-viewer-close');
        if (fileViewerPreviousButton) {
            bindButton(fileViewerPreviousButton, () => navigateFileViewer(-1));
        }
        if (fileViewerNextButton) {
            bindButton(fileViewerNextButton, () => navigateFileViewer(1));
        }
        if (fileViewerCloseButton) {
            bindButton(fileViewerCloseButton, () => {
                requestFileViewerCloseFromUser();
            });
        }

        const fileViewerDownloadButton = document.getElementById('file-viewer-download');
        bindButton(fileViewerDownloadButton, async () => {
            const target = fileViewerDownload;
            if (!target) return;
            fileViewerDownloadButton.disabled = true;
            try {
                const originalBlob = target.blob;
                if (originalBlob) {
                    await downloadBlob(originalBlob, target.filename);
                } else if (target.text) {
                    await downloadTextFile(await data.embedCidImages(target.text, getCurrentChatId()), target.textFilename);
                } else {
                    throw new Error('file_viewer_download_unavailable');
                }
                showToast(getToastMessage('toast.fileDownloaded'), 'success');
            } catch (error) {
                console.warn('File viewer download failed:', error?.message || error);
                showToast(getToastMessage('toast.downloadFailed'), 'error');
            } finally {
                fileViewerDownloadButton.disabled = !fileViewerDownload || fileViewerLoading.isLoading;
            }
        });

        bindButton(document.getElementById('file-viewer-copy'), function () {
            const textContainer = document.getElementById('file-viewer-text-container');
            const codeContainer = document.getElementById('file-viewer-code-container');
            let textToCopy = '';

            if (originalPreviewText !== null) {
                // PDF text may still be extracting in the background.
                textToCopy = originalPreviewText;
            } else if (textContainer && textContainer.style.display !== 'none') {
                textToCopy = buildCopyTextFromContent(textContainer);
            } else if (codeContainer && codeContainer.style.display !== 'none' && document.getElementById('file-viewer-code')) {
                textToCopy = document.getElementById('file-viewer-code').textContent || '';
            }

            Promise.resolve(textToCopy).then(text => navigator.clipboard.writeText(text || '')).then(() => {
                showSideloadingCopySuccess(document.getElementById('file-viewer-copy'), {
                    copiedLabel: getToastMessage('status.copied'),
                    getCopyLabel: () => getToastMessage('common.copy')
                });
            }).catch(() => { });
        });

    }

    return {
        initialize() {
            ensureFileViewerHeader();
            bindControls();
        },
        open: openSentAttachmentInFileViewer,
        hide: hideFileViewerUI,
        isOpen: () => !!document.getElementById('file-viewer-overlay')?.classList.contains('visible'),
        requestClose: requestFileViewerCloseFromUser,
        closeIfOpen: closeFileViewerIfOpen,
        reloadForTheme: reloadFileViewerForTheme
    };
}
