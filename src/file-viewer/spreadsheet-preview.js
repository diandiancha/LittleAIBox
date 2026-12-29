const SHEET_MAX_CELLS = 100000;
// Rows inserted before a sheet is shown; the rest follow in batches.
const SHEET_INITIAL_ROWS = 200;
const SHEET_ROW_BATCH = 200;

// Fitted column widths, and how many rows are sampled to fit them.
const SHEET_FIT_MIN_WIDTH = 64;
const SHEET_FIT_MAX_WIDTH = 360;
const SHEET_FIT_SAMPLE_ROWS = 200;
// Horizontal cell padding (8px each side) plus the border.
const SHEET_CELL_CHROME = 17;
const SHEET_FONT = "13px Arial, 'Microsoft YaHei', 'PingFang SC', 'Noto Sans CJK SC', sans-serif";
const WIDE_CHARACTER = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/u;

const nextTask = () => new Promise(resolve => setTimeout(resolve, 0));

// Cheap width estimate (13px font), used for truncation tooltips on every cell.
function estimateTextWidth(text) {
    let width = 0;
    for (const character of text) width += WIDE_CHARACTER.test(character) ? 13 : 7.3;
    return width;
}

// Accurate width for fitting columns, from a canvas in the frame document;
// falls back to the estimate where canvas text metrics are unavailable.
function createTextMeasurer(doc) {
    let context = null;
    try {
        context = doc.createElement('canvas').getContext?.('2d') || null;
        if (context) context.font = SHEET_FONT;
    } catch (_) {
        context = null;
    }
    return text => (context ? context.measureText(text).width : estimateTextWidth(text));
}

function longestLine(text) {
    if (!text.includes('\n')) return text;
    return text.split('\n').reduce((longest, line) => (line.length > longest.length ? line : longest), '');
}

function columnName(index) {
    let name = '';
    for (let value = index; value > 0; value = Math.floor((value - 1) / 26)) {
        name = String.fromCharCode(65 + (value - 1) % 26) + name;
    }
    return name;
}

function cellText(value) {
    if (value == null) return '';
    if (value instanceof Date) return value.toLocaleDateString();
    if (typeof value === 'object') {
        if ('result' in value) return cellText(value.result);
        if (value.richText) return value.richText.map(run => run.text).join('');
        return value.text || value.error || '';
    }
    return String(value);
}

function color(value) {
    const hex = value?.argb || value?.rgb;
    return /^[a-f\d]{6,8}$/i.test(hex || '') ? `#${hex.slice(-6)}` : '';
}

function applyCellStyle(td, style = {}, numeric = false) {
    const font = style.font || {};
    const alignment = style.alignment || {};
    const fill = style.fill || {};
    if (font.name) td.style.fontFamily = font.name;
    if (font.size) td.style.fontSize = `${font.size}pt`;
    if (font.bold) td.style.fontWeight = 'bold';
    if (font.italic) td.style.fontStyle = 'italic';
    if (font.underline) td.style.textDecoration = 'underline';
    if (color(font.color)) td.style.color = color(font.color);
    if (color(fill.fgColor)) td.style.background = color(fill.fgColor);
    td.style.textAlign = alignment.horizontal || (numeric ? 'right' : 'left');
    td.style.verticalAlign = { middle: 'middle', top: 'top', bottom: 'bottom' }[alignment.vertical] || 'middle';
    if (alignment.wrapText) td.style.whiteSpace = 'pre-wrap';
    for (const side of ['top', 'bottom', 'left', 'right']) {
        const border = style.border?.[side];
        if (border?.style) td.style[`border${side[0].toUpperCase() + side.slice(1)}`] =
            `${border.style === 'thick' ? 3 : border.style === 'medium' ? 2 : 1}px ${border.style === 'dashed' ? 'dashed' : border.style === 'double' ? 'double' : 'solid'} ${color(border.color) || '#444'}`;
    }
}

