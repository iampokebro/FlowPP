// Shift-at-Midnight style fuzzy, misspelling-tolerant, and related-field search helper

function damerauLevenshtein(a, b, maxLimit = 4) {
    const la = a.length;
    const lb = b.length;
    if (Math.abs(la - lb) > maxLimit) return maxLimit + 1;
    if (la === 0) return lb;
    if (lb === 0) return la;

    const dp = Array.from({ length: la + 1 }, () => new Array(lb + 1).fill(0));
    for (let i = 0; i <= la; i++) dp[i][0] = i;
    for (let j = 0; j <= lb; j++) dp[0][j] = j;

    for (let i = 1; i <= la; i++) {
        let rowMin = maxLimit + 1;
        for (let j = 1; j <= lb; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            let best = Math.min(
                dp[i - 1][j] + 1,
                dp[i][j - 1] + 1,
                dp[i - 1][j - 1] + cost
            );
            if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
                best = Math.min(best, dp[i - 2][j - 2] + cost);
            }
            dp[i][j] = best;
            if (best < rowMin) rowMin = best;
        }
        if (rowMin > maxLimit && i < la) {
            // Keep evaluating safely within small bounds; fast early break if impossible
        }
    }
    return dp[la][lb];
}

function subsequenceScore(query, target) {
    let qi = 0;
    let gaps = 0;
    let firstHit = -1;
    let lastHit = -1;

    for (let ti = 0; ti < target.length && qi < query.length; ti++) {
        if (target[ti] === query[qi]) {
            if (firstHit === -1) firstHit = ti;
            if (lastHit !== -1) gaps += (ti - lastHit - 1);
            lastHit = ti;
            qi++;
        }
    }
    if (qi !== query.length) return 0;
    return Math.max(260, 560 - gaps * 12 - firstHit * 3);
}

function diceBigramScore(a, b) {
    if (a.length < 2 || b.length < 2) return 0;
    const bigrams = new Map();
    for (let i = 0; i < a.length - 1; i++) {
        const bg = a.slice(i, i + 2);
        bigrams.set(bg, (bigrams.get(bg) || 0) + 1);
    }
    let hits = 0;
    for (let i = 0; i < b.length - 1; i++) {
        const bg = b.slice(i, i + 2);
        const c = bigrams.get(bg) || 0;
        if (c > 0) {
            hits++;
            bigrams.set(bg, c - 1);
        }
    }
    return (2 * hits) / ((a.length - 1) + (b.length - 1));
}

function scoreSingleToken(token, text, weight = 1.0) {
    if (!token || !text) return { score: 0, kind: 'none' };
    const s = String(text).toLowerCase();
    if (!s) return { score: 0, kind: 'none' };

    if (s === token) return { score: 1000 * weight, kind: 'exact' };
    if (s.startsWith(token)) return { score: 900 * weight, kind: 'exact' };

    const subIdx = s.indexOf(token);
    if (subIdx !== -1) {
        const atBoundary = subIdx === 0 || /[\s_.:/\-()$]/.test(s[subIdx - 1]);
        const base = atBoundary ? 800 : 710;
        return { score: Math.max(400, base - subIdx * 2) * weight, kind: 'exact' };
    }

    // Acronym / camelCase initials (e.g. "tf" -> "Thread Fork", "cv" -> "Create Var")
    const initials = s
        .split(/[\s_.:/\-]+/)
        .filter(Boolean)
        .map(w => w[0])
        .join('');
    if (initials && initials.startsWith(token)) {
        return { score: 750 * weight, kind: 'related' };
    }

    // Subsequence match
    if (token.length >= 2) {
        const subseq = subsequenceScore(token, s);
        if (subseq > 0) return { score: subseq * weight, kind: 'fuzzy' };
    }

    // Typo / Damerau-Levenshtein distance against full string & words
    const maxDist = token.length <= 3 ? 1 : (token.length <= 6 ? 2 : 3);
    let bestDist = damerauLevenshtein(token, s, maxDist);
    const words = s.split(/[\s_.:/\-()$]+/).filter(Boolean);
    for (const w of words) {
        const d = damerauLevenshtein(token, w, maxDist);
        if (d < bestDist) bestDist = d;
        if (w.length > token.length + 1) {
            const prefD = damerauLevenshtein(token, w.slice(0, token.length), maxDist);
            if (prefD < bestDist) bestDist = prefD;
        }
    }
    if (bestDist <= maxDist) {
        return { score: Math.max(180, (460 - bestDist * 95)) * weight, kind: 'spell' };
    }

    // Bigram relatedness fallback
    if (token.length >= 3) {
        let bestDice = diceBigramScore(token, s);
        for (const w of words) {
            const d = diceBigramScore(token, w);
            if (d > bestDice) bestDice = d;
        }
        if (bestDice >= 0.36) {
            return { score: (140 + bestDice * 210) * weight, kind: 'related' };
        }
    }

    return { score: 0, kind: 'none' };
}

/**
 * Evaluates a query string against weighted fields: [{ text, weight, tag? }]
 * Returns { score, matchKind: 'exact' | 'fuzzy' | 'spell' | 'related' | 'none' }.
 */
export function evaluateFuzzyMatch(rawQuery, fields = []) {
    const q = String(rawQuery ?? '').trim().toLowerCase();
    if (!q) return { score: 100, matchKind: 'exact' };

    const tokens = q.split(/\s+/).filter(Boolean);
    let totalScore = 0;
    let bestKind = 'exact';
    let matchedTokens = 0;

    for (const tok of tokens) {
        let tokBest = 0;
        let tokKind = 'none';
        for (const f of fields) {
            if (!f?.text) continue;
            const res = scoreSingleToken(tok, f.text, f.weight ?? 1.0);
            if (res.score > tokBest) {
                tokBest = res.score;
                tokKind = f.tag === 'related' && res.kind === 'exact' ? 'related' : res.kind;
            }
        }
        if (tokBest > 0) {
            matchedTokens++;
            totalScore += tokBest;
            if (tokKind === 'spell' || tokKind === 'related' || tokKind === 'fuzzy') {
                if (bestKind === 'exact') bestKind = tokKind;
            }
        }
    }

    if (matchedTokens === 0) return { score: 0, matchKind: 'none' };
    const coverageBoost = (matchedTokens / tokens.length);
    return {
        score: totalScore * coverageBoost,
        matchKind: matchedTokens < tokens.length ? 'related' : bestKind
    };
}

/**
 * Filters and ranks an item array using Shift-at-Midnight fuzzy & related scoring.
 * Never drops close spelling or related items; exact hits always rank first.
 */
export function rankFuzzyItems(items, rawQuery, getFieldsFn, { limit = Infinity } = {}) {
    const q = String(rawQuery ?? '').trim();
    if (!q) {
        const sliced = Number.isFinite(limit) ? items.slice(0, limit) : [...items];
        return sliced.map(item => ({ item, score: 100, matchKind: 'exact' }));
    }

    const scored = [];
    for (const item of items) {
        const res = evaluateFuzzyMatch(q, getFieldsFn(item));
        if (res.score > 0) {
            scored.push({ item, score: res.score, matchKind: res.matchKind });
        }
    }

    scored.sort((a, b) => b.score - a.score);
    return Number.isFinite(limit) ? scored.slice(0, limit) : scored;
}
