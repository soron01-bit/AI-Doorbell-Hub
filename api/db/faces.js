const {
    getConfig,
    restRequest,
    storageRequest,
    generatePhotoCode,
    parseBody,
} = require('../_supabase');

module.exports = async (req, res) => {
    const cfg = getConfig();
    if (!cfg.configured) {
        return res.status(503).json({ success: false, message: cfg.error });
    }

    if (req.method === 'GET') {
        try {
            const rows = await restRequest(
                'face_profiles?select=id,user_id,photo_code,photo_url,model_engine,embedding,created_at,' +
                'registered_users!inner(id,full_name,relation,phone,email,notes,is_active)&order=created_at.desc'
            );

            const faces = (rows || [])
                .filter((r) => r.registered_users && r.registered_users.is_active !== false)
                .map((r) => {
                    const u = r.registered_users || {};
                    let emb = r.embedding;
                    if (typeof emb === 'string') {
                        try {
                            emb = JSON.parse(emb);
                        } catch (_) {
                            emb = [];
                        }
                    }
                    const storagePath = r.photo_url || (r.photo_code ? `${r.photo_code}.jpg` : '');
                    return {
                        id: r.id,
                        user_id: r.user_id,
                        name: u.full_name || 'Unknown',
                        full_name: u.full_name || 'Unknown',
                        relation: u.relation || 'Family',
                        phone: u.phone || '',
                        email: u.email || '',
                        notes: u.notes || '',
                        photo_code: r.photo_code || '',
                        photo_url: storagePath,
                        model_engine: r.model_engine || 'faceapi',
                        descriptor: Array.isArray(emb) ? emb : [],
                        added_at: (r.created_at || '').slice(0, 19).replace('T', ' '),
                        image_url: storagePath
                            ? `/api/db/photo?path=${encodeURIComponent(storagePath)}`
                            : '',
                    };
                });

            return res.status(200).json(faces);
        } catch (err) {
            return res.status(500).json({ success: false, message: err.message });
        }
    }

    if (req.method === 'POST') {
        const body = parseBody(req);
        const fullName = String(body.full_name || body.name || '').trim();
        if (!fullName) {
            return res.status(400).json({ success: false, message: 'Full name is required.' });
        }
        if (!Array.isArray(body.embedding) || body.embedding.length !== 128) {
            return res.status(400).json({ success: false, message: 'Valid 128-D face embedding is required.' });
        }
        if (!body.image_base64 || typeof body.image_base64 !== 'string') {
            return res.status(400).json({ success: false, message: 'Cropped face image is required.' });
        }

        const photoCode = body.photo_code || generatePhotoCode();
        const storagePath = `${photoCode}.jpg`;
        const base64Data = body.image_base64.includes(',')
            ? body.image_base64.split(',', 2)[1]
            : body.image_base64;
        const imgBuffer = Buffer.from(base64Data, 'base64');

        let createdUserId = null;
        try {
            // 1. Upload face JPEG to Supabase Storage
            const uploadRes = await storageRequest(
                `object/${encodeURIComponent(cfg.bucket)}/${encodeURIComponent(storagePath)}`,
                {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'image/jpeg',
                        'x-upsert': 'true',
                    },
                    body: imgBuffer,
                }
            );
            if (!uploadRes.ok) {
                const errTxt = await uploadRes.text();
                throw new Error(`Storage upload failed: ${errTxt}`);
            }

            // 2. Insert registered_users record
            const userRows = await restRequest('registered_users', {
                method: 'POST',
                headers: { Prefer: 'return=representation' },
                body: {
                    full_name: fullName,
                    relation: String(body.relation || 'Family').trim(),
                    phone: String(body.phone || '').trim() || null,
                    email: String(body.email || '').trim() || null,
                    notes: String(body.notes || '').trim() || null,
                    is_active: true,
                },
            });
            const userRow = userRows && userRows[0];
            if (!userRow) throw new Error('Failed to create registered user.');
            createdUserId = userRow.id;

            // 3. Insert face_profiles record with unique photo_code + embedding
            const faceRows = await restRequest('face_profiles', {
                method: 'POST',
                headers: { Prefer: 'return=representation' },
                body: {
                    user_id: createdUserId,
                    photo_code: photoCode,
                    photo_url: storagePath,
                    model_engine: body.model_engine === 'sface' ? 'sface' : 'faceapi',
                    embedding: body.embedding,
                },
            });
            const faceRow = faceRows && faceRows[0];
            if (!faceRow) throw new Error('Failed to save face profile.');

            return res.status(200).json({
                success: true,
                face: {
                    id: faceRow.id,
                    user_id: createdUserId,
                    name: userRow.full_name,
                    full_name: userRow.full_name,
                    relation: userRow.relation || 'Family',
                    phone: userRow.phone || '',
                    email: userRow.email || '',
                    notes: userRow.notes || '',
                    photo_code: photoCode,
                    photo_url: storagePath,
                    model_engine: faceRow.model_engine,
                    descriptor: body.embedding,
                    added_at: (faceRow.created_at || '').slice(0, 19).replace('T', ' '),
                    image_url: `/api/db/photo?path=${encodeURIComponent(storagePath)}`,
                },
            });
        } catch (err) {
            // Rollback Storage & User if partial failure
            try {
                await storageRequest(`object/${encodeURIComponent(cfg.bucket)}`, {
                    method: 'DELETE',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ prefixes: [storagePath] }),
                });
            } catch (_) {}
            if (createdUserId) {
                try {
                    await restRequest(`registered_users?id=eq.${encodeURIComponent(createdUserId)}`, {
                        method: 'DELETE',
                    });
                } catch (_) {}
            }
            return res.status(500).json({ success: false, message: err.message });
        }
    }

    if (req.method === 'DELETE') {
        const id = req.query && req.query.id;
        if (!id) {
            return res.status(400).json({ success: false, message: 'Face ID is required.' });
        }
        try {
            const existing = await restRequest(
                `face_profiles?select=id,user_id,photo_code,photo_url&id=eq.${encodeURIComponent(id)}`
            );
            const row = existing && existing[0];
            if (!row) {
                return res.status(404).json({ success: false, message: 'Face profile not found.' });
            }

            await restRequest(`face_profiles?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' });

            const storagePath = row.photo_url || (row.photo_code ? `${row.photo_code}.jpg` : null);
            if (storagePath) {
                try {
                    await storageRequest(`object/${encodeURIComponent(cfg.bucket)}`, {
                        method: 'DELETE',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ prefixes: [storagePath] }),
                    });
                } catch (_) {}
            }

            if (row.user_id) {
                const remaining = await restRequest(
                    `face_profiles?select=id&user_id=eq.${encodeURIComponent(row.user_id)}&limit=1`
                );
                if (!remaining || remaining.length === 0) {
                    await restRequest(`registered_users?id=eq.${encodeURIComponent(row.user_id)}`, {
                        method: 'DELETE',
                    });
                }
            }

            return res.status(200).json({ success: true });
        } catch (err) {
            return res.status(500).json({ success: false, message: err.message });
        }
    }

    return res.status(405).json({ success: false, message: 'Method not allowed' });
};

