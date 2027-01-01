export function createWelcomeSuggestionsLayout(container) {
    const desktop = window.matchMedia('(min-width: 641px)');
    function update() {
        const group = container.querySelector('.empty-state-suggestions');
        if (!group) return;
        const availableWidth = group.getBoundingClientRect().width;
        if (!availableWidth) return;
        let columns = '1';

        if (desktop.matches) {
            group.classList.add('is-measuring');
            try {
                const widths = Array.from(group.children, chip => chip.getBoundingClientRect().width);
                const gap = parseFloat(getComputedStyle(group).columnGap) || 0;
                const leftWidth = Math.max(widths[0] || 0, widths[2] || 0);
                const rightWidth = Math.max(widths[1] || 0, widths[3] || 0);
                if (widths.length === 4 && leftWidth + rightWidth + gap <= availableWidth) {
                    columns = '2';
                }
            } finally {
                group.classList.remove('is-measuring');
            }
        }

        group.dataset.columns = columns;
    }

    // ResizeObserver 在绘制前执行；直接更新，避免 requestAnimationFrame 延后一帧。
    const resizeObserver = new ResizeObserver(update);
    resizeObserver.observe(container);
    const fontObserver = new MutationObserver(update);
    fontObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-app-font', 'lang'] });
    desktop.addEventListener('change', update);
    document.fonts.addEventListener('loadingdone', update);

    update();

    return { update };
}
