import { supportsOriginalPreview } from './original-preview.js';

export function isPlainTextFile(filename) {
    const plainTextExtensions = [
        'txt', 'md', 'markdown', 'js', 'ts', 'jsx', 'tsx', 'py', 'java',
        'c', 'cpp', 'h', 'cs', 'php', 'rb', 'go', 'rs', 'swift', 'kt',
        'scala', 'dart', 'r', 'm', 'sh', 'bat', 'ps1', 'css', 'html', 'csv',
        'xml', 'json', 'yaml', 'yml', 'sql', 'log', 'ini', 'toml', 'env',
        'gpu', 'cpu', 'cfg', 'conf', 'config', 'properties', 'gradle',
        'gitignore', 'gitkeep', 'gitattributes', 'gitmodules', 'dockerignore',
        'npmrc', 'yarnrc', 'pnpmrc', 'editorconfig', 'babelrc', 'eslintrc',
        'prettierrc', 'stylelintrc', 'postcssrc', 'lock', 'tf', 'tfvars',
        'hcl', 'graphql', 'gql', 'vue', 'svelte', 'astro', 'lua', 'coffee',
        'pl', 'pm', 'erl', 'ex', 'exs', 'hs', 'clj', 'cljs', 'edn', 'tcl',
        'groovy', 'vb', 'vbs', 'cmd', 'psm1', 'plist', 'tsv', 'diff', 'patch',
        'ignore', 'xcconfig', 'pbxproj', 'storyboard', 'xib', 'strings', 'entitlements',
        'mobileconfig', 'modulemap', 'podspec', 'mm', 'metal', 'aidl'
    ];
    const extension = filename.split('.').pop()?.toLowerCase();
    return extension ? plainTextExtensions.includes(extension) : false;
}

// Returns a URL only for content that is actually an image. A file named
// .png/.svg may still carry parsed text, which must not be used as a URL.
export function getFileViewerImageSource(filename, content) {
    const text = typeof content === 'string' ? content.trim() : '';
    if (!text) return '';
    if (/^data:image\//i.test(text)) return text;
    if (/\.svg$/i.test(filename) && text.startsWith('<') && /<svg\b/i.test(text.slice(0, 4096))) {
        return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`;
    }
    return '';
}

export function isFileViewerDocument(filename) {
    return supportsOriginalPreview(filename);
}

export function detectViewerType(filename, content) {
    if (isFileViewerDocument(filename)) {
        return 'rich_text';
    }
    if (getFileViewerImageSource(filename, content)) {
        return 'image';
    }
    return 'code';
}

function extractTagContent(text, tagName) {
    if (!text || !tagName) return '';
    const pattern = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'i');
    const match = text.match(pattern);
    return match ? match[1].trim() : '';
}

function extractAttributeValue(text, attrName) {
    if (!text || !attrName) return '';
    const pattern = new RegExp(`\\b${attrName}="([^"]*)"`, 'i');
    const match = text.match(pattern);
    return match ? match[1] : '';
}

function formatStructuredPdfForViewer(content) {
    if (!content || !/<DocumentContext\b[^>]*format="pdf_structured_v1"/i.test(content)) {
        return content;
    }

    const pages = [];
    const pageRegex = /<Page\b([^>]*)>([\s\S]*?)<\/Page>/gi;
    let match = null;
    while ((match = pageRegex.exec(content)) !== null) {
        const attrs = match[1] || '';
        const body = match[2] || '';
        const pageNumber = extractAttributeValue(attrs, 'number') || String(pages.length + 1);
        const source = extractAttributeValue(attrs, 'source');
        const text = extractTagContent(body, 'Text');
        const imageRef = extractTagContent(body, 'ImageRef');

        pages.push({
            pageNumber,
            source,
            text,
            imageRef
        });
    }

    if (pages.length === 0) return content;

    return pages.map(page => {
        const parts = [`### Page ${page.pageNumber}`];
        if (page.text) {
            parts.push(page.text);
        }
        if (page.imageRef) {
            parts.push(`<img src="${page.imageRef}" alt="page-${page.pageNumber}" class="cid-image-placeholder cid-image-large pdf-page-image">`);
        } else if (page.source === 'rendered_image') {
            parts.push('[Page image]');
        }
        return parts.join('\n\n');
    }).join('\n\n');
}

export function formatFileContentForViewer(filename, content) {
    const extension = filename?.split('.').pop()?.toLowerCase();
    if (extension === 'pdf') {
        return formatStructuredPdfForViewer(content);
    }
    return content;
}

export function getFileViewerTypeLabel(filename) {
    const extension = filename?.split('.').pop()?.toLowerCase() || 'text';
    if (extension === 'md' || extension === 'mdown' || extension === 'mkd') return 'markdown';
    if (extension === 'htm') return 'html';
    return extension;
}
