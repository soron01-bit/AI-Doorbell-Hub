const { getConfig, restRequest } = require('../_supabase');

module.exports = async (req, res) => {
    const cfg = getConfig();
    if (!cfg.configured) {
        return res.status(200).json({
            ok: false,
            supabase_connected: false,
            supabase_error: cfg.error,
        });
    }

    try {
        await restRequest('registered_users?select=id&limit=1');
        return res.status(200).json({
            ok: true,
            supabase_connected: true,
            supabase_error: null,
        });
    } catch (err) {
        return res.status(200).json({
            ok: false,
            supabase_connected: false,
            supabase_error: err.message,
        });
    }
};
