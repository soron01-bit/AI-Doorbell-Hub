// State Variables
let systemInitialized = false;
let cameraEnabled = true;
let backendMode = null; // 'server' (Flask) | 'browser' (Vercel static / standalone)

// Browser AI Mode State
const MODEL_URL = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.15/model/';
const STORAGE_KEYS = {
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
    camera_enabled: true
};

let browserSettings = { ...DEFAULT_BROWSER_SETTINGS };
let browserFaces = [];
let browserLogs = [];
let modelsLoadPromise = null;
let mediaStream = null;
let renderRafId = null;
let detectionInFlight = false;
let lastDetectionTime = 0;
let lastDetections = [];
let lastFrameFps = 0;
let fpsFrameCount = 0;
let fpsWindowStart = performance.now();
let presenceStart = {};
let lastSeen = {};
let cooldowns = {};

// Offscreen canvas for rotation + face detection
const frameCanvas = document.createElement('canvas');
const frameCtx = frameCanvas.getContext('2d', { willReadFrequently: true });

// DOM Elements
const audioOverlay = document.getElementById('audio-overlay');
const btnInitialize = document.getElementById('btn-initialize');
const bellSound = document.getElementById('bell-sound');
const btnManualBell = document.getElementById('btn-manual-bell');
const btnToggleCamera = document.getElementById('btn-toggle-camera');
const btnToggleCameraText = document.getElementById('btn-toggle-camera-text');

// Status Elements
const statusText = document.getElementById('status-text');
const statusBadge = document.querySelector('.status-badge');

// Forms & Config Elements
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

// Tabs & Registration Elements
const tabBtns = document.querySelectorAll('.tab-btn');
const tabContents = document.querySelectorAll('.tab-content');
const formRegCapture = document.getElementById('form-register-capture');
const formRegUpload = document.getElementById('form-register-upload');
const regNameCap = document.getElementById('reg-name-cap');
const regNameUp = document.getElementById('reg-name-up');
const regFile = document.getElementById('reg-file');
const fileUploadLabel = document.querySelector('.file-upload-label');

// Gallery & Log Lists
const membersList = document.getElementById('members-list');
const memberCount = document.getElementById('member-count');
const logsContainer = document.getElementById('logs-container');
const btnClearLogs = document.getElementById('btn-clear-logs');
const videoFeed = document.getElementById('video-feed');
const webcamVideo = document.getElementById('webcam-video');
const overlayCanvas = document.getElementById('overlay-canvas');
const overlayCtx = overlayCanvas.getContext('2d');
const videoPlaceholder = document.getElementById('video-placeholder');
const placeholderTitle = document.getElementById('placeholder-title');
const placeholderSubtitle = document.getElementById('placeholder-subtitle');
const videoContainer = document.querySelector('.video-container');

// Detect whether Flask API backend is available or if running statically (e.g., Vercel)
async function detectBackendMode() {
    if (backendMode) return backendMode;
    try {
        const res = await fetch('/api/settings', { method: 'GET' });
        const contentType = res.headers.get('content-type') || '';
        if (res.ok && contentType.includes('application/json')) {
            backendMode = 'server';
            return backendMode;
        }
    } catch (_) {
        // Ignore network errors and fall back to browser mode
    }
    backendMode = 'browser';
    return backendMode;
}

// Initialize Autoplay Action and Start Camera System
btnInitialize.addEventListener('click', async () => {
    // 1. Play sound once to unlock browser audio restrictions
    bellSound.volume = 0.5;
    bellSound.play().then(() => {
        bellSound.pause();
        bellSound.currentTime = 0;
    }).catch(e => console.log('Audio unlock failed: ', e));

    // 2. Hide overlay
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

// Tab Navigation
tabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
        tabBtns.forEach(b => b.classList.remove('active'));
        tabContents.forEach(c => c.classList.remove('active'));

        btn.classList.add('active');
        const activeTabId = btn.getAttribute('data-tab');
        document.getElementById(activeTabId).classList.add('active');
    });
});

// Preset Select Handler
cameraPresetSelect.addEventListener('change', () => {
    const val = cameraPresetSelect.value;
    if (val !== 'ip') {
        cameraSourceInput.value = val;
    } else {
        cameraSourceInput.value = '';
        cameraSourceInput.focus();
    }
});

// Threshold Slider Handler
thresholdInput.addEventListener('input', () => {
    thresholdVal.textContent = thresholdInput.value;
});

