import { LocalStore } from '../file-parsers/local-store.js';
import { supportsOriginalPreview } from './original-preview.js';

// Originals follow live attachment objects, never a filename or a server-provided hash.
// Neither the request serializer nor local chat storage sees the File.
const originals = new WeakMap();

export function createFilePart(attachment) {
    const part = {
        type: 'file',
        filename: attachment.file.name,
        content: typeof attachment.content === 'string' ? attachment.content : '',
        contentHash: attachment.contentHash || null,
        allowEmpty: attachment.allowEmpty === true
    };
    if (supportsOriginalPreview(part.filename) && attachment.file instanceof Blob) {
        originals.set(part, attachment.file);
    }
    return part;
}

export function inheritPreviewFile(part, clone) {
    const file = originals.get(part);
    if (file) originals.set(clone, file);
}

export const viewerData = {
    getOriginal: part => originals.get(part),

    async resolveCid(hash, signal, chatId) {
        const blob = await LocalStore.getImage(hash, chatId);
        if (!blob || signal.aborted) return null;
        const meta = await LocalStore.getMeta(hash).catch(() => null);
        signal.throwIfAborted();
        const url = URL.createObjectURL(blob);
        signal.addEventListener('abort', () => URL.revokeObjectURL(url), { once: true });
        return { url, width: meta?.width, height: meta?.height };
    },

    async embedCidImages(text, chatId) {
        const pattern = /cid:([a-f0-9]{64}|[a-f0-9]{40})\b/gi;
        const urls = new Map();
        for (const hash of new Set(Array.from(text.matchAll(pattern), match => match[1]))) {
            try {
                const blob = await LocalStore.getImage(hash, chatId);
                if (blob) urls.set(hash, `data:${blob.type || 'image/png'};base64,${await LocalStore.blobToBase64(blob)}`);
            } catch (_) { /* Keep the reference if the local image is unavailable. */ }
        }
        return text.replace(pattern, (match, hash) => urls.get(hash) || match);
    }
};
