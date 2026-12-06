export async function executeCefRequest(url, buttonEl, responseBox, pendingLabel, timingEl = null, timingVerb = 'Ran') {
    buttonEl.disabled = true;
    responseBox.style.color = '#fbbf24';
    responseBox.textContent = pendingLabel;
    const t0 = performance.now();

    try {
        const res = await fetch(url);
        const textResponse = await res.text();
        const elapsed = (performance.now() - t0).toFixed(2);
        const trimmed = textResponse.trim();

        if (timingEl) {
            const label = trimmed === 'Updated' ? 'Updated' : timingVerb;
            timingEl.textContent = `⏱ ${label} in ${elapsed} ms`;
        }

        responseBox.style.color = res.ok ? '#4ade80' : '#f87171';
        responseBox.textContent = textResponse;
        return { ok: res.ok, text: trimmed, elapsedMs: elapsed };
    } catch (err) {
        const elapsed = (performance.now() - t0).toFixed(2);
        if (timingEl) {
            timingEl.textContent = `⏱ Failed in ${elapsed} ms`;
        }
        responseBox.style.color = '#f87171';
        responseBox.textContent = `Error: ${err.message}`;
        return { ok: false, text: err.message, elapsedMs: elapsed };
    } finally {
        buttonEl.disabled = false;
    }
}