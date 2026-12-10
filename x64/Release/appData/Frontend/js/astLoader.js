export function parseASTText(rawText) {
    let trimmed = rawText.trim();
    if (!trimmed) return [];

    try {
        const direct = JSON.parse(trimmed);
        return Array.isArray(direct) ? direct : [direct];
    } catch (_) {
        if (!trimmed.startsWith('[')) {
            trimmed = `[${trimmed}]`;
        }
        let normalized = trimmed.replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:/g, '$1"$2":');
        normalized = normalized.replace(/:\s*(?=[,}])/g, ': ""');
        normalized = normalized.replace(/:\s*([A-Za-z_][A-Za-z0-9_:*&<>]*)\s*(?=[,}])/g, (match, val) => {
            if (val === 'true' || val === 'false' || val === 'null') {
                return `: ${val}`;
            }
            return `: "${val}"`;
        });
        normalized = normalized.replace(/,\s*([}\]])/g, '$1');

        try {
            return JSON.parse(normalized);
        } catch (err) {
            console.error('AST Parse Error:', err, normalized);
            return [];
        }
    }
}

export async function loadASTData(fileName = 'Base.json') {
    const bust = `t=${Date.now()}`;
    const candidatePaths = [
        `app://func?Call=proj&CMD=getAST&${bust}`,
        `../Backend/AST/${fileName}?${bust}`,
        `app://local/Backend/AST/${fileName}?${bust}`
    ];

    for (const path of candidatePaths) {
        try {
            const res = await fetch(path);
            if (res.ok) {
                const text = await res.text();
                const parsed = parseASTText(text);
                if (Array.isArray(parsed) && parsed.length > 0) {
                    return parsed;
                }
            }
        } catch (err) {
            console.warn(`Failed to load AST from ${path}:`, err);
        }
    }

    console.error(`Could not load ${fileName} from backend or AST folder`);
    return [];
}