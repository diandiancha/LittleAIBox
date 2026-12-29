export function installCjkFriendlyEmphasis(markedApi) {
    if (!markedApi || typeof markedApi.use !== 'function' || markedApi.__cjkFriendlyEmphasisInstalled) {
        return markedApi;
    }

    const punctuationPattern = /[\p{P}\p{S}]/u;
    const whitespacePattern = /\s/u;
    const openingBracketPattern = /[\p{Ps}\p{Pi}]/u;
    const closingBracketPattern = /[\p{Pe}\p{Pf}]/u;
    const arithmeticOperatorPattern = /[+\-*/=^×÷＋－＝−]/u;
    const asciiOpeningBracketPattern = /^[([]$/;
    const asciiClosingBracketPattern = /^[)\]]$/;
    const spacelessScriptPattern = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\p{Script=Yi}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Tibetan}\p{Script=Tai_Le}\p{Script=New_Tai_Lue}\p{Script=Tai_Tham}\p{Script=Tai_Viet}\p{Script=Javanese}\p{Script=Balinese}\u3006\u30FC\uFF70]/u;

    const isPunctuation = (ch) => !!ch && punctuationPattern.test(ch);
    const isWhitespace = (ch) => !!ch && whitespacePattern.test(ch);
    const isWordChar = (ch) => !!ch && !isWhitespace(ch) && !isPunctuation(ch);
    const isSpacelessScript = (ch) => !!ch && spacelessScriptPattern.test(ch);

    const charAt = (text, index) => {
        if (index < 0 || index >= text.length) return '';
        return String.fromCodePoint(text.codePointAt(index));
    };

    const lastChar = (text) => {
        const chars = Array.from(String(text || '').slice(-2));
        return chars.length ? chars[chars.length - 1] : '';
    };

    const countRun = (text, index, marker, limit) => {
        let end = index;
        while (end < limit && text[end] === marker) end += 1;
        return end - index;
    };

    const findClosingRun = (src, from, length, lineEnd) => {
        let index = from;
        while (index < lineEnd) {
            const ch = src[index];
            if (ch === '\\') {
                index += 2;
                continue;
            }
            if (ch === '`') {
                const run = countRun(src, index, '`', lineEnd);
                let search = index + run;
                let closeAt = -1;
                while (search < lineEnd) {
                    const next = src.indexOf('`', search);
                    if (next < 0 || next >= lineEnd) break;
                    const nextRun = countRun(src, next, '`', lineEnd);
                    if (nextRun === run) {
                        closeAt = next;
                        break;
                    }
                    search = next + nextRun;
                }
                index = closeAt >= 0 ? closeAt + run : index + run;
                continue;
            }
            if (ch === '*') {
                const run = countRun(src, index, '*', lineEnd);
                if (run === length) return index;
                index += run;
                continue;
            }
            index += 1;
        }
        return -1;
    };

    const cjkCharPattern = /[\u1100-\u115F\u2329\u232A\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uA960-\uA97F\uAC00-\uD7A3\uF900-\uFAFF\uFE10-\uFE19\uFE30-\uFE6F\uFF01-\uFFDC\uFFE0-\uFFEE\u{16FE0}-\u{18CFF}\u{1AFF0}-\u{1B2FF}\u{1F200}-\u{1F2FF}\u{20000}-\u{3FFFD}]|\p{Script=Hangul}/u;
    const emojiPresentationPattern = /\p{Emoji_Presentation}/u;
    const inlineTagPattern = /^<(?:[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*|\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?\/?)>/;

    const isCjkChar = (ch) => !!ch && cjkCharPattern.test(ch) && !emojiPresentationPattern.test(ch);
    const isNonCjkPunctuation = (ch) => isPunctuation(ch) && !isCjkChar(ch);
    const isFlankingSpace = (ch) => !ch || isWhitespace(ch);

    const codePointBefore = (text, end) => {
        if (end <= 0) return '';
        const low = text.charCodeAt(end - 1);
        if (low >= 0xDC00 && low <= 0xDFFF && end >= 2) {
            const high = text.charCodeAt(end - 2);
            if (high >= 0xD800 && high <= 0xDBFF) return text.slice(end - 2, end);
        }
        return text[end - 1];
    };

    const flankingCharBefore = (text, end) => {
        const ch = codePointBefore(text, end);
        if (!ch) return '';
        const code = ch.codePointAt(0);
        if (code >= 0xE0100 && code <= 0xE01EF) return '\u4E00';
        if (code >= 0xFE00 && code <= 0xFE0E) return codePointBefore(text, end - 1) || ch;
        return ch;
    };

    // 强调内容不会以闭合括号/分隔符开头，也不会以开括号结尾（如 “+, *, (” 里列举的星号）。
    const nonOpeningFollowerPattern = /[\p{Pe}\p{Pf},;，。；、]/u;
    const nonClosingPrecederPattern = /[\p{Ps}\p{Pi}]/u;
    const asciiAlphanumericPattern = /^[A-Za-z0-9]$/;
    const asciiTokenPattern = /^[\x21-\x7E]*$/;

    const isLeftFlankingRun = (before, after) => {
        if (isFlankingSpace(after)) return false;
        if (nonOpeningFollowerPattern.test(after)) return false;
        if (!isNonCjkPunctuation(after)) return true;
        return isFlankingSpace(before) || isNonCjkPunctuation(before) || isCjkChar(before);
    };

    const isRightFlankingRun = (before, after) => {
        if (isFlankingSpace(before)) return false;
        if (nonClosingPrecederPattern.test(before)) return false;
        if (!isNonCjkPunctuation(before)) return true;
        return isFlankingSpace(after) || isNonCjkPunctuation(after) || isCjkChar(after);
    };

    const findCodeSpanClose = (src, from, run, limit) => {
        let search = from;
        while (search < limit) {
            const next = src.indexOf('`', search);
            if (next < 0 || next >= limit) return -1;
            const nextRun = countRun(src, next, '`', limit);
            if (nextRun === run) return next;
            search = next + nextRun;
        }
        return -1;
    };

    const findLinkDestinationEnd = (src, openIndex, limit) => {
        let depth = 0;
        for (let index = openIndex; index < limit; index += 1) {
            const ch = src[index];
            if (ch === '\\') {
                index += 1;
                continue;
            }
            if (ch === '\n' || ch === '\r') return -1;
            if (ch === '(') depth += 1;
            if (ch === ')') {
                depth -= 1;
                if (depth === 0) return index;
            }
        }
        return -1;
    };

    // 圆括号深度
    const PAREN_PAIRS = [['(', ')'], ['（', '）']];
    const createSingleParenTracker = (initialDepth, open, close) => {
        const tracker = { depth: initialDepth, committed: initialDepth, pending: initialDepth };
        tracker.note = (ch) => {
            if (ch === close && tracker.depth > 0) {
                tracker.depth -= 1;
                if (tracker.depth < tracker.pending) tracker.pending = tracker.depth;
                return;
            }
            if (ch === close) return;
            if (tracker.pending < tracker.committed) tracker.committed = tracker.pending;
            if (ch === open) tracker.depth += 1;
            tracker.pending = tracker.depth;
        };
        tracker.snapshot = () => ({
            depth: tracker.depth,
            minDepth: Math.min(tracker.committed, tracker.pending),
            interiorMin: tracker.committed
        });
        tracker.reset = () => {
            tracker.committed = tracker.depth;
            tracker.pending = tracker.depth;
        };
        return tracker;
    };

    const createParenTracker = (initialDepths) => {
        const trackers = PAREN_PAIRS.map(([open, close], type) => createSingleParenTracker(initialDepths[type] || 0, open, close));
        return {
            note: (ch) => {
                for (let type = 0; type < trackers.length; type += 1) trackers[type].note(ch);
            },
            snapshot: () => trackers.map(tracker => tracker.snapshot()),
            reset: () => trackers.forEach(tracker => tracker.reset())
        };
    };

    const scanParenDepth = (text, initialDepths) => {
        const tracker = createParenTracker(initialDepths);
        for (let index = 0; index < text.length; index += 1) {
            const ch = text[index];
            if (ch === '\\') {
                tracker.note('\\');
                index += 1;
                continue;
            }
            if (ch === '`') {
                const run = countRun(text, index, '`', text.length);
                const close = findCodeSpanClose(text, index + run, run, text.length);
                tracker.note('`');
                index = (close >= 0 ? close + run : index + run) - 1;
                continue;
            }
            tracker.note(ch);
        }
        return tracker.snapshot();
    };

    // marked 只会把后续文本合并进最后一个 token，前面的 token 结果可以缓存，避免长段落反复扫描。
    const parenDepthCache = new WeakMap();
    const analysisCache = new WeakMap();
    const tokenParenDepth = (token, depths) => {
        if (!token || typeof token.raw !== 'string' || token.type === 'codespan' || token.type === 'html') return depths;
        return scanParenDepth(token.raw, depths).map(snapshot => snapshot.depth);
    };
    const leadingParenDepth = (tokens) => {
        const empty = PAREN_PAIRS.map(() => 0);
        if (!Array.isArray(tokens) || !tokens.length) return empty;
        const settled = tokens.length - 1;
        let cached = parenDepthCache.get(tokens);
        if (!cached || cached.count > settled) cached = { count: 0, depth: empty };
        for (let index = cached.count; index < settled; index += 1) {
            cached = { count: index + 1, depth: tokenParenDepth(tokens[index], cached.depth) };
        }
        parenDepthCache.set(tokens, cached);
        return tokenParenDepth(tokens[settled], cached.depth);
    };

    const collectDelimiterRuns = (src, previousRaw, initialDepths) => {
        const limit = src.length;
        const runs = [];
        const parens = createParenTracker(initialDepths);
        let gapAscii = true;
        let index = 0;
        const skipTo = (next) => {
            if (gapAscii && !asciiTokenPattern.test(src.slice(index, next))) gapAscii = false;
            index = next;
        };
        while (index < limit) {
            const ch = src[index];
            if (ch === '\\') {
                parens.note('\\');
                skipTo(Math.min(index + 2, src.length));
                continue;
            }
            if (ch === '`') {
                const run = countRun(src, index, '`', limit);
                const close = findCodeSpanClose(src, index + run, run, limit);
                parens.note('`');
                skipTo(close >= 0 ? close + run : index + run);
                continue;
            }
            if (ch === '<') {
                const tag = inlineTagPattern.exec(src.slice(index, Math.min(limit, index + 512)));
                parens.note('<');
                skipTo(index + (tag ? tag[0].length : 1));
                continue;
            }
            if (ch === ']' && src[index + 1] === '(') {
                const close = findLinkDestinationEnd(src, index + 1, limit);
                parens.note(']');
                skipTo(close >= 0 ? close + 1 : index + 1);
                continue;
            }
            if (ch !== '*') {
                parens.note(ch);
                const code = src.charCodeAt(index);
                if (code < 0x21 || code > 0x7E) gapAscii = false;
                index += 1;
                continue;
            }
            const length = countRun(src, index, '*', src.length);
            const before = index === 0
                ? flankingCharBefore(previousRaw, previousRaw.length)
                : flankingCharBefore(src, index);
            const after = charAt(src, index + length);
            // *.js、*.png 这类通配符不作为强调开头。
            const globLike = after === '.' && asciiAlphanumericPattern.test(charAt(src, index + length + 1));
            runs.push({
                start: index,
                length,
                parens: parens.snapshot(),
                gapAscii,
                intraword: asciiAlphanumericPattern.test(before) && asciiAlphanumericPattern.test(after),
                canOpen: !globLike && isLeftFlankingRun(before, after),
                canClose: isRightFlankingRun(before, after)
            });
            parens.reset();
            gapAscii = true;
            index += length;
        }
        return runs;
    };

    const buildRangeMin = (values) => {
        const table = [values];
        for (let span = 1; span * 2 <= values.length; span *= 2) {
            const previous = table[table.length - 1];
            const level = [];
            for (let index = 0; index + span * 2 <= values.length; index += 1) {
                level.push(Math.min(previous[index], previous[index + span]));
            }
            table.push(level);
        }
        return (from, to) => {
            const level = 31 - Math.clz32(to - from + 1);
            return Math.min(table[level][from], table[level][to - (1 << level) + 1]);
        };
    };


    const createAnalysis = (source, previousRaw, initialDepth) => {
        const runs = collectDelimiterRuns(source, previousRaw, initialDepth);
        const indexByStart = new Map();
        const nonAsciiCount = new Int32Array(runs.length);
        let nonAscii = 0;
        runs.forEach((run, index) => {
            indexByStart.set(run.start, index);
            if (!run.gapAscii) nonAscii += 1;
            nonAsciiCount[index] = nonAscii;
        });
        return {
            source,
            runs,
            indexByStart,
            nonAsciiCount,
            gapMinRanges: PAREN_PAIRS.map((_, type) => (runs.some(run => run.parens[type].depth > 0)
                ? buildRangeMin(runs.map(run => run.parens[type].minDepth))
                : null)),
            state: null
        };
    };

    const isAsciiBetween = (analysis, openerIndex, closerIndex) =>
        analysis.nonAsciiCount[closerIndex] === analysis.nonAsciiCount[openerIndex];

    // 只拦截还能作为开头的闭合（如 f(*args) 中，*注意* 里的 ，*注），只能闭合的（如 ”**）照常配对。
    const crossesEnclosingParen = (analysis, openerIndex, closerIndex) => {
        const { runs, gapMinRanges } = analysis;
        if (!runs[closerIndex].canOpen) return false;
        return gapMinRanges.some((range, type) => {
            const base = runs[openerIndex].parens[type].depth;
            if (!range || base <= 0) return false;
            if (closerIndex - openerIndex > 1 && range(openerIndex + 1, closerIndex - 1) < base) return true;
            return runs[closerIndex].parens[type].interiorMin < base;
        });
    };

    const resetProcessing = (analysis, base) => {
        const count = analysis.runs.length;
        const state = {
            base,
            nextCloser: base,
            done: false,
            remaining: new Int32Array(count),
            closerUsed: new Int32Array(count),
            active: new Uint8Array(count),
            covered: new Uint8Array(count),
            prev: new Int32Array(count),
            next: new Int32Array(count),
            openersBottom: new Map(),
            leadMatches: new Map()
        };
        for (let index = base; index < count; index += 1) {
            state.remaining[index] = analysis.runs[index].length;
            state.active[index] = 1;
            state.prev[index] = index === base ? -1 : index - 1;
            state.next[index] = index + 1 < count ? index + 1 : -1;
        }
        analysis.state = state;
        return state;
    };

    // covered 标记被更靠前的 opener 包住的星号；查询到这种位置说明 marked 实际输出与配对结果不同，需要从该位置重算。
    const advanceProcessing = (analysis, target) => {
        const { runs, state } = analysis;
        const { remaining, closerUsed, active, covered, prev, next, openersBottom, leadMatches } = state;
        const unlink = (index) => {
            if (!active[index]) return;
            if (prev[index] >= 0) next[prev[index]] = next[index];
            if (next[index] >= 0) prev[next[index]] = prev[index];
            active[index] = 0;
        };

        while (state.nextCloser < runs.length) {
            if (remaining[target] <= 0 || covered[target]) return;
            const closerIndex = state.nextCloser;
            const closer = runs[closerIndex];
            while (active[closerIndex] && remaining[closerIndex] > 0 && closer.canClose) {
                const bottomKey = (closer.canOpen ? 3 : 0) + (closer.length % 3);
                const bottom = openersBottom.has(bottomKey) ? openersBottom.get(bottomKey) : state.base - 1;
                let openerIndex = -1;
                for (let index = prev[closerIndex]; index > bottom; index = prev[index]) {
                    const candidate = runs[index];
                    if (remaining[index] <= 0 || !candidate.canOpen) continue;
                    if ((candidate.intraword || closer.intraword) && !isAsciiBetween(analysis, index, closerIndex)) continue;
                    if (crossesEnclosingParen(analysis, index, closerIndex)) continue;
                    const oddMatch = (candidate.canClose || closer.canOpen)
                        && (candidate.length + closer.length) % 3 === 0
                        && !(candidate.length % 3 === 0 && closer.length % 3 === 0);
                    if (!oddMatch) {
                        openerIndex = index;
                        break;
                    }
                }
                if (openerIndex < 0) {
                    if (!closer.intraword) openersBottom.set(bottomKey, prev[closerIndex]);
                    break;
                }

                const use = remaining[openerIndex] >= 2 && remaining[closerIndex] >= 2 ? 2 : 1;
                remaining[openerIndex] -= use;
                if (!leadMatches.has(openerIndex)) leadMatches.set(openerIndex, []);
                leadMatches.get(openerIndex).push({
                    closer: closerIndex,
                    use,
                    closerStart: runs[closerIndex].start + closerUsed[closerIndex]
                });
                closerUsed[closerIndex] += use;
                remaining[closerIndex] -= use;
                for (let index = next[openerIndex]; index >= 0 && index !== closerIndex; index = next[index]) {
                    covered[index] = 1;
                    active[index] = 0;
                }
                covered[closerIndex] = 1;
                next[openerIndex] = closerIndex;
                prev[closerIndex] = openerIndex;
                if (remaining[openerIndex] <= 0) unlink(openerIndex);
            }
            if (remaining[closerIndex] <= 0 || !closer.canOpen) unlink(closerIndex);
            state.nextCloser += 1;
        }
        state.done = true;
    };

    const getAnalysis = (src, tokens, previousRaw) => {
        const cacheable = Array.isArray(tokens);
        const cached = cacheable ? analysisCache.get(tokens) : null;
        if (cached && cached.source.length >= src.length) {
            const offset = cached.source.length - src.length;
            const index = cached.indexByStart.get(offset);
            if (index !== undefined && cached.source.startsWith(src.slice(0, 32), offset)) {
                return { analysis: cached, index };
            }
        }
        const analysis = createAnalysis(src, previousRaw, leadingParenDepth(tokens));
        if (cacheable) analysisCache.set(tokens, analysis);
        return { analysis, index: 0 };
    };

    const hasBalancedBrackets = (text) => {
        let depth = 0;
        for (let index = 0; index < text.length; index += 1) {
            const ch = text[index];
            if (ch === '\\') {
                index += 1;
                continue;
            }
            if (ch === '`') {
                const run = countRun(text, index, '`', text.length);
                const close = findCodeSpanClose(text, index + run, run, text.length);
                index = (close >= 0 ? close + run : index + run) - 1;
                continue;
            }
            if (ch === '[') depth += 1;
            if (ch === ']') {
                depth -= 1;
                if (depth < 0) return false;
            }
        }
        return depth === 0;
    };

    // nested：开头定界符被完整配对且内部还有定界符；literal：按规则无法配对，避免 marked 误配。
    const resolveLeadingDelimiter = (src, tokens) => {
        const length = countRun(src, 0, '*', src.length);
        if (length > 3 || src.indexOf('*', length) < 0) return null;

        const previousToken = tokens && tokens.length ? tokens[tokens.length - 1] : null;
        const previousRaw = previousToken && typeof previousToken.raw === 'string' ? previousToken.raw.slice(-4) : '';
        const { analysis, index } = getAnalysis(src, tokens, previousRaw);
        const { runs } = analysis;
        const lead = runs[index];
        if (index + 1 >= runs.length) return null;
        const literal = { type: 'literal', length, raw: src.slice(0, length), depths: lead.parens.map(snapshot => snapshot.depth) };
        if (!lead.canOpen) return literal;

        let state = analysis.state;
        if (!state || index < state.base || state.covered[index]) state = resetProcessing(analysis, index);
        advanceProcessing(analysis, index);
        if (state.covered[index]) {
            state = resetProcessing(analysis, index);
            advanceProcessing(analysis, index);
        }

        const leadMatches = state.leadMatches.get(index) || [];
        if (!leadMatches.length) return literal;
        if (state.remaining[index] > 0) return null;

        const outer = leadMatches[leadMatches.length - 1];
        const nested = leadMatches.length > 1
            || outer.closer > index + 1
            || outer.closerStart > runs[outer.closer].start;
        if (!nested) return null;
        const innerStart = lead.start + outer.use;
        if (!hasBalancedBrackets(analysis.source.slice(innerStart, outer.closerStart))) return null;
        return { type: 'nested', use: outer.use, end: outer.closerStart + outer.use - lead.start };
    };

    function tokenizer(src, tokens) {
        if (src[0] !== '*') return undefined;
        const plan = resolveLeadingDelimiter(src, tokens);
        if (plan && plan.type === 'nested') {
            const raw = src.slice(0, plan.end);
            const inner = raw.slice(plan.use, raw.length - plan.use);
            const childTokens = this.lexer.inlineTokens(inner);
            return { type: plan.use === 1 ? 'em' : 'strong', raw, text: inner, tokens: childTokens };
        }

        const literalToken = plan && plan.type === 'literal'
            ? { type: 'text', raw: plan.raw, text: plan.raw }
            : null;
        if (literalToken && plan.length < 2) return literalToken;

        const token = tokenizeLineEmphasis.call(this, src, tokens);
        if (!literalToken) return token;

        const keepLineToken = token
            && (!token.text.includes('*') || collectDelimiterRuns(token.text, '', []).length === 0)
            && scanParenDepth(token.text, plan.depths).every((snapshot, type) => snapshot.interiorMin >= plan.depths[type]);
        return keepLineToken ? token : literalToken;
    }

    function tokenizeLineEmphasis(src, tokens) {
        if (src[0] !== '*') return undefined;
        const lineBreakIndex = src.search(/[\r\n]/);
        const lineEnd = lineBreakIndex < 0 ? src.length : lineBreakIndex;
        const length = countRun(src, 0, '*', lineEnd);
        if (length > 3) return undefined;

        const closeAt = findClosingRun(src, length, length, lineEnd);
        if (closeAt <= length) return undefined;

        const inner = src.slice(length, closeAt);
        const first = charAt(inner, 0);
        const last = lastChar(inner);
        if (!first || isWhitespace(first) || isWhitespace(last)) return undefined;

        const previousToken = tokens && tokens.length ? tokens[tokens.length - 1] : null;
        const previous = previousToken && typeof previousToken.raw === 'string' ? lastChar(previousToken.raw) : '';
        const next = charAt(src, closeAt + length);
        if (closingBracketPattern.test(first) || openingBracketPattern.test(last)) return undefined;
        if (isWordChar(previous) && isWordChar(first) && !isSpacelessScript(previous) && !isSpacelessScript(first)) {
            return undefined;
        }

        const openingBlocked = isPunctuation(first) && isWordChar(previous);
        const closingBlocked = isPunctuation(last) && isWordChar(next);

        const looksLikeBracketedArithmetic = isWordChar(previous)
            && isWordChar(next)
            && !isSpacelessScript(previous)
            && !isSpacelessScript(next)
            && asciiOpeningBracketPattern.test(first)
            && asciiClosingBracketPattern.test(last)
            && arithmeticOperatorPattern.test(inner);
        if (looksLikeBracketedArithmetic) return undefined;

        const accepted = length === 1
            ? (openingBlocked && isSpacelessScript(previous)) || (closingBlocked && isSpacelessScript(next))
            : openingBlocked || closingBlocked || (length === 2 && inner.includes('*'));
        if (!accepted) return undefined;

        const raw = src.slice(0, closeAt + length);
        const childTokens = this.lexer.inlineTokens(inner);
        if (length === 1) return { type: 'em', raw, text: inner, tokens: childTokens };
        if (length === 2) return { type: 'strong', raw, text: inner, tokens: childTokens };
        return {
            type: 'em',
            raw,
            text: inner,
            tokens: [{ type: 'strong', raw, text: inner, tokens: childTokens }]
        };
    }

    markedApi.use({
        extensions: [{
            name: 'cjkFriendlyEmphasis',
            level: 'inline',
            start(src) {
                const index = src.indexOf('*');
                return index < 0 ? undefined : index;
            },
            tokenizer
        }]
    });
    markedApi.__cjkFriendlyEmphasisInstalled = true;
    return markedApi;
}
