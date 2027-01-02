const getConfig = () => {
    const rawUrl = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
    const url = rawUrl.endsWith('/rest/v1') ? rawUrl.slice(0, -8) : rawUrl;
    const secretKey = (
        process.env.SUPABASE_SECRET_KEY ||
        process.env.SUPABASE_SERVICE_ROLE_KEY ||
        ''
    ).trim();
    const bucket = (process.env.SUPABASE_BUCKET || 'face-photos').trim() || 'face-photos';

    if (!url || !secretKey) {
        return { configured: false, url, secretKey, bucket, error: 'SUPABASE_URL or SUPABASE_SECRET_KEY missing in Vercel Environment Variables' };
    }
    return { configured: true, url, secretKey, bucket, error: null };
};

const authHeaders = (secretKey, extra = {}) => ({
    apikey: secretKey,
    Authorization: `Bearer ${secretKey}`,
    ...extra,
});

async function restRequest(path, { method = 'GET', body = null, headers = {} } = {}) {
    const cfg = getConfig();
    if (!cfg.configured) {
        throw new Error(cfg.error);
    }

    const res = await fetch(`${cfg.url}/rest/v1/${path}`, {
        method,
        headers: authHeaders(cfg.secretKey, {
            'Content-Type': 'application/json',
            ...headers,
        }),
        body: body ? JSON.stringify(body) : undefined,
    });

    const text = await res.text();
    let parsed = null;
    try {
        parsed = text ? JSON.parse(text) : null;
    } catch (_) {
        parsed = text;
    }

    if (!res.ok) {
        const msg = (parsed && parsed.message) || text || `Supabase REST error (${res.status})`;
        throw new Error(msg);
    }
    return parsed;
}

async function storageRequest(path, { method = 'GET', body = null, headers = {} } = {}) {
    const cfg = getConfig();
    if (!cfg.configured) {
        throw new Error(cfg.error);
    }

    const res = await fetch(`${cfg.url}/storage/v1/${path}`, {
        method,
        headers: authHeaders(cfg.secretKey, headers),
        body: body || undefined,
    });
    return res;
}

function generatePhotoCode() {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const datePart = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
    const rand = Math.random().toString(16).slice(2, 10).toUpperCase().padEnd(8, '0');
    return `FACE-${datePart}-${rand}`;
}

function parseBody(req) {
    if (!req.body) return {};
    if (typeof req.body === 'string') {
        try {
            return JSON.parse(req.body);
        } catch (_) {
            return {};
        }
    }
    return req.body;
}

module.exports = {
    getConfig,
    restRequest,
    storageRequest,
    generatePhotoCode,
    parseBody,
};

