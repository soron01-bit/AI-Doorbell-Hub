// ==========================================
// STATE & CONSTANTS
// ==========================================
let systemInitialized = false;
let cameraEnabled = true;
let backendMode = null; // 'server' | 'browser'
let activeLogFilter = 'all';
let memberSearchQuery = '';
let allFacesCache = [];
let allLogsCache = [];
let mirrorEnabled = false;

const MODEL_URL = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.15/model/';
const STORAGE_KEYS = {
    THEME: 'doorbell_theme_v1',
    SETTINGS: 'doorbell_settings_v1',
    FACES: 'doorbell_faces_v1',
    FACES_SEEDED: 'doorbell_faces_seeded_v1',
    LOGS: 'doorbell_logs_v1'
};

const DEFAULT_BROWSER_SETTINGS = {
    camera_source: 'default',
    recognition_threshold: 0.36,
    cooldown_period: 10,
    bell_enabled: true,
    video_rotation: 0,
    detection_delay: 1.5,
    camera_enabled: true,
    mirror_video: false
};

let browserSettings = { ...DEFAULT_BROWSER_SETTINGS };
let browserFaces = [];
let browserLogs = [];
let browserSupabaseEnabled = false;
let modelsLoadPromise = null;
let mediaStream = null;
let renderRafId = null;
let detectionInFlight = false;
let lastDetectionTime = 0;
let lastDetections = [];
let lastDetectionsAt = 0;
let lastFrameFps = 0;
let fpsFrameCount = 0;
let fpsWindowStart = performance.now();
let presenceStart = {};
let lastSeen = {};
let cooldowns = {};

const frameCanvas = document.createElement('canvas');
const frameCtx = frameCanvas.getContext('2d', { willReadFrequently: true });

// ==========================================
// DOM ELEMENTS
// ==========================================
const audioOverlay = document.getElementById('audio-overlay');
const btnInitialize = document.getElementById('btn-initialize');
const bellSound = document.getElementById('bell-sound');
const btnManualBell = document.getElementById('btn-manual-bell');
const btnToggleCamera = document.getElementById('btn-toggle-camera');
const btnToggleCameraText = document.getElementById('btn-toggle-camera-text');
const btnThemeToggle = document.getElementById('btn-theme-toggle');
const themeIconMoon = document.getElementById('theme-icon-moon');
const themeIconSun = document.getElementById('theme-icon-sun');
const btnQuickCapture = document.getElementById('btn-quick-capture');
const btnFullscreen = document.getElementById('btn-fullscreen');
const btnMirrorVideo = document.getElementById('btn-mirror-video');

let pendingCaptureDataUrl = null;

const statusText = document.getElementById('status-text');
const statusBadge = document.querySelector('.status-badge');
const engineBadge = document.getElementById('engine-badge');
const dbBadge = document.getElementById('db-badge');
const liveTag = document.getElementById('live-tag');

const statMembers = document.getElementById('stat-members');
const statFamily = document.getElementById('stat-family');
const statUnknown = document.getElementById('stat-unknown');
const statEvents = document.getElementById('stat-events');

const formSettings = document.getElementById('form-settings');
const cameraSourceInput = document.getElementById('camera-source');
const cameraPresetSelect = document.getElementById('camera-preset');
const cameraHelpText = document.getElementById('camera-help-text');
const thresholdInput = document.getElementById('threshold');
const thresholdVal = document.getElementById('threshold-val');
const cooldownInput = document.getElementById('cooldown');
const bellEnabledCheckbox = document.getElementById('bell-enabled');
const videoRotationSelect = document.getElementById('video-rotation');
const detectionDelayInput = document.getElementById('detection-delay');

const tabBtns = document.querySelectorAll('.tab-btn');
const tabContents = document.querySelectorAll('.tab-content');
const formRegCapture = document.getElementById('form-register-capture');
const formRegUpload = document.getElementById('form-register-upload');
const regFullName = document.getElementById('reg-full-name');
const regRelation = document.getElementById('reg-relation');
const regPhone = document.getElementById('reg-phone');
const regEmail = document.getElementById('reg-email');
const regNotes = document.getElementById('reg-notes');
const regFile = document.getElementById('reg-file');
const fileUploadLabel = document.querySelector('.file-upload-label');
const capturePreviewWrap = document.getElementById('capture-preview-wrap');
const capturePreviewImg = document.getElementById('capture-preview-img');
const btnClearCapture = document.getElementById('btn-clear-capture');
const uploadPreviewWrap = document.getElementById('upload-preview-wrap');
const uploadPreviewImg = document.getElementById('upload-preview-img');
const uploadPreviewName = document.getElementById('upload-preview-name');

const membersList = document.getElementById('members-list');
const memberCount = document.getElementById('member-count');
const memberSearch = document.getElementById('member-search');
const logsContainer = document.getElementById('logs-container');
const logFilters = document.getElementById('log-filters');
const btnClearLogs = document.getElementById('btn-clear-logs');

const videoCard = document.getElementById('video-card');
const videoFeed = document.getElementById('video-feed');
const webcamVideo = document.getElementById('webcam-video');
const overlayCanvas = document.getElementById('overlay-canvas');
const overlayCtx = overlayCanvas.getContext('2d');
const videoPlaceholder = document.getElementById('video-placeholder');
const placeholderTitle = document.getElementById('placeholder-title');
const placeholderSubtitle = document.getElementById('placeholder-subtitle');
const videoContainer = document.querySelector('.video-container');

const toastContainer = document.getElementById('toast-container');
const confirmModal = document.getElementById('confirm-modal');
const confirmTitle = document.getElementById('confirm-title');
const confirmMessage = document.getElementById('confirm-message');
const confirmOk = document.getElementById('confirm-ok');
const confirmCancel = document.getElementById('confirm-cancel');

// ==========================================
// THEME, TOASTS & MODAL HELPERS
// ==========================================
function initTheme() {
    let saved = null;
    try {
        saved = localStorage.getItem(STORAGE_KEYS.THEME);
    } catch (_) { }

    const preferredDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    applyTheme(saved || (preferredDark ? 'dark' : 'light'));
}

function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    if (theme === 'dark') {
        themeIconMoon.classList.add('hidden');
        themeIconSun.classList.remove('hidden');
    } else {
        themeIconSun.classList.add('hidden');
        themeIconMoon.classList.remove('hidden');
    }
    try {
        localStorage.setItem(STORAGE_KEYS.THEME, theme);
    } catch (_) { }
}

btnThemeToggle.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme') || 'light';
    applyTheme(current === 'dark' ? 'light' : 'dark');
});

function showToast(message, type = 'info') {
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.innerHTML = `<span class="toast-msg">${escapeHTML(message)}</span>`;
    toastContainer.appendChild(toast);

    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateX(12px)';
        toast.style.transition = 'all 0.25s ease';
        setTimeout(() => toast.remove(), 250);
    }, 3400);
}

function showConfirm({ title = 'Confirm Action', message = 'Are you sure?', okText = 'Confirm' }) {
    return new Promise((resolve) => {
        confirmTitle.textContent = title;
        confirmMessage.textContent = message;
        confirmOk.textContent = okText;
        confirmModal.classList.remove('hidden');

        const cleanup = (result) => {
            confirmModal.classList.add('hidden');
            confirmOk.removeEventListener('click', onOk);
            confirmCancel.removeEventListener('click', onCancel);
            confirmModal.removeEventListener('click', onBackdrop);
            resolve(result);
        };

        const onOk = () => cleanup(true);
        const onCancel = () => cleanup(false);
        const onBackdrop = (e) => {
            if (e.target === confirmModal) cleanup(false);
        };

        confirmOk.addEventListener('click', onOk);
        confirmCancel.addEventListener('click', onCancel);
        confirmModal.addEventListener('click', onBackdrop);
    });
}

initTheme();

// ==========================================
// BACKEND MODE DETECTION & STARTUP
// ==========================================
async function detectBackendMode() {
    if (backendMode) return backendMode;
    try {
        const res = await fetch('/api/settings', { method: 'GET' });
        const contentType = res.headers.get('content-type') || '';
        if (res.ok && contentType.includes('application/json')) {
            backendMode = 'server';
            engineBadge.textContent = 'Local AI Server';
            return backendMode;
        }
    } catch (_) { }
    backendMode = 'browser';
    engineBadge.textContent = 'Browser AI Engine';
    return backendMode;
}

