const { getConfig, restRequest, parseBody } = require('../_supabase');

module.exports = async (req, res) => {
    if (req.method !== 'POST') {
        return res.status(405).json({ success: false, message: 'Method not allowed' });
    }

    const cfg = getConfig();
    if (!cfg.configured) {
        return res.status(503).json({ success: false, message: cfg.error });
    }

    const body = parseBody(req);
    if (!Array.isArray(body.embedding) || body.embedding.length !== 128) {
        return res.status(400).json({ success: false, message: 'Valid 128-D embedding required' });
    }

    try {
        const rows = await restRequest('rpc/match_face', {
            method: 'POST',
            body: {
                query_embedding: body.embedding,
                match_threshold: Number(body.threshold ?? 0.78),
                target_engine: body.target_engine === 'sface' ? 'sface' : 'faceapi',
                match_count: 1,
            },
        });
        return res.status(200).json({
            success: true,
            match: Array.isArray(rows) && rows.length > 0 ? rows[0] : null,
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
};

