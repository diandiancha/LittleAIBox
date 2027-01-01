const icon = (name, content) => `<svg class="suggestion-icon-${name}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${content}</svg>`;

export const WELCOME_SUGGESTION_ICONS = {
    creativity: icon('creativity', '<path d="M9 17v-1a6 6 0 1 1 6 0v1M9 17h6M9 20h6M11 23h2M12 1v1M3 5l1 1m16-1-1 1M1 12h2m18 0h2"/>'),
    life: icon('life', '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M8 3v4m8-4v4M3 11h18m-10 5 2 2 4-4"/>'),
    code: icon('code', '<path d="m8 7-5 5 5 5m8-10 5 5-5 5M14 4l-4 16"/>'),
    learning: icon('learning', '<path d="M12 6C9 4 5 4 2 5v15c3-1 7-1 10 1 3-2 7-2 10-1V5c-3-1-7-1-10 1Zm0 0v15M5 8h3m-3 4h3m8-4h3m-3 4h3"/>')
};
