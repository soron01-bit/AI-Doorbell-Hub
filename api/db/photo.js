const { getConfig, storageRequest } = require('../_supabase');

module.exports = async (req, res) => {
    const cfg = getConfig();
    if (!cfg.configured) {
        return res.status(503).send(cfg.error);
    }

    const storagePath = req.query && req.query.path ? String(req.query.path) : '';
    if (!storagePath || storagePath.includes('..') || storagePath.includes('/')) {
        return res.status(400).send('Invalid photo path');
    }

    try {
        const storageRes = await storageRequest(
            `object/${encodeURIComponent(cfg.bucket)}/${encodeURIComponent(storagePath)}`
        );
        if (!storageRes.ok) {
            return res.status(404).send('Photo not found');
        }

        const buf = Buffer.from(await storageRes.arrayBuffer());
        res.setHeader('Content-Type', 'image/jpeg');
        res.setHeader('Cache-Control', 'public, max-age=3600');
        return res.status(200).send(buf);
    } catch (err) {
        return res.status(500).send(err.message);
    }
};