// Custom File Input Label
regFile.addEventListener('change', (e) => {
    if (e.target.files.length > 0) {
        fileUploadLabel.textContent = e.target.files[0].name;
    } else {
        fileUploadLabel.textContent = 'Browse Files...';
    }
});

// Toggle Camera Feed (Stop / Start)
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
        }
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

// Manual Bell Test
btnManualBell.addEventListener('click', () => {
    if (backendMode === 'server') {
        fetch('/api/trigger_bell', { method: 'POST' })
            .then(res => res.json())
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
    }
});

// Clear local events list display
btnClearLogs.addEventListener('click', () => {
    if (backendMode === 'browser') {
        browserLogs = [];
        saveBrowserLogs();
    }
    logsContainer.innerHTML = `
        <div class="empty-state">
            <p>Logs cleared. Waiting for events...</p>
        </div>
    `;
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
        })
        .catch(err => console.error('Failed to load settings:', err));
}

function updateServerStatus() {
    fetch('/api/settings')
        .then(res => res.json())
        .then(data => {
            updateServerConnectionUI(data.camera_active, data.fps);
        })
        .catch(err => {
            console.error('Status check failed:', err);
            updateServerConnectionUI(false, 0);
        });
}

function updateServerConnectionUI(isActive, fps) {
    overlayCanvas.classList.add('hidden');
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

    sse.onmessage = function(e) {
        const data = JSON.parse(e.data);
        if (data.type === 'init') return;

        loadServerLogs();

        if (bellEnabledCheckbox.checked && data.type === 'registered') {
            playChimeEffect();
        }
    };

    sse.onerror = function() {
        console.warn('SSE connection closed. Reconnecting...');
        setTimeout(setupSSE, 5000);
    };
}

// ==========================================
// BROWSER AI MODE (Vercel / Static Hosting)
// ==========================================
async function startBrowserDashboard() {
    loadBrowserSettings();
    loadBrowserFaces();
    loadBrowserLogs();
    configureBrowserCameraInputs();

    browserSettings.camera_enabled = true;
    cameraEnabled = true;
    saveBrowserSettings();
    updateToggleButtonUI(true);

    try {
        statusText.textContent = 'Loading AI Models...';
        statusBadge.classList.remove('disconnected');
        await ensureBrowserModelsLoaded();
        await seedDefaultBrowserFaces();
        await startBrowserCamera();
    } catch (err) {
        console.error('Browser AI initialization failed:', err);
        showVideoPlaceholder('AI Initialization Failed', err.message || 'Could not load face recognition models.');
        statusText.textContent = 'Model Load Error';
        statusBadge.classList.add('disconnected');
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
    applyRotationClass(browserSettings.video_rotation || 0);
}

function saveBrowserSettings() {
    try {
        localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(browserSettings));
    } catch (err) {
        console.warn('Could not save settings to localStorage:', err);
    }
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
    } catch (err) {
        console.warn('Unable to enumerate cameras:', err);
    }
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

function getTinyDetectorOptions() {
    return new window.faceapi.TinyFaceDetectorOptions({
        inputSize: 320,
        scoreThreshold: 0.45
    });
}

function loadBrowserFaces() {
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
            } catch (err) {
                console.warn(`Could not seed registered face ${item.name}:`, err);
            }
        }
        if (browserFaces.length > 0) {
            saveBrowserFaces();
        }
    } catch (_) {
        // Ignore if registry.json is unavailable
    }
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
    try {
        const raw = localStorage.getItem(STORAGE_KEYS.LOGS);
        browserLogs = raw ? JSON.parse(raw) : [];
    } catch (_) {
        browserLogs = [];
    }
    renderLogs(browserLogs);
}

function saveBrowserLogs() {
    try {
        localStorage.setItem(STORAGE_KEYS.LOGS, JSON.stringify(browserLogs.slice(0, 50)));
    } catch (_) {
        // Ignore storage quota errors
    }
}

function addBrowserLog(entry) {
    browserLogs.unshift(entry);
    if (browserLogs.length > 50) {
        browserLogs = browserLogs.slice(0, 50);
    }
    saveBrowserLogs();
    renderLogs(browserLogs);
}