export async function renderWorkbook({ blob, doc, pages, extension, signal, loadScript, onDispose }) {
    let workbook;
    let sheets;
    if (extension === 'xlsx') {
        await Promise.all([
            loadScript('/libs/exceljs.min.js', 'ExcelJS'),
            loadScript('/libs/xlsx.full.min.js', 'XLSX')
        ]);
        signal.throwIfAborted();
        workbook = new window.ExcelJS.Workbook();
        await workbook.xlsx.load(await blob.arrayBuffer());
        sheets = workbook.worksheets.filter(sheet => sheet.state === 'visible').map(sheet => ({
            name: sheet.name, rows: sheet.rowCount, columns: sheet.columnCount,
            // null: the file sets no width, so the column is fitted to its content.
            columnWidth: index => {
                const column = sheet.getColumn(index);
                if (column.hidden) return 0;
                return column.width ? Math.max(24, column.width * 7 + 5) : null;
            },
            rowHeight: index => sheet.getRow(index).hidden ? 0 : (sheet.getRow(index).height || 18) * 96 / 72,
            merges: (sheet.model.merges || []).map(range => {
                const addresses = range.split(':');
                const start = sheet.getCell(addresses[0]), end = sheet.getCell(addresses[1] || addresses[0]);
                return { top: start.row, left: start.col, bottom: end.row, right: end.col };
            }),
            cell: (row, col) => {
                const cell = sheet.getCell(row, col);
                const value = cell.value;
                let text = cellText(value);
                const result = value && typeof value === 'object' && 'result' in value ? value.result : value;
                if (cell.numFmt && (typeof result === 'number' || result instanceof Date)) {
                    try {
                        const serial = result instanceof Date ? result.getTime() / 86400000 + (workbook.properties.date1904 ? 24107 : 25569) : result;
                        text = window.XLSX.SSF.format(cell.numFmt, serial, { date1904: !!workbook.properties.date1904 });
                    } catch (_) { /* Keep the stored value if a custom format is unsupported. */ }
                }
                return { text, style: cell.style, numeric: typeof result === 'number' };
            },
            images: sheet.getImages()
        }));
    } else {
        await loadScript('/libs/xlsx.full.min.js', 'XLSX');
        signal.throwIfAborted();
        const XLSX = window.XLSX;
        const options = { type: 'array', cellStyles: true, cellDates: true };
        // Match the attachment parser for UTF-8 CSV files without a BOM.
        if (extension === 'csv') options.codepage = 65001;
        const book = XLSX.read(await blob.arrayBuffer(), options);
        sheets = book.SheetNames.filter((_, index) => !book.Workbook?.Sheets?.[index]?.Hidden).map(name => {
            const sheet = book.Sheets[name];
            const range = XLSX.utils.decode_range(sheet['!ref'] || 'A1');
            return {
                name, rows: range.e.r + 1, columns: range.e.c + 1,
                // null: the file sets no width (always so for csv), so the
                // column is fitted to its content.
                columnWidth: index => {
                    const column = sheet['!cols']?.[index - 1];
                    if (column?.hidden) return 0;
                    if (column?.wpx) return column.wpx;
                    const characters = column?.wch || column?.width;
                    return characters ? Math.max(24, characters * 7 + 5) : null;
                },
                rowHeight: index => sheet['!rows']?.[index - 1]?.hidden ? 0 : (sheet['!rows']?.[index - 1]?.hpx || 24),
                merges: (sheet['!merges'] || []).map(merge => ({ top: merge.s.r + 1, left: merge.s.c + 1, bottom: merge.e.r + 1, right: merge.e.c + 1 })),
                cell: (row, col) => {
                    const cell = sheet[XLSX.utils.encode_cell({ r: row - 1, c: col - 1 })];
                    return { text: cell?.w ?? cellText(cell?.v), style: cell?.s, numeric: cell?.t === 'n' };
                }, images: []
            };
        });
    }
    signal.throwIfAborted();
    if (!sheets.length) throw new Error('workbook_preview_empty');
    const style = doc.createElement('style');
    // A sheet reads as one continuous white grid, as in a spreadsheet app: the
    // pane is white, the header row and column stay pinned with a hairline
    // edge, and cut-off text ends in an ellipsis (full text in the title tooltip).
    style.textContent = `#pages{padding:0;height:100vh;display:flex;flex-direction:column;background:#fff}
        .sheet-tabs{display:flex;align-items:flex-end;gap:2px;overflow-x:auto;overflow-y:hidden;flex:none;
            padding:6px 10px 0;background:#f8f9fa;border-bottom:1px solid #dadce0}
        .sheet-tabs button{flex:none;margin-bottom:-1px;padding:7px 16px 8px;border:1px solid transparent;border-bottom:0;
            border-radius:6px 6px 0 0;background:transparent;color:#5f6368;font:13px/1.2 Arial,'Microsoft YaHei','PingFang SC',sans-serif;white-space:nowrap}
        .sheet-tabs button[aria-selected=true]{background:#fff;color:#137333;font-weight:500;border-color:#dadce0;
            box-shadow:inset 0 2px 0 #188038}
        .sheet-pane{overflow:auto;flex:1;min-height:0;background:#fff}
        .sheet-stage{position:relative;width:max-content;min-width:100%;background:#fff}
        table{table-layout:fixed;border-collapse:collapse;font:${SHEET_FONT};color:#202124;background:#fff}
        th,td{border:1px solid #e2e5e9;overflow:hidden;text-overflow:ellipsis;padding:2px 8px;white-space:pre;box-sizing:border-box;line-height:1.35}
        th{background:#f8f9fa;color:#5f6368;font-size:12px;font-weight:500;text-align:center}
        thead{position:sticky;top:0;z-index:2}thead th{box-shadow:inset 0 -1px 0 #c9cdd2}
        tbody th{position:sticky;left:0;z-index:1;box-shadow:inset -1px 0 0 #c9cdd2}
        thead th:first-child{position:sticky;left:0;z-index:3;box-shadow:inset -1px -1px 0 #c9cdd2}
        .sheet-image{position:absolute;pointer-events:none}
        .sheet-pane-failed{outline:1px dashed #c5c8cc;outline-offset:-12px}`;
    doc.head.append(style);
    const tabs = doc.createElement('nav');
    tabs.className = 'sheet-tabs';
    tabs.setAttribute('role', 'tablist');
    pages.append(tabs);
    // Limits are checked for every sheet up front, so an oversized workbook
    // falls back to the extracted text at open rather than on a tab click.
    for (const sheet of sheets) {
        if (Math.max(1, sheet.rows) * Math.max(1, sheet.columns) > SHEET_MAX_CELLS) throw new Error('workbook_preview_cell_limit');
        for (const merge of sheet.merges) {
            if ((merge.bottom - merge.top + 1) * (merge.right - merge.left + 1) > SHEET_MAX_CELLS) throw new Error('workbook_preview_merge_limit');
        }
    }
    let disposed = false;
    onDispose(() => { disposed = true; });
    const stopped = () => disposed || signal.aborted;
    const panes = [];
    const buttons = [];
    const built = new Set();
    // Only the selected sheet is built. Its first rows are inserted
    // synchronously before the reveal (or the tab switch); the returned promise
    // covers the remaining rows, which follow in batches in the background.
    function buildSheet(sheet, pane) {
        const rows = Math.max(1, sheet.rows), columns = Math.max(1, sheet.columns);
        const covered = new Set(), starts = new Map();
        for (const merge of sheet.merges) {
            starts.set(`${merge.top}:${merge.left}`, merge);
            for (let row = merge.top; row <= merge.bottom; row++) for (let col = merge.left; col <= merge.right; col++) {
                if (row !== merge.top || col !== merge.left) covered.add(`${row}:${col}`);
            }
        }
        // Columns without a width in the file fit their content (sampled),
        // like a double-click on the column edge in a spreadsheet app.
        const measure = createTextMeasurer(doc);
        const fitColumn = col => {
            let widest = 0;
            for (let row = 1; row <= Math.min(rows, SHEET_FIT_SAMPLE_ROWS); row++) {
                if (covered.has(`${row}:${col}`)) continue;
                const merge = starts.get(`${row}:${col}`);
                if (merge && merge.right > merge.left) continue;
                const text = sheet.cell(row, col).text;
                if (text) widest = Math.max(widest, measure(longestLine(text)));
            }
            return Math.round(Math.min(SHEET_FIT_MAX_WIDTH, Math.max(SHEET_FIT_MIN_WIDTH, widest + SHEET_CELL_CHROME)));
        };
        const widths = Array.from({ length: columns }, (_, i) => sheet.columnWidth(i + 1) ?? fitColumn(i + 1));
        const heights = Array.from({ length: rows }, (_, i) => sheet.rowHeight(i + 1));
        const stage = doc.createElement('div'); stage.className = 'sheet-stage'; pane.append(stage);
        const table = doc.createElement('table'); stage.append(table);
        table.style.width = `${44 + widths.reduce((sum, width) => sum + width, 0)}px`;
        const colgroup = doc.createElement('colgroup');
        for (const width of [44, ...widths]) {
            const col = doc.createElement('col'); col.style.width = `${width}px`;
            if (!width) col.style.visibility = 'collapse';
            colgroup.append(col);
        }
        table.append(colgroup);
        const header = table.createTHead().insertRow(); header.style.height = '26px';
        for (let col = 0; col <= columns; col++) {
            const th = doc.createElement('th'); th.textContent = col ? columnName(col) : ''; header.append(th);
        }
        const body = table.createTBody();
        const appendRows = (from, to) => {
            const fragment = doc.createDocumentFragment();
            for (let row = from; row <= to; row++) {
                const tr = doc.createElement('tr'); tr.style.height = `${heights[row - 1]}px`;
                if (!heights[row - 1]) tr.style.display = 'none';
                const th = doc.createElement('th'); th.textContent = row; tr.append(th);
                for (let col = 1; col <= columns; col++) {
                    if (covered.has(`${row}:${col}`)) continue;
                    const cell = sheet.cell(row, col), td = tr.insertCell();
                    td.textContent = cell.text;
                    const merge = starts.get(`${row}:${col}`);
                    if (merge) { td.rowSpan = merge.bottom - row + 1; td.colSpan = merge.right - col + 1; }
                    applyCellStyle(td, cell.style, cell.numeric);
                    // Text cut off by the column edge stays readable on hover.
                    if (cell.text && !cell.style?.alignment?.wrapText) {
                        const width = merge
                            ? widths.slice(col - 1, merge.right).reduce((sum, value) => sum + value, 0)
                            : widths[col - 1];
                        if (estimateTextWidth(longestLine(cell.text)) > width - SHEET_CELL_CHROME) td.title = cell.text;
                    }
                }
                fragment.append(tr);
            }
            body.append(fragment);
        };
        // Images are positioned from the size arrays, not from inserted rows,
        // so they can be placed before every row exists.
        for (const image of sheet.images) {
            const asset = workbook.getImage(image.imageId);
            const img = doc.createElement('img'); img.className = 'sheet-image';
            if (asset.base64) img.src = asset.base64.startsWith('data:') ? asset.base64 : `data:image/${asset.extension};base64,${asset.base64}`;
            else if (asset.buffer) {
                const url = URL.createObjectURL(new Blob([asset.buffer], { type: `image/${asset.extension}` }));
                onDispose(() => URL.revokeObjectURL(url)); img.src = url;
            } else continue;
            const offset = (sizes, value) => sizes.slice(0, Math.floor(value)).reduce((a, b) => a + b, 0) + (sizes[Math.floor(value)] || sizes.at(-1) || 24) * (value % 1);
            const range = image.range, left = offset(widths, range.tl.col), top = offset(heights, range.tl.row);
            img.style.left = `${44 + left}px`; img.style.top = `${26 + top}px`;
            img.style.width = `${range.ext?.width || Math.max(1, offset(widths, range.br.col) - left)}px`;
            img.style.height = `${range.ext?.height || Math.max(1, offset(heights, range.br.row) - top)}px`;
            stage.append(img);
        }
        const initialRows = Math.min(rows, SHEET_INITIAL_ROWS);
        appendRows(1, initialRows);
        // Remaining rows: keep going while the preview is open.
        return (async () => {
            for (let row = initialRows + 1; row <= rows && !stopped(); row += SHEET_ROW_BATCH) {
                await nextTask();
                if (stopped()) return;
                appendRows(row, Math.min(rows, row + SHEET_ROW_BATCH - 1));
            }
        })();
    }

    function selectSheet(index) {
        panes.forEach((pane, paneIndex) => {
            pane.style.display = paneIndex === index ? 'block' : 'none';
            buttons[paneIndex].setAttribute('aria-selected', String(paneIndex === index));
        });
        if (built.has(index)) return null;
        built.add(index);
        return buildSheet(sheets[index], panes[index]);
    }

    sheets.forEach((sheet, index) => {
        const pane = doc.createElement('section');
        pane.className = 'sheet-pane'; pane.setAttribute('role', 'tabpanel');
        const button = doc.createElement('button'); button.type = 'button'; button.textContent = sheet.name;
        button.setAttribute('role', 'tab');
        button.addEventListener('click', () => {
            const reportFailure = error => {
                console.warn('Workbook preview sheet failed:', sheet.name, error?.message || error);
                pane.classList.add('sheet-pane-failed');
            };
            try {
                selectSheet(index)?.catch(reportFailure);
            } catch (error) {
                reportFailure(error);
            }
        });
        buttons.push(button); panes.push(pane); tabs.append(button); pages.append(pane);
    });
    // The first sheet's opening rows are ready at the reveal; its remaining
    // rows and the other sheets are not awaited.
    selectSheet(0).catch(error => console.warn('Workbook preview rows failed:', error?.message || error));
    signal.throwIfAborted();
    return { text: extractWorkbookText(sheets, stopped) };
}

// Copy text for every sheet, read from the cell model in the background, since
// other sheets and later rows may not be inserted yet.
async function extractWorkbookText(sheets, stopped) {
    const text = [];
    for (const sheet of sheets) {
        text.push(sheet.name);
        const rows = Math.max(1, sheet.rows), columns = Math.max(1, sheet.columns);
        // Merged cells are copied once, from their top-left cell, as displayed.
        const covered = new Set();
        for (const merge of sheet.merges) {
            for (let row = merge.top; row <= merge.bottom; row++) for (let col = merge.left; col <= merge.right; col++) {
                if (row !== merge.top || col !== merge.left) covered.add(`${row}:${col}`);
            }
        }
        for (let row = 1; row <= rows; row++) {
            if (stopped()) return text.join('\n');
            const rowText = [];
            for (let col = 1; col <= columns; col++) {
                if (!covered.has(`${row}:${col}`)) rowText.push(sheet.cell(row, col).text);
            }
            text.push(rowText.join('\t'));
            if (row % 500 === 0) await nextTask();
        }
    }
    return text.join('\n');
}
