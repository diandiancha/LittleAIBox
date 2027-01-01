import { APP_FONT_IDS } from '../../shared-runtime/theme-settings.js';

const views = new WeakMap();

export function initializeFontSettings(root, { getContext, savePreference, translate, notify }) {
    if (views.has(root)) return views.get(root);
    const list = root.querySelector('#font-resource-list');
    const announcement = root.querySelector('#font-resource-announcement');
    const html = document.documentElement;
    const tx = (key, values) => translate(`ui.fontResources.${key}`, values);
    const activeFont = () => html.dataset.appFont || 'system';
    let revision = 0;

    const rows = APP_FONT_IDS.map(font => {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'font-resource-row font-select';
        row.dataset.font = font;
        row.setAttribute('role', 'radio');
        row.style.setProperty('--font-preview-family', `var(--font-${font})`);
        row.innerHTML = `<span class="font-radio" aria-hidden="true"></span>
            <span class="font-preview" aria-hidden="true">Aa</span>
            <span class="font-name"></span><span class="font-style-description"></span>`;
        row.addEventListener('click', () => void select(font));
        list.appendChild(row);
        return row;
    });

    function refresh() {
        for (const row of rows) {
            const font = row.dataset.font;
            const checked = activeFont() === font;
            row.tabIndex = checked ? 0 : -1;
            row.classList.toggle('is-selected', checked);
            row.setAttribute('aria-checked', String(checked));
            row.querySelector('.font-name').textContent = tx(`names.${font}`);
            row.querySelector('.font-style-description').textContent = tx(`styles.${font}`);
        }
    }

    async function select(font) {
        if (activeFont() === font) return;
        const ticket = ++revision;
        const owner = getContext();
        const isCurrent = () => ticket === revision && getContext() === owner;
        let message, type;
        try {
            const result = await savePreference(font, { isCurrent });
            if (result?.cancelled) return;
            message = tx('applied', { name: tx(`names.${font}`) });
            type = 'success';
        } catch (error) {
            if (!isCurrent()) return;
            console.warn('Font preference sync failed:', error);
            message = tx('saveFailed');
            type = 'error';
        }
        if (!isCurrent() || activeFont() !== font) return;
        announcement.textContent = message;
        notify(message, type);
    }

    list.addEventListener('keydown', event => {
        const index = rows.indexOf(event.target);
        if (index < 0) return;
        let target;
        switch (event.key) {
            case 'ArrowDown': case 'ArrowRight': target = rows[(index + 1) % rows.length]; break;
            case 'ArrowUp': case 'ArrowLeft': target = rows.at(index - 1); break;
            case 'Home': target = rows[0]; break;
            case 'End': target = rows.at(-1); break;
            default: return;
        }
        event.preventDefault();
        target.focus();
        target.click();
    });

    new MutationObserver(refresh).observe(html, { attributes: true, attributeFilter: ['data-app-font', 'lang'] });
    refresh();
    const view = { refresh };
    views.set(root, view);
    return view;
}
