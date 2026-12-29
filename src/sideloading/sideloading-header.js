import { SIDELOADING_ICONS } from './sideloading-icons.js';

function createSideloadingAction(action) {
    if (action.type === 'divider') {
        const divider = document.createElement('span');
        divider.className = 'sideloading-divider';
        divider.setAttribute('aria-hidden', 'true');
        return divider;
    }

    if (action.type === 'segment' || action.type === 'group') {
        const container = document.createElement('div');
        container.className = action.type === 'segment' ? 'sideloading-segment' : 'sideloading-group';
        if (action.className) container.classList.add(action.className);
        action.actions.forEach(item => container.appendChild(createSideloadingAction(item)));
        return container;
    }

    const button = document.createElement('button');
    button.type = 'button';
    if (action.id) button.id = action.id;
    if (!action.unstyled) button.className = 'sideloading-action';
    if (action.active) button.classList.add('active');
    if (action.drawerAction) button.dataset.drawerAction = action.drawerAction;
    if (action.i18nKey) {
        button.dataset.i18nTitle = action.i18nKey;
        button.dataset.i18nAriaLabel = action.i18nKey;
    }
    if (action.title) {
        button.title = action.title;
        button.setAttribute('aria-label', action.title);
    }
    button.innerHTML = action.html || SIDELOADING_ICONS[action.icon] || '';
    return button;
}

const copyFeedbackTimers = new WeakMap();

function setActionLabel(button, label) {
    button.title = label;
    button.setAttribute('aria-label', label);
}

export function showSideloadingCopySuccess(button, { copiedLabel = 'Copied', getCopyLabel = () => 'Copy' } = {}) {
    if (!button) return;
    clearTimeout(copyFeedbackTimers.get(button));
    button.classList.add('is-success');
    button.innerHTML = SIDELOADING_ICONS.check;
    setActionLabel(button, copiedLabel);
    copyFeedbackTimers.set(button, setTimeout(() => {
        copyFeedbackTimers.delete(button);
        button.classList.remove('is-success');
        button.innerHTML = SIDELOADING_ICONS.copy;
        setActionLabel(button, getCopyLabel());
    }, 2000));
}

export function createSideloadingHeader({
    titleId = '',
    typeId = '',
    actions = []
} = {}) {
    const header = document.createElement('div');
    header.className = 'sideloading-header';

    const title = document.createElement('div');
    title.className = 'sideloading-title';
    const titleText = document.createElement('span');
    titleText.className = 'sideloading-title-text';
    if (titleId) titleText.id = titleId;
    const type = document.createElement('span');
    type.className = 'sideloading-type';
    if (typeId) type.id = typeId;
    title.append(titleText, type);

    const actionBar = document.createElement('div');
    actionBar.className = 'sideloading-actions';
    const trailingBar = document.createElement('div');
    trailingBar.className = 'sideloading-trailing';
    actions.forEach(action => {
        const target = action.placement === 'trailing' ? trailingBar : actionBar;
        target.appendChild(createSideloadingAction(action));
    });
    header.append(title, actionBar);
    if (trailingBar.childElementCount > 0) header.appendChild(trailingBar);

    return { header, titleText, type, actionBar };
}
