const asArray = value => value ? (Array.isArray(value) ? value : [value]) : [];
const paragraphSources = new WeakMap();

function placeholder(context, node) {
    if (!context) return null;
    return node.idx != null ? context.getNodeByIdx?.(node.idx) : context.getNodeByType?.(node.type);
}

function runFont(run, defaults) {
    const eastAsian = /[\u2e80-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/u.test(run['a:t'] || '');
    for (const props of [run['a:rPr'], ...defaults]) {
        const family = props?.[eastAsian ? 'a:ea' : 'a:latin']?.attrs?.typeface;
        if (family && !family.startsWith('+')) return family;
    }
    return null;
}

function prepareNodes(nodes, visited) {
    for (const node of nodes || []) {
        if (visited.has(node)) continue;
        visited.add(node);
        prepareNodes(node.nodes, visited);
        const body = node.textBody;
        if (!body) continue;
        // DrawingML defaults to top anchoring after placeholder inheritance.
        // The renderer otherwise centers non-textbox shapes with no anchor.
        body.props.anchor ??= body.inheritProps?.anchor || 't';
        const layout = node.ctx?.slideLayout;
        const master = node.ctx?.slideMaster || layout?.slideMaster;
        const ancestors = [body, placeholder(layout, node)?.textBody, placeholder(master, node)?.textBody];
        const paragraphs = asArray(body.source?.['a:p']);
        body.paragraphs.forEach((paragraph, index) => {
            const source = paragraphs[index];
            if (!source) return;
            const level = Number(paragraph.props.level || 0) + 1;
            const styleName = ['title', 'ctrTitle'].includes(node.type) ? 'titleStyle' : node.type === 'body' ? 'bodyStyle' : 'otherStyle';
            const styles = [source['a:pPr'], ...ancestors.flatMap(ancestor => [
                ancestor?.source?.['a:lstStyle']?.[`a:lvl${level}pPr`],
                ancestor?.source?.['a:lstStyle']?.['a:defPPr']
            ]), master?.source?.['p:sldMaster']?.['p:txStyles']?.[`p:${styleName}`]?.[`a:lvl${level}pPr`],
            node.pptx?.defaultTextStyleSource?.[`a:lvl${level}pPr`]].filter(Boolean);
            paragraphSources.set(paragraph, styles);
            // Include the shape's own list style; otherwise centered titles and
            // bullet indentation can be lost even though the file specifies them.
            paragraph.props = Object.assign({}, ...styles.slice().reverse().map(style => body._formatPPr(style)), paragraph.props);
            paragraph.props.align ??= paragraph.inheritProps?.align || 'l';
            const bullet = styles.find(style => style['a:buNone'] || style['a:buChar'] || style['a:buAutoNum']);
            if (bullet) {
                paragraph.props.buChar = bullet['a:buChar']?.attrs?.char;
                paragraph.props.buAutoNum = bullet['a:buAutoNum']?.attrs?.type;
            }
            const defaults = styles.map(style => style['a:defRPr']);
            const runs = [...asArray(source['a:r']), ...asArray(source['a:br'])]
                .sort((a, b) => Number(a.attrs?.order) - Number(b.attrs?.order));
            paragraph.rows.forEach((row, runIndex) => {
                if (row.isBr || !runs[runIndex]) return;
                // The renderer only reads a:ea, losing a:latin (e.g. Times New
                // Roman), changing line widths and pushing text out of place.
                const font = runFont(runs[runIndex], defaults);
                if (font) row.props.typeface = font;
            });
        });
    }
}

function fixTextStyles(element, node) {
    if (node.nodes) node.nodes.forEach((child, index) => {
        if (element.children[index]) fixTextStyles(element.children[index], child);
    });
    const wrapper = element.querySelector(':scope > .text-wrapper');
    if (!wrapper || !node.textBody) return;
    const paragraphs = wrapper.querySelectorAll(':scope > div > p');
    node.textBody.paragraphs.forEach((paragraph, index) => {
        const p = paragraphs[index];
        if (!p) return;
        const align = paragraph.props.align || paragraph.inheritProps?.align || 'l';
        p.style.textAlign = { l: 'left', r: 'right', ctr: 'center', just: 'justify', dist: 'justify' }[align] || 'left';
        p.style.textAlignLast = align === 'dist' ? 'justify' : 'auto';
        const styles = paragraphSources.get(paragraph) || [];
        const spacing = name => styles.find(style => style[name])?.[name];
        const line = spacing('a:lnSpc');
        const reduction = 1 - (node.textBody.props.normAutofit?.lnSpcReduction || 0);
        p.style.lineHeight = line?.['a:spcPts'] ? `${Number(line['a:spcPts'].attrs.val) / 100 * reduction}px`
            : line?.['a:spcPct'] ? String(Number(line['a:spcPct'].attrs.val) / 100000 * reduction) : 'normal';
        for (const [name, side] of [['a:spcBef', 'Top'], ['a:spcAft', 'Bottom']]) {
            const space = spacing(name);
            if (!space) continue;
            const size = parseFloat(p.style.fontSize) || 18;
            const pixels = space['a:spcPts'] ? Number(space['a:spcPts'].attrs.val) / 100
                : Number(space['a:spcPct']?.attrs?.val || 0) * size / 100000;
            p.parentElement.style[`padding${side}`] = `${pixels}px`;
            if (side === 'Top') p.parentElement.style.marginTop = '0';
        }
        const rows = paragraph.rows.filter(row => !row.isBr);
        const spans = [...p.children].filter(child => child.localName === 'span').slice(-rows.length);
        rows.forEach((row, rowIndex) => {
            const span = spans[rowIndex];
            if (!span) return;
            // Preserve document tracking instead of the library's guessed
            // negative tracking for Latin runs without an East Asian font.
            span.style.letterSpacing = row.props.spc != null ? `${Number(row.props.spc) / 100}px` : 'normal';
        });
    });
}

export function prepareSlideText(viewer, slides) {
    const visited = new WeakSet();
    for (const slide of slides) {
        for (const layer of [slide.slideMaster, slide.slideLayout, slide]) prepareNodes(layer?.nodes, visited);
    }
    // This wrapper belongs only to this viewer instance; no shared prototype
    // is patched, so reopening a document cannot stack wrappers.
    const renderNode = viewer.htmlRender._renderNode.bind(viewer.htmlRender);
    viewer.htmlRender._renderNode = node => {
        const element = renderNode(node);
        if (element) fixTextStyles(element, node);
        return element;
    };
}
