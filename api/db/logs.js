const { getConfig, restRequest, parseBody } = require('../_supabase');

module.exports = async (req, res) => {
    const cfg = getConfig();
    if (!cfg.configured) {
        return res.status(503).json({ success: false, message: cfg.error });
    }

    if (req.method === 'GET') {
        try {
            const rows = await restRequest(
                'doorbell_logs?select=id,event_type,matched_user_id,matched_face_id,matched_photo_code,' +
                'visitor_name,similarity_score,threshold_used,is_matched,justification,created_at' +
                '&order=created_at.desc&limit=50'
            );

            const logs = (rows || []).map((row) => {
                let timeStr = row.created_at || '';
                if (timeStr) {
                    const dt = new Date(timeStr);
                    if (!Number.isNaN(dt.getTime())) {
                        timeStr = dt.toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                        });
                    }
                }
                return {
                    id: row.id,
                    time: timeStr,
                    name: row.visitor_name,
                    type: row.event_type,
                    score: Number(Number(row.similarity_score || 0).toFixed(3)),
                    threshold: Number(Number(row.threshold_used || 0).toFixed(3)),
                    is_matched: Boolean(row.is_matched),
                    photo_code: row.matched_photo_code || '',
                    justification: row.justification || '',
                };
            });

            return res.status(200).json(logs);
        } catch (err) {
            return res.status(500).json({ success: false, message: err.message });
        }
    }

    if (req.method === 'POST') {
        const body = parseBody(req);
        try {
            const rows = await restRequest('doorbell_logs', {
                method: 'POST',
                headers: { Prefer: 'return=representation' },
                body: {
                    event_type: body.type || 'unknown',
                    matched_user_id: body.user_id || null,
                    matched_face_id: body.face_id || null,
                    matched_photo_code: body.photo_code || null,
                    visitor_name: body.name || 'Unknown',
                    similarity_score: Number(body.score || 0),
                    threshold_used: Number(body.threshold || 0.78),
                    is_matched: Boolean(body.is_matched),
                    justification: String(body.justification || ''),
                },
            });
            return res.status(200).json({ success: true, log: rows && rows[0] ? rows[0] : null });
        } catch (err) {
            return res.status(500).json({ success: false, message: err.message });
        }
    }

    if (req.method === 'DELETE') {
        try {
            await restRequest('doorbell_logs?id=neq.00000000-0000-0000-0000-000000000000', {
                method: 'DELETE',
            });
            return res.status(200).json({ success: true });
        } catch (err) {
            return res.status(500).json({ success: false, message: err.message });
        }
    }

    return res.status(405).json({ success: false, message: 'Method not allowed' });
};

