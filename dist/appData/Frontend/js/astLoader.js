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
    const candidatePaths = [
        `../Backend/AST/${fileName}`,
        `app://local/Backend/AST/${fileName}`
    ];

    for (const path of candidatePaths) {
        try {
            const res = await fetch(path);
            if (res.ok) {
                const text = await res.text();
                return parseASTText(text);
            }
        } catch (err) {
            console.warn(`Failed to load AST from ${path}:`, err);
        }
    }

    console.error(`Could not load ${fileName} from C:\\Users\\as885\\Desktop\\CEF\\Flow++\\x64\\Debug\\appData\\Backend\\AST`);
    return [];
}