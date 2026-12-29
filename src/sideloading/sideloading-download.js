const INVALID_FILENAME_CHARS = /[\\/:*?"<>|\u0000-\u001f]/g;

const MAX_FILENAME_STEM_LENGTH = 100;

// Truncates only the stem so long names keep their extension.
export function buildDownloadFilename(baseName, extension = '') {
    const name = String(baseName || '')
        .replace(INVALID_FILENAME_CHARS, '_')
        .replace(/\s+/g, ' ')
        .trim();
    let ext = String(extension || '').replace(/^\.+/, '');
    let stem = name;
    if (ext && stem.toLowerCase().endsWith(`.${ext.toLowerCase()}`)) {
        ext = stem.slice(-ext.length);
        stem = stem.slice(0, -(ext.length + 1));
    } else if (!ext) {
        const match = stem.match(/\.([A-Za-z0-9]{1,10})$/);
        if (match && match.index > 0) {
            ext = match[1];
            stem = stem.slice(0, match.index);
        }
    }
    stem = stem.slice(0, MAX_FILENAME_STEM_LENGTH).trim() || 'download';
    return ext ? `${stem}.${ext}` : stem;
}

export function downloadTextFile(text, filename, mimeType = 'text/plain') {
    return downloadBlob(new Blob([String(text ?? '')], { type: `${mimeType};charset=utf-8` }), filename);
}

export async function downloadBlob(blob, filename) {
    if (typeof window.__saveFileFromBlob === 'function') {
        await window.__saveFileFromBlob(blob, filename);
        return;
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}
