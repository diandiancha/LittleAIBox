function isPanelPageVisible(page) {
    return page.classList.contains('active') && page.closest('.modal-overlay').classList.contains('visible');
}

const views = new WeakMap();

// 只管理下拉菜单展示；选项点击仍由主应用原有的主题保存入口处理。
export function syncThemeDropdown(root) {
    const selector = root.querySelector('#theme-preset-selector');
    if (!selector) return;
    const options = [...selector.querySelectorAll('.theme-preset-btn')];
    const selected = options.find(option => option.classList.contains('active'))
        || options.find(option => option.dataset.theme === 'system');
    const trigger = selector.querySelector('.theme-preset-trigger');
    const label = trigger.querySelector('.theme-option-label');
    const selectedLabel = selected.querySelector('.theme-option-label');
    if (label.dataset.i18nKey !== selectedLabel.dataset.i18nKey) label.dataset.i18nKey = selectedLabel.dataset.i18nKey;
    if (label.textContent !== selectedLabel.textContent) label.textContent = selectedLabel.textContent;
    const preview = trigger.querySelector('.theme-preview');
    const previewClass = `theme-preview ${selected.dataset.theme}`;
    if (preview.className !== previewClass) preview.className = previewClass;
    const disabled = options.every(option => option.disabled);
    if (trigger.disabled !== disabled) trigger.disabled = disabled;
    for (const option of options) {
        const selectedValue = String(option === selected);
        if (option.getAttribute('aria-selected') !== selectedValue) option.setAttribute('aria-selected', selectedValue);
    }
    if (trigger.disabled) views.get(root)?.close();
}

export function initializeThemeDropdown(root) {
    if (views.has(root)) return;
    const selector = root.querySelector('#theme-preset-selector');
    if (!selector) return;
    const trigger = selector.querySelector('.theme-preset-trigger');
    const menu = selector.querySelector('.theme-preset-menu');
    const options = [...menu.querySelectorAll('.theme-preset-btn')];
    const page = selector.closest('.settings-page');
    const modal = selector.closest('#settings-modal');
    const overlay = selector.closest('.modal-overlay');
    let expanded = false;
    let closeTimer;

    function finishClose() {
        clearTimeout(closeTimer);
        closeTimer = undefined;
        if (expanded) return;
        menu.hidden = true;
    }

    function close(restoreFocus = false, immediate = false) {
        if (!expanded) { if (immediate) finishClose(); return; }
        expanded = false;
        trigger.setAttribute('aria-expanded', 'false');
        menu.classList.remove('visible');
        if (restoreFocus && !trigger.disabled) trigger.focus();
        // 退场立即停用选项，动画结束后再隐藏；快速再次展开不会被旧计时器收起。
        menu.inert = true;
        menu.setAttribute('aria-hidden', 'true');
        if (immediate || matchMedia('(prefers-reduced-motion: reduce)').matches) finishClose();
        else closeTimer = setTimeout(finishClose, 240);
    }

    function open(last = false) {
        if (trigger.disabled) return;
        clearTimeout(closeTimer);
        closeTimer = undefined;
        expanded = true;
        const wasHidden = menu.hidden;
        menu.hidden = false;
        menu.inert = false;
        menu.setAttribute('aria-hidden', 'false');
        trigger.setAttribute('aria-expanded', 'true');
        if (wasHidden) void menu.offsetHeight;
        menu.classList.add('visible');
        const enabled = options.filter(option => !option.disabled);
        (last ? enabled.at(-1) : enabled.find(option => option.classList.contains('active')) || enabled[0])?.focus({ preventScroll: true });
    }

    views.set(root, { close });
    menu.addEventListener('transitionend', event => {
        if (event.target === menu && event.propertyName === 'opacity' && !expanded) finishClose();
    });
    selector.addEventListener('click', event => {
        if (event.target.closest('.theme-preset-trigger')) {
            if (expanded) close(true); else open();
        } else if (event.target.closest('.theme-preset-btn')) {
            close(true);
        }
    });
    selector.addEventListener('keydown', event => {
        if (event.key === 'Escape' && expanded) {
            event.preventDefault(); event.stopPropagation(); close(true); return;
        }
        if (event.key === 'Tab') { if (expanded) close(true); return; }
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        if (!expanded) { open(event.key === 'End' || event.key === 'ArrowUp'); return; }
        const enabled = options.filter(option => !option.disabled);
        const index = enabled.indexOf(document.activeElement);
        const target = event.key === 'Home' ? enabled[0] : event.key === 'End' ? enabled.at(-1)
            : enabled[(index + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length];
        target?.focus();
    });
    document.addEventListener('pointerdown', event => { if (!selector.contains(event.target)) close(); });
    selector.addEventListener('focusout', event => {
        // 浏览器原生转移焦点时 activeElement 可能暂时为 body，不能误把再次点击按钮当作离开菜单。
        if (event.relatedTarget) {
            if (!selector.contains(event.relatedTarget)) close();
        } else {
            requestAnimationFrame(() => { if (!selector.contains(document.activeElement)) close(); });
        }
    });
    const optionObserver = new MutationObserver(() => syncThemeDropdown(root));
    optionObserver.observe(menu, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'disabled'] });
    const visibilityObserver = new MutationObserver(records => {
        if (records.some(record => record.attributeName === 'lang') || !isPanelPageVisible(page)) close(false, true);
    });
    for (const node of [page, modal, overlay]) visibilityObserver.observe(node, { attributes: true, attributeFilter: ['class'] });
    visibilityObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
    syncThemeDropdown(root);
}