async function startBrowserCamera() {
    stopBrowserCamera(false);

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        showVideoPlaceholder('Camera Not Supported', 'Your browser does not support webcam access (HTTPS required).');
        statusText.textContent = 'Camera Unsupported';
        statusBadge.classList.add('disconnected');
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
            msg = 'Camera permission denied. Please allow camera access and click Start Camera Feed.';
        }
        showVideoPlaceholder('Camera Unavailable', msg);
        statusText.textContent = 'Disconnected';
        statusBadge.classList.add('disconnected');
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
            drawDetectionsOverlay(overlayCtx, now);

            fpsFrameCount++;
            const fpsElapsed = (now - fpsWindowStart) / 1000;
            if (fpsElapsed >= 1.0) {
                lastFrameFps = fpsFrameCount / fpsElapsed;
                fpsFrameCount = 0;
                fpsWindowStart = now;
                statusText.textContent = `Connected (${lastFrameFps.toFixed(1)} FPS)`;
            }

            // Trigger non-blocking AI face detection every ~140ms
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
        // Snapshot current rotated frame so async inference matches coordinates cleanly
        const snap = document.createElement('canvas');
        snap.width = frameCanvas.width;
        snap.height = frameCanvas.height;
        snap.getContext('2d').drawImage(frameCanvas, 0, 0);

        const detections = await window.faceapi
            .detectAllFaces(snap, getTinyDetectorOptions())
            .withFaceLandmarks()
            .withFaceDescriptors();

        const nowSec = performance.now() / 1000;
        const threshold = parseFloat(browserSettings.recognition_threshold || 0.36);
        // Map UI sensitivity (0.1 - 0.9, higher = stricter) to Euclidean distance threshold
        const maxDistance = Math.max(0.22, 0.82 - threshold * 0.6);
        const delay = parseFloat(browserSettings.detection_delay !== undefined ? browserSettings.detection_delay : 1.5);

        const detectedNamesThisFrame = new Set();
        const mapped = [];

        for (const det of detections) {
            const box = det.detection.box;
            let bestName = 'Unknown';
            let bestDist = Infinity;

            for (const face of browserFaces) {
                if (!face.descriptor || face.descriptor.length !== det.descriptor.length) continue;
                const dist = window.faceapi.euclideanDistance(det.descriptor, face.descriptor);
                if (dist < bestDist) {
                    bestDist = dist;
                    if (dist <= maxDistance) {
                        bestName = face.name;
                    }
                }
            }

            const isKnown = bestName !== 'Unknown';
            const score = Number.isFinite(bestDist) ? Math.max(0, Math.min(0.99, 1 - bestDist)) : 0;

            detectedNamesThisFrame.add(bestName);
            if (!(bestName in presenceStart)) {
                presenceStart[bestName] = nowSec;
            }
            lastSeen[bestName] = nowSec;

            const elapsedPresence = nowSec - presenceStart[bestName];
            if (elapsedPresence >= delay) {
                triggerBrowserDoorbellEvent(bestName, isKnown, score);
            }

            mapped.push({
                box: { x: box.x, y: box.y, width: box.width, height: box.height },
                name: bestName,
                isKnown,
                score,
                elapsedPresence,
                delay
            });
        }

        // Reset presence timers for faces absent for > 1s
        for (const key of Object.keys(presenceStart)) {
            if (!detectedNamesThisFrame.has(key)) {
                if (nowSec - (lastSeen[key] || 0) > 1.0) {
                    delete presenceStart[key];
                    delete lastSeen[key];
                }
            }
        }

        lastDetections = mapped;
    } catch (err) {
        console.warn('Detection tick error:', err);
    } finally {
        detectionInFlight = false;
    }
}

function drawDetectionsOverlay(ctx) {
    for (const item of lastDetections) {
        const { x, y, width, height } = item.box;
        const color = item.isKnown ? '#2ecc71' : '#e74c3c';

        let labelText;
        if (item.isKnown) {
            labelText = item.elapsedPresence < item.delay
                ? `${item.name} (Wait ${(item.delay - item.elapsedPresence).toFixed(1)}s)`
                : `${item.name} (${item.score.toFixed(2)})`;
        } else {
            labelText = item.elapsedPresence < item.delay
                ? `Verifying... (${(item.delay - item.elapsedPresence).toFixed(1)}s)`
                : 'Unknown Visitor';
        }

        ctx.strokeStyle = color;
        ctx.lineWidth = 3;
        ctx.strokeRect(x, y, width, height);

        ctx.font = '600 15px "Plus Jakarta Sans", sans-serif';
        const textMetrics = ctx.measureText(labelText);
        const labelW = textMetrics.width + 14;
        const labelH = 26;
        const labelY = Math.max(labelH, y);

        ctx.fillStyle = color;
        ctx.fillRect(x, labelY - labelH, labelW, labelH);

        ctx.fillStyle = '#ffffff';
        ctx.fillText(labelText, x + 7, labelY - 7);
    }

    // Draw FPS overlay matching Flask stream style
    ctx.font = '700 18px "Plus Jakarta Sans", sans-serif';
    ctx.fillStyle = '#00ffff';
    ctx.fillText(`FPS: ${lastFrameFps.toFixed(1)}`, 14, 30);
}