btnInitialize.addEventListener('click', async () => {
    bellSound.volume = 0.5;
    bellSound.play().then(() => {
        bellSound.pause();
        bellSound.currentTime = 0;
    }).catch(() => { });

    audioOverlay.classList.remove('active');
    systemInitialized = true;

    const mode = await detectBackendMode();
    if (mode === 'server') {
        fetch('/api/settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ camera_enabled: true })
        })
            .then(res => res.json())
            .then(() => startServerDashboard())
            .catch(err => {
                console.error('Failed to auto-enable camera on startup:', err);
                startServerDashboard();
            });
    } else {
        await startBrowserDashboard();
    }
});

// ==========================================
// SHARED UI EVENT LISTENERS
// ==========================================
tabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
        tabBtns.forEach(b => b.classList.remove('active'));
        tabContents.forEach(c => c.classList.remove('active'));

        btn.classList.add('active');
        document.getElementById(btn.getAttribute('data-tab')).classList.add('active');
    });
});

cameraPresetSelect.addEventListener('change', () => {
    const val = cameraPresetSelect.value;
    if (val !== 'ip') {
        cameraSourceInput.value = val;
    } else {
        cameraSourceInput.value = '';
        cameraSourceInput.focus();
    }
});

thresholdInput.addEventListener('input', () => {
    thresholdVal.textContent = thresholdInput.value;
});

regFile.addEventListener('change', (e) => {
    if (e.target.files.length > 0) {
        const file = e.target.files[0];
        fileUploadLabel.textContent = file.name;
        const previewUrl = URL.createObjectURL(file);
        uploadPreviewImg.onload = () => URL.revokeObjectURL(previewUrl);
        uploadPreviewImg.src = previewUrl;
        uploadPreviewName.textContent = file.name;
        uploadPreviewWrap.classList.remove('hidden');
    } else {
        resetUploadPreview();
    }
});

function resetUploadPreview() {
    fileUploadLabel.textContent = 'Browse Files...';
    uploadPreviewWrap.classList.add('hidden');
    uploadPreviewImg.src = '';
    uploadPreviewName.textContent = '';
}

memberSearch.addEventListener('input', (e) => {
    memberSearchQuery = e.target.value.trim().toLowerCase();
    renderFacesGallery(allFacesCache);
});

logFilters.addEventListener('click', (e) => {
    const pill = e.target.closest('.filter-pill');
    if (!pill) return;

    logFilters.querySelectorAll('.filter-pill').forEach(p => p.classList.remove('active'));
    pill.classList.add('active');
    activeLogFilter = pill.getAttribute('data-filter') || 'all';
    renderLogs(allLogsCache);
});

btnToggleCamera.addEventListener('click', async () => {
    const nextState = !cameraEnabled;

    if (backendMode === 'server') {
        fetch('/api/settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ camera_enabled: nextState })
        })
            .then(res => res.json())
            .then(result => {
                if (result.success) {
                    cameraEnabled = nextState;
                    updateToggleButtonUI(cameraEnabled);
                    updateServerStatus();
                    showToast(cameraEnabled ? 'Camera feed started' : 'Camera feed paused', 'info');
                }
            })
            .catch(err => console.error('Failed to toggle camera:', err));
    } else {
        cameraEnabled = nextState;
        browserSettings.camera_enabled = nextState;
        saveBrowserSettings();
        updateToggleButtonUI(cameraEnabled);
        if (cameraEnabled) {
            await startBrowserCamera();
        } else {
            stopBrowserCamera();
            showToast('Camera feed paused', 'info');
        }
    }
});

btnMirrorVideo.addEventListener('click', () => {
    mirrorEnabled = !mirrorEnabled;
    browserSettings.mirror_video = mirrorEnabled;
    saveBrowserSettings();
    updateMirrorButtonUI();
});

function updateMirrorButtonUI() {
    btnMirrorVideo.querySelector('span').textContent = mirrorEnabled ? 'Mirror: On' : 'Mirror: Off';
}

async function grabLiveFrameDataUrl() {
    if (backendMode === 'browser') {
        if (!mediaStream || !cameraEnabled || !drawRotatedVideoFrame()) {
            return null;
        }
        return frameCanvas.toDataURL('image/jpeg', 0.92);
    }

    if (backendMode === 'server') {
        const res = await fetch('/api/camera/snapshot');
        if (!res.ok) return null;
        const blob = await res.blob();
        return await new Promise((resolve) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(reader.result);
            reader.readAsDataURL(blob);
        });
    }
    return null;
}

function clearPendingCapture() {
    pendingCaptureDataUrl = null;
    if (capturePreviewWrap) capturePreviewWrap.classList.add('hidden');
    if (capturePreviewImg) capturePreviewImg.src = '';
}

if (btnClearCapture) {
    btnClearCapture.addEventListener('click', clearPendingCapture);
}

btnQuickCapture.addEventListener('click', async () => {
    try {
        const dataUrl = await grabLiveFrameDataUrl();
        if (!dataUrl) {
            showToast('Start the camera stream first to capture a face', 'info');
            return;
        }

        // Switch to Capture Live tab
        tabBtns.forEach(b => b.classList.remove('active'));
        tabContents.forEach(c => c.classList.remove('active'));
        document.querySelector('[data-tab="tab-capture"]').classList.add('active');
        document.getElementById('tab-capture').classList.add('active');

        pendingCaptureDataUrl = dataUrl;
        capturePreviewImg.src = dataUrl;
        capturePreviewWrap.classList.remove('hidden');

        // If user already entered Full Name, immediately generate unique code and save to Supabase
        if (regFullName.value.trim()) {
            formRegCapture.requestSubmit();
        } else {
            regFullName.focus();
            showToast('Face frame captured in memory! Enter Full Name and click Save to Supabase.', 'info');
        }
    } catch (_) {
        showToast('Could not capture live frame from camera', 'error');
    }
});

btnFullscreen.addEventListener('click', () => {
    if (!document.fullscreenElement) {
        videoCard.requestFullscreen?.().catch(() => { });
    } else {
        document.exitFullscreen?.().catch(() => { });
    }
});

function updateToggleButtonUI(isEnabled) {
    if (isEnabled) {
        btnToggleCamera.classList.remove('stopped');
        btnToggleCameraText.textContent = 'Stop Camera Feed';
        btnToggleCamera.querySelector('svg').innerHTML = `
            <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
            <rect x="9" y="9" width="6" height="6"/>
        `;
    } else {
        btnToggleCamera.classList.add('stopped');
        btnToggleCameraText.textContent = 'Start Camera Feed';
        btnToggleCamera.querySelector('svg').innerHTML = `
            <polygon points="5 3 19 12 5 21 5 3"/>
        `;
    }
}

function setLiveBadge(isActive) {
    if (isActive) {
        liveTag.textContent = 'LIVE';
        liveTag.classList.remove('standby');
    } else {
        liveTag.textContent = 'STANDBY';
        liveTag.classList.add('standby');
    }
}

btnManualBell.addEventListener('click', () => {
    if (backendMode === 'server') {
        fetch('/api/trigger_bell', { method: 'POST' })
            .then(res => res.json())
            .then(() => showToast('Manual doorbell chime triggered', 'info'))
            .catch(err => console.error('Error triggering bell manually:', err));
    } else {
        playChimeEffect();
        addBrowserLog({
            id: generateId(),
            time: formatCurrentTime(),
            name: 'Manual Bell Button',
            type: 'manual',
            score: 1.0
        });
        showToast('Manual doorbell chime triggered', 'info');
    }
});

btnClearLogs.addEventListener('click', async () => {
    if (allLogsCache.length === 0) return;

    const ok = await showConfirm({
        title: 'Clear Activity Timeline',
        message: 'Remove all recorded doorbell events from the timeline?',
        okText: 'Clear Logs'
    });
    if (!ok) return;

    if (backendMode === 'server') {
        try {
            await fetch('/api/logs', { method: 'DELETE' });
        } catch (err) {
            console.error('Failed to clear server logs:', err);
        }
    } else if (browserSupabaseEnabled) {
        try {
            await fetch('/api/db/logs', { method: 'DELETE' });
            browserLogs = [];
        } catch (err) {
            console.error('Failed to clear Supabase logs:', err);
        }
    } else {
        browserLogs = [];
        saveBrowserLogs();
    }
    renderLogs([]);
    showToast('Activity timeline cleared', 'info');
});