function triggerBrowserDoorbellEvent(name, isKnown, score) {
    const nowSec = Date.now() / 1000;
    const cooldown = parseFloat(browserSettings.cooldown_period || 10);
    const lastTrigger = cooldowns[name] || 0;

    if (nowSec - lastTrigger < cooldown) return;
    cooldowns[name] = nowSec;

    if (isKnown && browserSettings.bell_enabled) {
        playChimeEffect();
    }

    addBrowserLog({
        id: generateId(),
        time: formatCurrentTime(),
        name,
        type: isKnown ? 'registered' : 'unknown',
        score: Number(score.toFixed(2))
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
    const ctx = out.getContext('2d');
    ctx.drawImage(sourceCanvasOrImg, sx, sy, sw, sh, 0, 0, 224, 224);
    return out.toDataURL('image/jpeg', 0.85);
}

// ==========================================
// SHARED FORMS & RENDERING
// ==========================================
function applyRotationClass(rotation) {
    const rot = parseInt(rotation || 0, 10);
    if (rot === 90 || rot === 270) {
        videoContainer.classList.add('portrait-mode');
    } else {
        videoContainer.classList.remove('portrait-mode');
    }
}

// Save Settings Form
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
                alert('Settings updated successfully! Restarting camera feed...');
                loadServerSettings();
            } else {
                alert('Error: ' + result.message);
            }
        })
        .catch(err => console.error('Failed to save settings:', err));
    } else {
        const prevSource = browserSettings.camera_source;
        browserSettings = { ...browserSettings, ...data };
        saveBrowserSettings();
        applyRotationClass(browserSettings.video_rotation);

        if (cameraEnabled && prevSource !== browserSettings.camera_source) {
            await startBrowserCamera();
        }
        alert('Settings updated successfully!');
    }
});

function renderFacesGallery(faces) {
    memberCount.textContent = faces.length;

    if (faces.length === 0) {
        membersList.innerHTML = `
            <div class="empty-state">
                <p>No family members registered yet.</p>
            </div>
        `;
        return;
    }

    membersList.innerHTML = faces.map(face => {
        const imgSrc = face.image_url.startsWith('data:')
            ? face.image_url
            : `${face.image_url}?t=${Date.now()}`;
        return `
            <div class="member-card" data-id="${escapeHTML(face.id)}">
                <button class="btn-delete-face" onclick="deleteFace('${escapeHTML(face.id)}')" title="Delete Member">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <polyline points="3 6 5 6 21 6"/>
                        <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
                    </svg>
                </button>
                <img class="member-avatar" src="${imgSrc}" alt="${escapeHTML(face.name)}">
                <div class="member-name">${escapeHTML(face.name)}</div>
            </div>
        `;
    }).join('');
}

// Delete Face
function deleteFace(id) {
    if (!confirm('Are you sure you want to delete this family member?')) return;

    if (backendMode === 'server') {
        fetch(`/api/faces/${id}`, { method: 'DELETE' })
            .then(res => res.json())
            .then(result => {
                if (result.success) {
                    loadServerFaces();
                } else {
                    alert('Error deleting face: ' + result.message);
                }
            })
            .catch(err => console.error('Failed to delete face:', err));
    } else {
        browserFaces = browserFaces.filter(f => f.id !== id);
        saveBrowserFaces();
    }
}