// ==========================================
// SERVER MODE (Flask Backend)
// ==========================================
function startServerDashboard() {
    loadServerSettings();
    loadServerFaces();
    loadServerLogs();
    setupSSE();
    setInterval(updateServerStatus, 3000);
}

function loadServerSettings() {
    fetch('/api/settings')
        .then(res => res.json())
        .then(data => {
            cameraSourceInput.value = data.camera_source;
            thresholdInput.value = data.recognition_threshold;
            thresholdVal.textContent = data.recognition_threshold;
            cooldownInput.value = data.cooldown_period;
            bellEnabledCheckbox.checked = data.bell_enabled;
            videoRotationSelect.value = data.video_rotation || 0;
            detectionDelayInput.value = data.detection_delay !== undefined ? data.detection_delay : 1.5;

            applyRotationClass(data.video_rotation || 0);

            if (data.camera_source === '0' || data.camera_source === '1') {
                cameraPresetSelect.value = data.camera_source;
            } else {
                cameraPresetSelect.value = 'ip';
            }

            cameraEnabled = data.camera_enabled;
            updateToggleButtonUI(cameraEnabled);
            updateServerConnectionUI(data.camera_active, data.fps);
            updateDbBadge(data.supabase_connected, data.supabase_error);
        })
        .catch(err => console.error('Failed to load settings:', err));
}

function updateDbBadge(connected, errorMsg) {
    if (!dbBadge) return;
    dbBadge.classList.remove('connected', 'warning');
    if (connected) {
        dbBadge.textContent = 'Supabase Connected';
        dbBadge.classList.add('connected');
        dbBadge.title = 'Connected to Supabase PostgreSQL + pgvector + Storage';
    } else if (errorMsg) {
        dbBadge.textContent = 'DB Setup Required';
        dbBadge.classList.add('warning');
        dbBadge.title = errorMsg;
    } else {
        dbBadge.textContent = 'Local DB';
        dbBadge.title = 'Running with local storage';
    }
}

function updateServerStatus() {
    fetch('/api/settings')
        .then(res => res.json())
        .then(data => {
            updateServerConnectionUI(data.camera_active, data.fps);
            updateDbBadge(data.supabase_connected, data.supabase_error);
        })
        .catch(() => updateServerConnectionUI(false, 0));
}

function updateServerConnectionUI(isActive, fps) {
    overlayCanvas.classList.add('hidden');
    setLiveBadge(isActive);
    if (isActive) {
        statusText.textContent = `Connected (${fps} FPS)`;
        statusBadge.classList.remove('disconnected');
        videoFeed.classList.remove('hidden');
        videoPlaceholder.classList.add('hidden');

        if (!videoFeed.src.includes('/video_feed')) {
            videoFeed.src = '/video_feed';
        }
    } else {
        statusText.textContent = 'Disconnected';
        statusBadge.classList.add('disconnected');
        videoFeed.classList.add('hidden');
        videoPlaceholder.classList.remove('hidden');
        videoFeed.src = '';
    }
}

function loadServerFaces() {
    fetch('/api/faces')
        .then(res => res.json())
        .then(renderFacesGallery)
        .catch(err => console.error('Failed to load faces:', err));
}

function loadServerLogs() {
    fetch('/api/logs')
        .then(res => res.json())
        .then(renderLogs)
        .catch(err => console.error('Failed to load logs:', err));
}

function setupSSE() {
    const sse = new EventSource('/api/events');

    sse.onmessage = function (e) {
        const data = JSON.parse(e.data);
        if (data.type === 'init') return;

        loadServerLogs();

        if (bellEnabledCheckbox.checked && data.type === 'registered') {
            playChimeEffect();
        }
    };

    sse.onerror = function () {
        setTimeout(setupSSE, 5000);
    };
}

// ==========================================
// BROWSER AI MODE (Vercel / Static Hosting)
// ==========================================
async function checkVercelSupabase() {
    try {
        const res = await fetch('/api/db/health');
        const contentType = res.headers.get('content-type') || '';
        if (!res.ok || !contentType.includes('application/json')) {
            return { connected: false, error: null };
        }
        const data = await res.json();
        return {
            connected: Boolean(data.supabase_connected),
            error: data.supabase_error || null
        };
    } catch (_) {
        return { connected: false, error: null };
    }
}

async function startBrowserDashboard() {
    if (dbBadge) {
        dbBadge.textContent = 'Browser Storage';
        dbBadge.classList.remove('connected', 'warning');
        dbBadge.title = 'Using browser localStorage in static Vercel mode';
    }
    loadBrowserSettings();
    loadBrowserFaces();
    loadBrowserLogs();
    configureBrowserCameraInputs();

    btnMirrorVideo.classList.remove('hidden');
    updateMirrorButtonUI();

    browserSettings.camera_enabled = true;
    cameraEnabled = true;
    saveBrowserSettings();
    updateToggleButtonUI(true);

    const dbHealth = await checkVercelSupabase();
    browserSupabaseEnabled = dbHealth.connected;
    updateDbBadge(dbHealth.connected, dbHealth.error);

    try {
        statusText.textContent = 'Loading AI Models...';
        statusBadge.classList.remove('disconnected');
        await ensureBrowserModelsLoaded();
        await seedDefaultBrowserFaces();
        await loadBrowserFaces();
        await loadBrowserLogs();
        if (!browserSupabaseEnabled) {
            await seedDefaultBrowserFaces();
        }
        await startBrowserCamera();
    } catch (err) {
        console.error('Browser AI initialization failed:', err);
        showVideoPlaceholder('AI Initialization Failed', err.message || 'Could not load face recognition models.');
        statusText.textContent = 'Model Load Error';
        statusBadge.classList.add('disconnected');
        setLiveBadge(false);
        showToast(err.message || 'Failed to load AI models', 'error');
    }
}

function loadBrowserSettings() {
    try {
        const raw = localStorage.getItem(STORAGE_KEYS.SETTINGS);
        if (raw) {
            browserSettings = { ...DEFAULT_BROWSER_SETTINGS, ...JSON.parse(raw) };
        }
    } catch (_) {
        browserSettings = { ...DEFAULT_BROWSER_SETTINGS };
    }

    cameraSourceInput.value = browserSettings.camera_source || 'default';
    thresholdInput.value = browserSettings.recognition_threshold;
    thresholdVal.textContent = browserSettings.recognition_threshold;
    cooldownInput.value = browserSettings.cooldown_period;
    bellEnabledCheckbox.checked = browserSettings.bell_enabled;
    videoRotationSelect.value = browserSettings.video_rotation || 0;
    detectionDelayInput.value = browserSettings.detection_delay;
    mirrorEnabled = Boolean(browserSettings.mirror_video);
    applyRotationClass(browserSettings.video_rotation || 0);
}

function saveBrowserSettings() {
    try {
        localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(browserSettings));
    } catch (_) { }
}

function configureBrowserCameraInputs() {
    if (cameraHelpText) {
        cameraHelpText.innerHTML = 'Select a browser webcam from the dropdown (permission required) or keep <code>default</code>.';
    }
    refreshBrowserCameraList();
}

async function refreshBrowserCameraList() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
    try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const videoDevices = devices.filter(d => d.kind === 'videoinput');

        cameraPresetSelect.innerHTML = '';
        const defaultOpt = document.createElement('option');
        defaultOpt.value = 'default';
        defaultOpt.textContent = 'Default Webcam';
        cameraPresetSelect.appendChild(defaultOpt);

        videoDevices.forEach((dev, idx) => {
            const opt = document.createElement('option');
            opt.value = dev.deviceId || 'default';
            opt.textContent = dev.label || `Camera ${idx + 1}`;
            cameraPresetSelect.appendChild(opt);
        });

        const matchingOption = Array.from(cameraPresetSelect.options).find(o => o.value === cameraSourceInput.value);
        cameraPresetSelect.value = matchingOption ? cameraSourceInput.value : 'default';
    } catch (_) { }
}

async function waitForFaceApi(timeoutMs = 15000) {
    const start = performance.now();
    while (typeof window.faceapi === 'undefined') {
        if (performance.now() - start > timeoutMs) {
            throw new Error('Face recognition library failed to load from CDN.');
        }
        await new Promise(r => setTimeout(r, 100));
    }
    return window.faceapi;
}