// Register Face: Capture Live from Stream
formRegCapture.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = regNameCap.value.trim();
    if (!name) return;

    const btnSubmit = formRegCapture.querySelector('button[type="submit"]');
    const origText = btnSubmit.innerHTML;
    btnSubmit.disabled = true;
    btnSubmit.textContent = 'Capturing Face...';

    if (backendMode === 'server') {
        fetch('/api/faces/capture', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name })
        })
        .then(res => res.json())
        .then(result => {
            btnSubmit.disabled = false;
            btnSubmit.innerHTML = origText;

            if (result.success) {
                alert(`Successfully registered ${name}!`);
                regNameCap.value = '';
                loadServerFaces();
            } else {
                alert('Failed to register: ' + result.message);
            }
        })
        .catch(err => {
            btnSubmit.disabled = false;
            btnSubmit.innerHTML = origText;
            console.error('Capture registration error:', err);
            alert('Server error occurred while capturing face.');
        });
        return;
    }

    try {
        await ensureBrowserModelsLoaded();
        if (!mediaStream || !cameraEnabled || !drawRotatedVideoFrame()) {
            throw new Error('Camera feed is not active.');
        }

        const snap = document.createElement('canvas');
        snap.width = frameCanvas.width;
        snap.height = frameCanvas.height;
        snap.getContext('2d').drawImage(frameCanvas, 0, 0);

        const detection = await window.faceapi
            .detectSingleFace(snap, getTinyDetectorOptions())
            .withFaceLandmarks()
            .withFaceDescriptor();

        if (!detection) {
            throw new Error('No face detected in the camera frame. Please face the camera clearly.');
        }

        const avatarUrl = cropFaceToDataUrl(snap, detection.detection.box);
        browserFaces.push({
            id: generateId(),
            name,
            added_at: formatTimestamp(),
            image_url: avatarUrl,
            descriptor: Array.from(detection.descriptor)
        });
        saveBrowserFaces();

        alert(`Successfully registered ${name}!`);
        regNameCap.value = '';
    } catch (err) {
        alert('Failed to register: ' + err.message);
    } finally {
        btnSubmit.disabled = false;
        btnSubmit.innerHTML = origText;
    }
});

// Register Face: Upload File
formRegUpload.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = regNameUp.value.trim();
    const file = regFile.files[0];

    if (!name || !file) {
        alert('Please enter a name and select a photo.');
        return;
    }

    const btnSubmit = formRegUpload.querySelector('button[type="submit"]');
    const origText = btnSubmit.innerHTML;
    btnSubmit.disabled = true;
    btnSubmit.textContent = 'Uploading & Processing...';

    if (backendMode === 'server') {
        const formData = new FormData();
        formData.append('name', name);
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
                alert(`Successfully uploaded and registered ${name}!`);
                regNameUp.value = '';
                regFile.value = '';
                fileUploadLabel.textContent = 'Browse Files...';
                loadServerFaces();
            } else {
                alert('Failed to register: ' + result.message);
            }
        })
        .catch(err => {
            btnSubmit.disabled = false;
            btnSubmit.innerHTML = origText;
            console.error('Upload registration error:', err);
            alert('Server error occurred during upload.');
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

        if (!detection) {
            throw new Error('No clear face detected in the uploaded image.');
        }

        const avatarUrl = cropFaceToDataUrl(img, detection.detection.box);
        browserFaces.push({
            id: generateId(),
            name,
            added_at: formatTimestamp(),
            image_url: avatarUrl,
            descriptor: Array.from(detection.descriptor)
        });
        saveBrowserFaces();

        alert(`Successfully uploaded and registered ${name}!`);
        regNameUp.value = '';
        regFile.value = '';
        fileUploadLabel.textContent = 'Browse Files...';
    } catch (err) {
        alert('Failed to register: ' + err.message);
    } finally {
        URL.revokeObjectURL(objectUrl);
        btnSubmit.disabled = false;
        btnSubmit.innerHTML = origText;
    }
});

function renderLogs(logs) {
    if (logs.length === 0) {
        logsContainer.innerHTML = `
            <div class="empty-state">
                <p>No activity recorded yet.</p>
            </div>
        `;
        return;
    }

    logsContainer.innerHTML = logs.map(log => `
        <div class="log-item ${log.type}">
            <div class="log-icon-wrapper">
                ${getLogIcon(log.type)}
            </div>
            <div class="log-details">
                <div class="log-message">${getLogMessage(log)}</div>
                <div class="log-time">${log.time}</div>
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
    } else {
        return `
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <circle cx="12" cy="12" r="10"/>
                <path d="M12 8v4M12 16h.01"/>
            </svg>
        `;
    }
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

// Play Sound and Vibrate Bell Icon
function playChimeEffect() {
    bellSound.currentTime = 0;
    bellSound.play().catch(err => console.log('Sound autoplay blocked:', err));

    btnManualBell.classList.add('ringing');
    setTimeout(() => {
        btnManualBell.classList.remove('ringing');
    }, 1800);
}

// Helpers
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