async function ensureBrowserModelsLoaded() {
    if (modelsLoadPromise) return modelsLoadPromise;

    modelsLoadPromise = (async () => {
        const api = await waitForFaceApi();
        await Promise.all([
            api.nets.ssdMobilenetv1.loadFromUri(MODEL_URL),
            api.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
            api.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
            api.nets.faceRecognitionNet.loadFromUri(MODEL_URL)
        ]);
    })();

    try {
        await modelsLoadPromise;
    } catch (err) {
        modelsLoadPromise = null;
        throw err;
    }
}

function getSsdDetectorOptions() {
    return new window.faceapi.SsdMobilenetv1Options({
        minConfidence: 0.42
    });
}

function getTinyDetectorOptions() {
    return new window.faceapi.TinyFaceDetectorOptions({
        inputSize: 320,
        scoreThreshold: 0.45
        inputSize: 416,
        scoreThreshold: 0.28
    });
}

function loadBrowserFaces() {
    async function detectAllFacesRobust(inputEl) {
        let detections = await window.faceapi
            .detectAllFaces(inputEl, getSsdDetectorOptions())
            .withFaceLandmarks()
            .withFaceDescriptors();

        if (!detections || detections.length === 0) {
            detections = await window.faceapi
                .detectAllFaces(inputEl, getTinyDetectorOptions())
                .withFaceLandmarks()
                .withFaceDescriptors();
        }
        return detections || [];
    }

    async function detectSingleFaceRobust(inputEl) {
        let det = await window.faceapi
            .detectSingleFace(inputEl, getSsdDetectorOptions())
            .withFaceLandmarks()
            .withFaceDescriptor();

        if (!det) {
            det = await window.faceapi
                .detectSingleFace(inputEl, getTinyDetectorOptions())
                .withFaceLandmarks()
                .withFaceDescriptor();
        }
        return det;
    }

    function normalizeVector(vec) {
        const arr = Array.from(vec || []);
        let sumSq = 0;
        for (let i = 0; i < arr.length; i++) {
            sumSq += arr[i] * arr[i];
        }
        const norm = Math.sqrt(sumSq);
        if (!Number.isFinite(norm) || norm <= 1e-6) return arr;
        return arr.map(v => v / norm);
    }

    function cosineSimilarity(a, b) {
        if (!a || !b || a.length !== b.length) return 0;
        let dot = 0;
        let na = 0;
        let nb = 0;
        for (let i = 0; i < a.length; i++) {
            dot += a[i] * b[i];
            na += a[i] * a[i];
            nb += b[i] * b[i];
        }
        const denom = Math.sqrt(na) * Math.sqrt(nb);
        return denom > 1e-6 ? Math.max(0, dot / denom) : 0;
    }

    async function loadBrowserFaces() {
        if (browserSupabaseEnabled) {
            try {
                const res = await fetch('/api/db/faces');
                if (res.ok) {
                    const rows = await res.json();
                    browserFaces = Array.isArray(rows) ? rows : [];
                    // For profiles registered via Python SFace, compute browser faceapi descriptor on the fly from their photo
                    for (const face of browserFaces) {
                        if ((face.model_engine !== 'faceapi' || !Array.isArray(face.descriptor) || face.descriptor.length !== 128) && face.image_url) {
                            try {
                                const img = await loadImageElement(face.image_url);
                                const det = await detectSingleFaceRobust(img);
                                if (det) {
                                    face.descriptor = normalizeVector(det.descriptor);
                                    face.model_engine = 'faceapi';
                                }
                            } catch (_) { }
                        } else if (Array.isArray(face.descriptor) && face.descriptor.length === 128) {
                            face.descriptor = normalizeVector(face.descriptor);
                        }
                    }
                    renderFacesGallery(browserFaces);
                    return;
                }
            } catch (err) {
                console.warn('Failed to load faces from Vercel Supabase API:', err);
            }
        }

        try {
            const raw = localStorage.getItem(STORAGE_KEYS.FACES);
            browserFaces = raw ? JSON.parse(raw) : [];
        } catch (_) {
            browserFaces = [];
        }
        renderFacesGallery(browserFaces);
    }

    function saveBrowserFaces() {
        localStorage.setItem(STORAGE_KEYS.FACES, JSON.stringify(browserFaces));
        if (!browserSupabaseEnabled) {
            try {
                localStorage.setItem(STORAGE_KEYS.FACES, JSON.stringify(browserFaces));
            } catch (_) { }
        }
        renderFacesGallery(browserFaces);
    }

    async function seedDefaultBrowserFaces() {
        if (localStorage.getItem(STORAGE_KEYS.FACES_SEEDED)) return;
        localStorage.setItem(STORAGE_KEYS.FACES_SEEDED, '1');

        if (browserFaces.length > 0) return;

        try {
            const res = await fetch('/static/registered_faces/registry.json');
            if (!res.ok) return;
            const metadata = await res.json();
            if (!Array.isArray(metadata) || metadata.length === 0) return;

            const options = getTinyDetectorOptions();
            for (const item of metadata) {
                const imgUrl = `/static/registered_faces/${item.id}.jpg`;
                try {
                    const img = await loadImageElement(imgUrl);
                    const detection = await window.faceapi
                        .detectSingleFace(img, options)
                        .withFaceLandmarks()
                        .withFaceDescriptor();

                    if (detection) {
                        browserFaces.push({
                            id: item.id,
                            name: item.name,
                            added_at: item.added_at || formatTimestamp(),
                            image_url: imgUrl,
                            descriptor: Array.from(detection.descriptor)
                        });
                    }
                } catch (_) { }
            }
            if (browserFaces.length > 0) {
                saveBrowserFaces();
            }
        } catch (_) { }
    }

    function loadImageElement(src) {
        return new Promise((resolve, reject) => {
            const img = new Image();
            img.crossOrigin = 'anonymous';
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error(`Failed to load image: ${src}`));
            img.src = src;
        });
    }

    function loadBrowserLogs() {
        async function loadBrowserLogs() {
            if (browserSupabaseEnabled) {
                try {
                    const res = await fetch('/api/db/logs');
                    if (res.ok) {
                        const rows = await res.json();
                        browserLogs = Array.isArray(rows) ? rows : [];
                        renderLogs(browserLogs);
                        return;
                    }
                } catch (err) {
                    console.warn('Failed to load logs from Vercel Supabase API:', err);
                }
            }

            try {
                const raw = localStorage.getItem(STORAGE_KEYS.LOGS);
                browserLogs = raw ? JSON.parse(raw) : [];
            } catch (_) {
                browserLogs = [];
            }
            renderLogs(browserLogs);
        }

        function saveBrowserLogs() {
            if (browserSupabaseEnabled) return;
            try {
                localStorage.setItem(STORAGE_KEYS.LOGS, JSON.stringify(browserLogs.slice(0, 50)));
            } catch (_) { }
        }

        function addBrowserLog(entry) {
            async function addBrowserLog(entry) {
                browserLogs.unshift(entry);
                if (browserLogs.length > 50) {
                    browserLogs = browserLogs.slice(0, 50);
                }
                saveBrowserLogs();
                renderLogs(browserLogs);

                if (browserSupabaseEnabled) {
                    try {
                        await fetch('/api/db/logs', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify(entry)
                        });
                    } catch (_) { }
                } else {
                    saveBrowserLogs();
                }
            }

            async function startBrowserCamera() {
                stopBrowserCamera(false);

                if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
                    showVideoPlaceholder('Camera Not Supported', 'Your browser requires HTTPS to access the webcam.');
                    statusText.textContent = 'Camera Unsupported';
                    statusBadge.classList.add('disconnected');
                    setLiveBadge(false);
                    return;
                }

                const src = (browserSettings.camera_source || 'default').trim();
                const videoConstraints = {
                    width: { ideal: 1280 },
                    height: { ideal: 720 }
                };
                if (src && src !== 'default' && src !== '0' && src !== '1' && !src.startsWith('http')) {
                    videoConstraints.deviceId = { exact: src };
                } else {
                    videoConstraints.facingMode = 'user';
                }

                try {
                    mediaStream = await navigator.mediaDevices.getUserMedia({
                        video: videoConstraints,
                        audio: false
                    });
                    webcamVideo.srcObject = mediaStream;
                    await webcamVideo.play();

                    refreshBrowserCameraList();

                    videoFeed.classList.add('hidden');
                    videoPlaceholder.classList.add('hidden');
                    overlayCanvas.classList.remove('hidden');
                    setLiveBadge(true);

                    fpsFrameCount = 0;
                    fpsWindowStart = performance.now();
                    lastDetections = [];
                    presenceStart = {};
                    lastSeen = {};

                    statusText.textContent = 'Connected (0.0 FPS)';
                    statusBadge.classList.remove('disconnected');

                    startBrowserRenderLoop();
                } catch (err) {
                    console.error('Webcam access error:', err);
                    let msg = 'Allow camera permission in your browser to start monitoring.';
                    if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
                        msg = 'No webcam device was found on this device.';
                    } else if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
                        msg = 'Camera permission denied. Allow access and click Start Camera Feed.';
                    }
                    showVideoPlaceholder('Camera Unavailable', msg);
                    statusText.textContent = 'Disconnected';
                    statusBadge.classList.add('disconnected');
                    setLiveBadge(false);
                    showToast(msg, 'error');
                }
            }

            function stopBrowserCamera(updateUi = true) {
                if (renderRafId !== null) {
                    cancelAnimationFrame(renderRafId);
                    renderRafId = null;
                }
                if (mediaStream) {
                    mediaStream.getTracks().forEach(track => track.stop());
                    mediaStream = null;
                }
                webcamVideo.srcObject = null;
                lastDetections = [];

                if (updateUi) {
                    overlayCanvas.classList.add('hidden');
                    showVideoPlaceholder('Camera Stream Disconnected', 'Click "Start Camera Feed" to resume monitoring');
                    statusText.textContent = 'Disconnected';
                    statusBadge.classList.add('disconnected');
                    setLiveBadge(false);
                }
            }

            function showVideoPlaceholder(title, subtitle) {
                placeholderTitle.textContent = title;
                placeholderSubtitle.textContent = subtitle;
                videoPlaceholder.classList.remove('hidden');
            }

            function drawRotatedVideoFrame() {
                const vw = webcamVideo.videoWidth;
                const vh = webcamVideo.videoHeight;
                if (!vw || !vh) return false;

                const rot = parseInt(browserSettings.video_rotation || 0, 10);
                const swapDims = (rot === 90 || rot === 270);
                const targetW = swapDims ? vh : vw;
                const targetH = swapDims ? vw : vh;

                if (frameCanvas.width !== targetW || frameCanvas.height !== targetH) {
                    frameCanvas.width = targetW;
                    frameCanvas.height = targetH;
                }

                frameCtx.save();
                frameCtx.clearRect(0, 0, targetW, targetH);
                frameCtx.translate(targetW / 2, targetH / 2);
                if (mirrorEnabled) {
                    frameCtx.scale(-1, 1);
                }
                frameCtx.rotate((rot * Math.PI) / 180);
                frameCtx.drawImage(webcamVideo, -vw / 2, -vh / 2, vw, vh);
                frameCtx.restore();
                return true;
            }

            function startBrowserRenderLoop() {
                const loop = (now) => {
                    if (!mediaStream || !cameraEnabled) return;

                    if (webcamVideo.readyState >= 2 && drawRotatedVideoFrame()) {
                        const w = frameCanvas.width;
                        const h = frameCanvas.height;

                        if (overlayCanvas.width !== w || overlayCanvas.height !== h) {
                            overlayCanvas.width = w;
                            overlayCanvas.height = h;
                        }

                        overlayCtx.drawImage(frameCanvas, 0, 0, w, h);
                        drawDetectionsOverlay(overlayCtx);

                        fpsFrameCount++;
                        const fpsElapsed = (now - fpsWindowStart) / 1000;
                        if (fpsElapsed >= 1.0) {
                            lastFrameFps = fpsFrameCount / fpsElapsed;
                            fpsFrameCount = 0;
                            fpsWindowStart = now;
                            statusText.textContent = `Connected (${lastFrameFps.toFixed(1)} FPS)`;
                        }

                        if (!detectionInFlight && now - lastDetectionTime >= 140) {
                            lastDetectionTime = now;
                            runBrowserFaceDetection();
                        }
                    }

                    renderRafId = requestAnimationFrame(loop);
                };

                renderRafId = requestAnimationFrame(loop);
            }

            async function runBrowserFaceDetection() {
                if (!window.faceapi || !mediaStream || !cameraEnabled) return;
                detectionInFlight = true;

                try {
                    const snap = document.createElement('canvas');
                    snap.width = frameCanvas.width;
                    snap.height = frameCanvas.height;
                    snap.getContext('2d').drawImage(frameCanvas, 0, 0);

                    const detections = await window.faceapi
                        .detectAllFaces(snap, getTinyDetectorOptions())
                        .withFaceLandmarks()
                        .withFaceDescriptors();
                    const detections = await detectAllFacesRobust(snap);

                    const nowSec = performance.now() / 1000;
                    const threshold = parseFloat(browserSettings.recognition_threshold || 0.36);
                    const maxDistance = Math.max(0.22, 0.82 - threshold * 0.6);
                    const minCosSim = Math.min(0.95, 0.72 + threshold * 0.22);
                    const delay = parseFloat(browserSettings.detection_delay !== undefined ? browserSettings.detection_delay : 1.5);

                    const detectedNamesThisFrame = new Set();
                    const mapped = [];

                    for (const det of detections) {
                        const box = det.detection.box;
                        const queryVec = normalizeVector(det.descriptor);
                        let bestFace = null;
                        let bestDist = Infinity;
                        let bestScore = 0;

                        for (const face of browserFaces) {
                            if (!face.descriptor || face.descriptor.length !== det.descriptor.length) continue;
                            const dist = window.faceapi.euclideanDistance(det.descriptor, face.descriptor);
                            if (dist < bestDist) {
                                bestDist = dist;
                                if (dist <= maxDistance) {
                                    if (!face.descriptor || face.descriptor.length !== queryVec.length) continue;
                                    const sim = cosineSimilarity(queryVec, face.descriptor);
                                    if (sim > bestScore) {
                                        bestScore = sim;
                                        if (sim >= minCosSim) {
                                            bestFace = face;
                                        }
                                    }
                                }

                                const isKnown = bestFace !== null;
                                const bestName = isKnown ? (bestFace.full_name || bestFace.name) : 'Unknown';
                                const score = Number.isFinite(bestDist) ? Math.max(0, Math.min(0.99, 1 - bestDist)) : 0;

                                detectedNamesThisFrame.add(bestName);
                                if (!(bestName in presenceStart)) {
                                    presenceStart[bestName] = nowSec;
                                }
                                lastSeen[bestName] = nowSec;

                                const elapsedPresence = nowSec - presenceStart[bestName];
                                if (elapsedPresence >= delay) {
                                    const justification = isKnown
                                        ? `Matched ${bestName} (${bestFace.relation || 'Family'}) via code ${bestFace.photo_code || 'LOCAL'} — match confidence ${score.toFixed(2)}`
                                        : `No match across ${browserFaces.length} stored face code(s) — best confidence ${score.toFixed(2)}`;
                    ?`Matched ${bestName} (${bestFace.relation || 'Family'}) via code ${bestFace.photo_code || 'LOCAL'} — similarity ${bestScore.toFixed(3)} >= threshold ${minCosSim.toFixed(3)}`
                    : `No match across ${browserFaces.length} stored face code(s) — best similarity ${bestScore.toFixed(3)} < threshold ${minCosSim.toFixed(3)}`;
                                    triggerBrowserDoorbellEvent({
                                        name: bestName,
                                        isKnown,
                                        score,
                                        threshold,
                                        score: bestScore,
                                        threshold: minCosSim,
                                        user_id: isKnown ? bestFace.user_id : null,
                                        face_id: isKnown ? bestFace.id : null,
                                        photo_code: isKnown ? (bestFace.photo_code || '') : '',
                                        justification
                                    });
                                }

                                mapped.push({
                                    box: { x: box.x, y: box.y, width: box.width, height: box.height },
                                    name: bestName,
                                    photo_code: isKnown ? (bestFace.photo_code || '') : '',
                                    isKnown,
                                    score,
                                    score: bestScore,
                                    elapsedPresence,
                                    delay
                                });
                            }

                            for (const key of Object.keys(presenceStart)) {
                                if (!detectedNamesThisFrame.has(key)) {
                                    if (nowSec - (lastSeen[key] || 0) > 1.0) {
                                        if (nowSec - (lastSeen[key] || 0) > 1.2) {
                                            delete presenceStart[key];
                                            delete lastSeen[key];
                                        }
                                    }
                                }

                                lastDetections = mapped;
                                if (mapped.length > 0 || performance.now() - lastDetectionsAt > 500) {
                                    lastDetections = mapped;
                                    if (mapped.length > 0) {
                                        lastDetectionsAt = performance.now();
                                    }
                                }
                            } catch (err) {
                                console.warn('Detection tick error:', err);
                            } finally {
                                detectionInFlight = false;
                            }
                        }

                        function drawCornerBrackets(ctx, x, y, w, h, color) {
                            const len = Math.max(14, Math.min(28, Math.min(w, h) * 0.25));
                            ctx.strokeStyle = color;
                            ctx.lineWidth = 3.5;
                            ctx.lineCap = 'round';

                            ctx.beginPath();
                            // Top-left
                            ctx.moveTo(x, y + len); ctx.lineTo(x, y); ctx.lineTo(x + len, y);
                            // Top-right
                            ctx.moveTo(x + w - len, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y + len);
                            // Bottom-right
                            ctx.moveTo(x + w, y + h - len); ctx.lineTo(x + w, y + h); ctx.lineTo(x + w - len, y + h);
                            // Bottom-left
                            ctx.moveTo(x + len, y + h); ctx.lineTo(x, y + h); ctx.lineTo(x, y + h - len);
                            ctx.stroke();
                        }

                        function drawDetectionsOverlay(ctx) {
                            for (const item of lastDetections) {
                                const { x, y, width, height } = item.box;
                                const color = item.isKnown ? '#22c55e' : '#ef4444';

                                let labelText;
                                if (item.isKnown) {
                                    labelText = item.elapsedPresence < item.delay
                                        ? `${item.name} • Wait ${(item.delay - item.elapsedPresence).toFixed(1)}s`
                                        : `${item.name} • ${Math.round(item.score * 100)}%`;
                                } else {
                                    labelText = item.elapsedPresence < item.delay
                                        ? `Verifying • ${(item.delay - item.elapsedPresence).toFixed(1)}s`
                                        : 'Unknown Visitor';
                                }

                                // Subtle bounding fill + crisp corner brackets
                                ctx.fillStyle = item.isKnown ? 'rgba(34, 197, 94, 0.08)' : 'rgba(239, 68, 68, 0.08)';
                                ctx.fillRect(x, y, width, height);
                                drawCornerBrackets(ctx, x, y, width, height, color);

                                ctx.font = '600 14px "Plus Jakarta Sans", sans-serif';
                                const labelW = ctx.measureText(labelText).width + 16;
                                const labelH = 26;
                                const labelY = Math.max(labelH + 4, y - 4);

                                ctx.fillStyle = color;
                                ctx.beginPath();
                                ctx.roundRect(x, labelY - labelH, labelW, labelH, 7);
                                ctx.fill();

                                ctx.fillStyle = '#ffffff';
                                ctx.fillText(labelText, x + 8, labelY - 8);
                            }

                            // Top-left HUD pill
                            const hudText = `${lastFrameFps.toFixed(1)} FPS  •  ${formatCurrentTime()}`;
                            const faceCountLabel = lastDetections.length > 0 ? `${lastDetections.length} face(s)` : 'Scanning';
                            const hudText = `${faceCountLabel}  •  ${lastFrameFps.toFixed(1)} FPS  •  ${formatCurrentTime()}`;
                            ctx.font = '600 13px "Plus Jakarta Sans", sans-serif';
                            const hudW = ctx.measureText(hudText).width + 20;
                            ctx.fillStyle = 'rgba(9, 11, 20, 0.65)';
                            ctx.fillStyle = 'rgba(9, 11, 20, 0.72)';
                            ctx.beginPath();
                            ctx.roundRect(12, 12, hudW, 28, 8);
                            ctx.fill();

                            ctx.fillStyle = '#e2e8f0';
                            ctx.fillText(hudText, 22, 30);
                        }

                        function triggerBrowserDoorbellEvent(match) {
                            const nowSec = Date.now() / 1000;
                            const cooldown = parseFloat(browserSettings.cooldown_period || 10);
                            const lastTrigger = cooldowns[match.name] || 0;

                            if (nowSec - lastTrigger < cooldown) return;
                            cooldowns[match.name] = nowSec;

                            if (match.isKnown && browserSettings.bell_enabled) {
                                playChimeEffect();
                            }

                            addBrowserLog({
                                id: generateId(),
                                time: formatCurrentTime(),
                                name: match.name,
                                type: match.isKnown ? 'registered' : 'unknown',
                                score: Number((match.score || 0).toFixed(2)),
                                threshold: match.threshold || 0.36,
                                score: Number((match.score || 0).toFixed(3)),
                                threshold: match.threshold || 0.78,
                                is_matched: match.isKnown,
                                user_id: match.user_id || null,
                                face_id: match.face_id || null,
                                photo_code: match.photo_code || '',
                                justification: match.justification || ''
                            });
                        }

                        function cropFaceToDataUrl(sourceCanvasOrImg, box) {
                            const pad = Math.max(box.width, box.height) * 0.25;
                            const sx = Math.max(0, box.x - pad);
                            const sy = Math.max(0, box.y - pad);
                            const srcW = sourceCanvasOrImg.width || sourceCanvasOrImg.naturalWidth;
                            const srcH = sourceCanvasOrImg.height || sourceCanvasOrImg.naturalHeight;
                            const sw = Math.min(srcW - sx, box.width + pad * 2);
                            const sh = Math.min(srcH - sy, box.height + pad * 2);

                            const out = document.createElement('canvas');
                            out.width = 224;
                            out.height = 224;
                            out.getContext('2d').drawImage(sourceCanvasOrImg, sx, sy, sw, sh, 0, 0, 224, 224);
                            return out.toDataURL('image/jpeg', 0.85);
                        }

                        // ==========================================
                        // SHARED FORMS, GALLERY & LOGS
                        // ==========================================
                        function applyRotationClass(rotation) {
                            const rot = parseInt(rotation || 0, 10);
                            if (rot === 90 || rot === 270) {
                                videoContainer.classList.add('portrait-mode');
                            } else {
                                videoContainer.classList.remove('portrait-mode');
                            }
                        }

                        formSettings.addEventListener('submit', async (e) => {
                            e.preventDefault();

                            const data = {
                                camera_source: cameraSourceInput.value,
                                recognition_threshold: parseFloat(thresholdInput.value),
                                cooldown_period: parseFloat(cooldownInput.value),
                                bell_enabled: bellEnabledCheckbox.checked,
                                video_rotation: parseInt(videoRotationSelect.value, 10),
                                detection_delay: parseFloat(detectionDelayInput.value)
                            };

                            if (backendMode === 'server') {
                                fetch('/api/settings', {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify(data)
                                })
                                    .then(res => res.json())
                                    .then(result => {
                                        if (result.success) {
                                            showToast('Configuration applied. Updating stream...', 'success');
                                            loadServerSettings();
                                        } else {
                                            showToast(result.message || 'Failed to save settings', 'error');
                                        }
                                    })
                                    .catch(() => showToast('Failed to save settings', 'error'));
                            } else {
                                const prevSource = browserSettings.camera_source;
                                browserSettings = { ...browserSettings, ...data };
                                saveBrowserSettings();
                                applyRotationClass(browserSettings.video_rotation);

                                if (cameraEnabled && prevSource !== browserSettings.camera_source) {
                                    await startBrowserCamera();
                                }
                                showToast('Configuration applied', 'success');
                            }
                        });

                        function updateStats() {
                            statMembers.textContent = allFacesCache.length;
                            statEvents.textContent = allLogsCache.length;
                            statFamily.textContent = allLogsCache.filter(l => l.type === 'registered').length;
                            statUnknown.textContent = allLogsCache.filter(l => l.type === 'unknown').length;
                        }

                        function renderFacesGallery(faces) {
                            allFacesCache = Array.isArray(faces) ? faces : [];
                            memberCount.textContent = allFacesCache.length;
                            updateStats();

                            const filtered = memberSearchQuery
                                ? allFacesCache.filter(f =>
                                    (f.name || '').toLowerCase().includes(memberSearchQuery) ||
                                    (f.photo_code || '').toLowerCase().includes(memberSearchQuery) ||
                                    (f.relation || '').toLowerCase().includes(memberSearchQuery)
                                )
                                : allFacesCache;

                            if (filtered.length === 0) {
                                membersList.innerHTML = `
            <div class="empty-state">
                <p>${allFacesCache.length === 0 ? 'No family members registered yet.' : 'No matching users found.'}</p>
            </div>
        `;
                                return;
                            }

                            membersList.innerHTML = filtered.map(face => {
                                const imgSrc = face.image_url.startsWith('data:')
                                    ? face.image_url
                                    : `${face.image_url}?t=${Date.now()}`;
                                const contact = face.phone || face.email || '';
                                return `
            <div class="member-card" data-id="${escapeHTML(face.id)}">
                <button class="btn-delete-face" onclick="deleteFace('${escapeHTML(face.id)}')" title="Delete Member" aria-label="Delete ${escapeHTML(face.name)}">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <polyline points="3 6 5 6 21 6"/>
                        <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
                    </svg>
                </button>
                <img class="member-avatar" src="${imgSrc}" alt="${escapeHTML(face.name)}">
                <div class="member-name">${escapeHTML(face.name)}</div>
                ${face.relation ? `<span class="member-relation">${escapeHTML(face.relation)}</span>` : ''}
                ${face.photo_code ? `<span class="member-code" title="Unique Photo Code: ${escapeHTML(face.photo_code)}">${escapeHTML(face.photo_code)}</span>` : ''}
                ${contact ? `<span class="member-contact" title="${escapeHTML(contact)}">${escapeHTML(contact)}</span>` : ''}
            </div>
        `;
                            }).join('');
                        }

                        async function deleteFace(id) {
                            const face = allFacesCache.find(f => f.id === id);
                            const ok = await showConfirm({
                                title: 'Remove Family Member',
                                message: `Remove ${face ? face.name : 'this member'} from the registered faces gallery?`,
                                okText: 'Delete'
                            });
                            if (!ok) return;

                            if (backendMode === 'server') {
                                fetch(`/api/faces/${id}`, { method: 'DELETE' })
                                    .then(res => res.json())
                                    .then(result => {
                                        if (result.success) {
                                            loadServerFaces();
                                            showToast('Member removed', 'info');
                                        } else {
                                            showToast(result.message || 'Error deleting face', 'error');
                                        }
                                    })
                                    .catch(() => showToast('Failed to delete member', 'error'));
                            } else if (browserSupabaseEnabled) {
                                try {
                                    const res = await fetch(`/api/db/faces?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
                                    const result = await res.json();
                                    if (result.success) {
                                        await loadBrowserFaces();
                                        showToast('Member removed from Supabase', 'info');
                                    } else {
                                        showToast(result.message || 'Error deleting face', 'error');
                                    }
                                } catch (_) {
                                    showToast('Failed to delete member from Supabase', 'error');
                                }
                            } else {
                                browserFaces = browserFaces.filter(f => f.id !== id);
                                saveBrowserFaces();
                                showToast('Member removed', 'info');
                            }
                        }

                        function getRegistrationUserDetails() {
                            return {
                                full_name: regFullName.value.trim(),
                                relation: regRelation.value,
                                phone: regPhone.value.trim(),
                                email: regEmail.value.trim(),
                                notes: regNotes.value.trim()
                            };
                        }

                        function clearRegistrationInputs() {
                            regFullName.value = '';
                            regPhone.value = '';
                            regEmail.value = '';
                            regNotes.value = '';
                        }

                        function generatePhotoCode() {
                            const d = new Date();
                            const pad = n => String(n).padStart(2, '0');
                            const datePart = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
                            const rand = Math.random().toString(16).slice(2, 10).toUpperCase().padEnd(8, '0');
                            return `FACE-${datePart}-${rand}`;
                        }

                        formRegCapture.addEventListener('submit', async (e) => {
                            e.preventDefault();
                            const userDetails = getRegistrationUserDetails();
                            if (!userDetails.full_name) {
                                showToast('Please enter Full Name before capturing', 'error');
                                regFullName.focus();
                                return;
                            }

                            const btnSubmit = formRegCapture.querySelector('button[type="submit"]');
                            const origText = btnSubmit.innerHTML;
                            btnSubmit.disabled = true;
                            btnSubmit.textContent = 'Generating Code & Saving...';

                            if (backendMode === 'server') {
                                const payload = { ...userDetails };
                                if (pendingCaptureDataUrl) {
                                    payload.image_data = pendingCaptureDataUrl;
                                }
                                fetch('/api/faces/capture', {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify(payload)
                                })
                                    .then(res => res.json())
                                    .then(result => {
                                        btnSubmit.disabled = false;
                                        btnSubmit.innerHTML = origText;

                                        if (result.success) {
                                            const code = result.face && result.face.photo_code ? ` (${result.face.photo_code})` : '';
                                            showToast(`Saved ${userDetails.full_name} to Supabase${code}`, 'success');
                                            clearRegistrationInputs();
                                            clearPendingCapture();
                                            loadServerFaces();
                                        } else {
                                            showToast(result.message || 'Failed to register face', 'error');
                                        }
                                    })
                                    .catch(() => {
                                        btnSubmit.disabled = false;
                                        btnSubmit.innerHTML = origText;
                                        showToast('Server error occurred while capturing face', 'error');
                                    });
                                return;
                            }

                            try {
                                await ensureBrowserModelsLoaded();
                                let sourceElement = null;
                                if (pendingCaptureDataUrl) {
                                    sourceElement = await loadImageElement(pendingCaptureDataUrl);
                                } else {
                                    if (!mediaStream || !cameraEnabled || !drawRotatedVideoFrame()) {
                                        throw new Error('Camera feed is not active.');
                                    }
                                    const snap = document.createElement('canvas');
                                    snap.width = frameCanvas.width;
                                    snap.height = frameCanvas.height;
                                    snap.getContext('2d').drawImage(frameCanvas, 0, 0);
                                    sourceElement = snap;
                                }

                                const detection = await window.faceapi
                                    .detectSingleFace(sourceElement, getTinyDetectorOptions())
                                    .withFaceLandmarks()
                                    .withFaceDescriptor();
                                const detection = await detectSingleFaceRobust(sourceElement);

                                if (!detection) {
                                    throw new Error('No face detected. Please look clearly at the camera.');
                                    throw new Error('No clear face detected. Please look at the camera with good lighting.');
                                }

                                const avatarUrl = cropFaceToDataUrl(sourceElement, detection.detection.box);
                                const photoCode = generatePhotoCode();
                                browserFaces.unshift({
                                    id: generateId(),
                                    name: userDetails.full_name,
                                    full_name: userDetails.full_name,
                                    relation: userDetails.relation,
                                    phone: userDetails.phone,
                                    email: userDetails.email,
                                    notes: userDetails.notes,
                                    photo_code: photoCode,
                                    added_at: formatTimestamp(),
                                    image_url: avatarUrl,
                                    descriptor: Array.from(detection.descriptor)
                                });
                                saveBrowserFaces();
                                const normDescriptor = normalizeVector(detection.descriptor);

                                showToast(`Registered ${userDetails.full_name} (${photoCode})`, 'success');
                                if (browserSupabaseEnabled) {
                                    const res = await fetch('/api/db/faces', {
                                        method: 'POST',
                                        headers: { 'Content-Type': 'application/json' },
                                        body: JSON.stringify({
                                            ...userDetails,
                                            photo_code: photoCode,
                                            image_base64: avatarUrl,
                                            embedding: normDescriptor,
                                            model_engine: 'faceapi'
                                        })
                                    });
                                    const result = await res.json();
                                    if (!res.ok || !result.success) {
                                        throw new Error(result.message || 'Failed to store face in Supabase.');
                                    }
                                    await loadBrowserFaces();
                                    showToast(`Saved ${userDetails.full_name} to Supabase (${result.face.photo_code})`, 'success');
                                } else {
                                    browserFaces.unshift({
                                        id: generateId(),
                                        name: userDetails.full_name,
                                        full_name: userDetails.full_name,
                                        relation: userDetails.relation,
                                        phone: userDetails.phone,
                                        email: userDetails.email,
                                        notes: userDetails.notes,
                                        photo_code: photoCode,
                                        added_at: formatTimestamp(),
                                        image_url: avatarUrl,
                                        descriptor: normDescriptor
                                    });
                                    saveBrowserFaces();
                                    showToast(`Registered ${userDetails.full_name} (${photoCode})`, 'success');
                                }
                                clearRegistrationInputs();
                                clearPendingCapture();
                            } catch (err) {
                                showToast(err.message || 'Capture failed', 'error');
                            } finally {
                                btnSubmit.disabled = false;
                                btnSubmit.innerHTML = origText;
                            }
                        });

                        formRegUpload.addEventListener('submit', async (e) => {
                            e.preventDefault();
                            const userDetails = getRegistrationUserDetails();
                            const file = regFile.files[0];

                            if (!userDetails.full_name || !file) {
                                showToast('Please enter Full Name and select a photo', 'error');
                                return;
                            }

                            const btnSubmit = formRegUpload.querySelector('button[type="submit"]');
                            const origText = btnSubmit.innerHTML;
                            btnSubmit.disabled = true;
                            btnSubmit.textContent = 'Generating Code & Saving...';

                            if (backendMode === 'server') {
                                const formData = new FormData();
                                formData.append('full_name', userDetails.full_name);
                                formData.append('relation', userDetails.relation);
                                formData.append('phone', userDetails.phone);
                                formData.append('email', userDetails.email);
                                formData.append('notes', userDetails.notes);
                                formData.append('file', file);

                                fetch('/api/faces/upload', {
                                    method: 'POST',
                                    body: formData
                                })
                                    .then(res => res.json())
                                    .then(result => {
                                        btnSubmit.disabled = false;
                                        btnSubmit.innerHTML = origText;

                                        if (result.success) {
                                            const code = result.face && result.face.photo_code ? ` (${result.face.photo_code})` : '';
                                            showToast(`Uploaded & registered ${userDetails.full_name}${code}`, 'success');
                                            clearRegistrationInputs();
                                            regFile.value = '';
                                            resetUploadPreview();
                                            loadServerFaces();
                                        } else {
                                            showToast(result.message || 'Failed to register photo', 'error');
                                        }
                                    })
                                    .catch(() => {
                                        btnSubmit.disabled = false;
                                        btnSubmit.innerHTML = origText;
                                        showToast('Server error occurred during upload', 'error');
                                    });
                                return;
                            }

                            const objectUrl = URL.createObjectURL(file);
                            try {
                                await ensureBrowserModelsLoaded();
                                const img = await loadImageElement(objectUrl);

                                const detection = await window.faceapi
                                    .detectSingleFace(img, getTinyDetectorOptions())
                                    .withFaceLandmarks()
                                    .withFaceDescriptor();
                                const detection = await detectSingleFaceRobust(img);

                                if (!detection) {
                                    throw new Error('No clear face detected in the uploaded image.');
                                }

                                const avatarUrl = cropFaceToDataUrl(img, detection.detection.box);
                                const photoCode = generatePhotoCode();
                                browserFaces.unshift({
                                    id: generateId(),
                                    name: userDetails.full_name,
                                    full_name: userDetails.full_name,
                                    relation: userDetails.relation,
                                    phone: userDetails.phone,
                                    email: userDetails.email,
                                    notes: userDetails.notes,
                                    photo_code: photoCode,
                                    added_at: formatTimestamp(),
                                    image_url: avatarUrl,
                                    descriptor: Array.from(detection.descriptor)
                                });
                                saveBrowserFaces();
                                const normDescriptor = normalizeVector(detection.descriptor);

                                showToast(`Uploaded & registered ${userDetails.full_name} (${photoCode})`, 'success');
                                if (browserSupabaseEnabled) {
                                    const res = await fetch('/api/db/faces', {
                                        method: 'POST',
                                        headers: { 'Content-Type': 'application/json' },
                                        body: JSON.stringify({
                                            ...userDetails,
                                            photo_code: photoCode,
                                            image_base64: avatarUrl,
                                            embedding: normDescriptor,
                                            model_engine: 'faceapi'
                                        })
                                    });
                                    const result = await res.json();
                                    if (!res.ok || !result.success) {
                                        throw new Error(result.message || 'Failed to save photo in Supabase.');
                                    }
                                    await loadBrowserFaces();
                                    showToast(`Uploaded & saved ${userDetails.full_name} to Supabase (${result.face.photo_code})`, 'success');
                                } else {
                                    browserFaces.unshift({
                                        id: generateId(),
                                        name: userDetails.full_name,
                                        full_name: userDetails.full_name,
                                        relation: userDetails.relation,
                                        phone: userDetails.phone,
                                        email: userDetails.email,
                                        notes: userDetails.notes,
                                        photo_code: photoCode,
                                        added_at: formatTimestamp(),
                                        image_url: avatarUrl,
                                        descriptor: normDescriptor
                                    });
                                    saveBrowserFaces();
                                    showToast(`Uploaded & registered ${userDetails.full_name} (${photoCode})`, 'success');
                                }
                                clearRegistrationInputs();
                                regFile.value = '';
                                resetUploadPreview();
                            } catch (err) {
                                showToast(err.message || 'Upload failed', 'error');
                            } finally {
                                URL.revokeObjectURL(objectUrl);
                                btnSubmit.disabled = false;
                                btnSubmit.innerHTML = origText;
                            }
                        });

                        function renderLogs(logs) {
                            allLogsCache = Array.isArray(logs) ? logs : [];
                            updateStats();

                            const filtered = activeLogFilter === 'all'
                                ? allLogsCache
                                : allLogsCache.filter(l => l.type === activeLogFilter);

                            if (filtered.length === 0) {
                                logsContainer.innerHTML = `
            <div class="empty-state">
                <p>${allLogsCache.length === 0 ? 'No activity recorded yet.' : 'No events match this filter.'}</p>
            </div>
        `;
                                return;
                            }

                            logsContainer.innerHTML = filtered.map(log => `
        <div class="log-item ${escapeHTML(log.type)}">
            <div class="log-icon-wrapper">
                ${getLogIcon(log.type)}
            </div>
            <div class="log-details">
                <div class="log-message">${getLogMessage(log)}</div>
                <div class="log-time">
                    <span>${escapeHTML(log.time)}</span>
                    ${log.photo_code ? `<span class="log-code-badge">${escapeHTML(log.photo_code)}</span>` : ''}
                </div>
                ${log.justification ? `<div class="log-justification">${escapeHTML(log.justification)}</div>` : ''}
            </div>
            ${log.score > 0 ? `<div class="log-score">Score: ${log.score}</div>` : ''}
        </div>
    `).join('');
                        }

                        function getLogIcon(type) {
                            if (type === 'registered') {
                                return `
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/>
                <polyline points="22 4 12 14.01 9 11.01"/>
            </svg>
        `;
                            } else if (type === 'unknown') {
                                return `
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
                <line x1="12" y1="9" x2="12" y2="13"/>
                <line x1="12" y1="17" x2="12.01" y2="17"/>
            </svg>
        `;
                            }
                            return `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="12" cy="12" r="10"/>
            <path d="M12 8v4M12 16h.01"/>
        </svg>
    `;
                        }

                        function getLogMessage(log) {
                            if (log.type === 'registered') {
                                return `Detected family member: <strong>${escapeHTML(log.name)}</strong>`;
                            } else if (log.type === 'unknown') {
                                return `<span style="color:var(--danger)">Unregistered visitor detected at the door</span>`;
                            } else if (log.type === 'manual') {
                                return 'Doorbell manual chime test triggered';
                            }
                            return 'Doorbell event triggered';
                        }

                        function playChimeEffect() {
                            bellSound.currentTime = 0;
                            bellSound.play().catch(() => { });

                            btnManualBell.classList.add('ringing');
                            setTimeout(() => btnManualBell.classList.remove('ringing'), 1800);
                        }

                        // ==========================================
                        // UTILITY HELPERS
                        // ==========================================
                        function generateId() {
                            if (window.crypto && typeof window.crypto.randomUUID === 'function') {
                                return window.crypto.randomUUID();
                            }
                            return 'id-' + Date.now() + '-' + Math.random().toString(16).slice(2);
                        }

                        function formatCurrentTime() {
                            return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
                        }

                        function formatTimestamp() {
                            const d = new Date();
                            const pad = n => String(n).padStart(2, '0');
                            return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
                        }

                        function escapeHTML(str) {
                            return String(str).replace(/[&<>'"]/g,
                                tag => ({
                                    '&': '&amp;',
                                    '<': '&lt;',
                                    '>': '&gt;',
                                    "'": '&#39;',
                                    '"': '&quot;'
                                }[tag] || tag)
                            );
                        }
