import os
import uuid
import time
import threading
import queue
import wave
import struct
import json
import datetime
import numpy as np
import cv2
from flask import Flask, render_template, Response, request, jsonify

import config
from face_engine import FaceEngine

# Import winsound on Windows for host-side bell ringing
try:
    import winsound
    HAS_WINSOUND = True
except ImportError:
    HAS_WINSOUND = False

app = Flask(__name__, template_folder='.')

# Core system state
settings = config.load_settings()
settings['camera_enabled'] = False
engine = None
camera_source = settings.get('camera_source', '0')

# Threads & Locks
grabber_thread = None
processor_thread = None
system_running = True
camera_lock = threading.Lock()
frame_lock = threading.Lock()
events_lock = threading.Lock()

# Global frames
raw_frame = None
processed_frame = None
frame_fps = 0.0

# Event notification system (SSE)
sse_clients = []
event_history = []
cooldowns = {}  # {name: timestamp}

# Ensure directory for sounds exists
os.makedirs(os.path.join(app.root_path, 'static', 'sounds'), exist_ok=True)
SOUND_FILE = os.path.join(app.root_path, 'static', 'sounds', 'dingdong.wav')


def generate_doorbell_sound(filepath):
    """Generates a synthetic 'ding-dong' doorbell sound file if it doesn't exist."""
    if os.path.exists(filepath):
        return

    sample_rate = 44100
    duration_ding = 1.0
    duration_dong = 1.5

    t_ding = np.linspace(0, duration_ding, int(sample_rate * duration_ding), False)
    val_ding = np.sin(2 * np.pi * 880 * t_ding) * np.exp(-3.5 * t_ding)

    t_dong = np.linspace(0, duration_dong, int(sample_rate * duration_dong), False)
    val_dong = np.sin(2 * np.pi * 659.25 * t_dong) * np.exp(-1.8 * t_dong)

    delay = 0.4
    delay_samples = int(sample_rate * delay)
    total_samples = delay_samples + len(val_dong)

    audio = np.zeros(total_samples)
    audio[:len(val_ding)] += val_ding * 0.6
    audio[delay_samples:delay_samples + len(val_dong)] += val_dong * 0.6

    audio = audio / np.max(np.abs(audio))
    audio_int = (audio * 32767).astype(np.int16)

    with wave.open(filepath, 'w') as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(sample_rate)
        for val in audio_int:
            f.writeframesraw(struct.pack('<h', val))

    print(f'Generated doorbell sound at {filepath}')


generate_doorbell_sound(SOUND_FILE)


def get_engine():
    """Returns the shared FaceEngine instance, initializing lazily when called outside background threads."""
    global engine
    if engine is None:
        engine = FaceEngine()
    return engine


# Video Grabber Thread
def run_frame_grabber():
    global raw_frame, system_running, camera_source
    print('Frame Grabber Thread Started')

    last_source = None
    cap = None

    while system_running:
        if not settings.get('camera_enabled', True):
            if cap is not None:
                cap.release()
                cap = None
                last_source = None
                print('Camera disabled by user. Releasing device...')
            with camera_lock:
                raw_frame = None
            time.sleep(0.5)
            continue

        with camera_lock:
            curr_source = camera_source

        if isinstance(curr_source, str) and curr_source.isdigit():
            curr_source = int(curr_source)

        if curr_source != last_source or cap is None or not cap.isOpened():
            if cap is not None:
                cap.release()
                print('Releasing camera capture...')

            print(f'Opening camera source: {curr_source}')
            if isinstance(curr_source, int):
                cap = cv2.VideoCapture(curr_source, cv2.CAP_DSHOW)
            else:
                cap = cv2.VideoCapture(curr_source)

            last_source = curr_source

            if not cap.isOpened():
                print(f'Failed to open camera source: {curr_source}. Retrying in 3 seconds...')
                time.sleep(3)
                continue

        ret, frame = cap.read()
        if not ret:
            print('Failed to read frame from camera. Reconnecting...')
            cap.release()
            cap = None
            time.sleep(2)
            continue

        rotation = settings.get('video_rotation', 0)
        if rotation == 90:
            frame = cv2.rotate(frame, cv2.ROTATE_90_CLOCKWISE)
        elif rotation == 180:
            frame = cv2.rotate(frame, cv2.ROTATE_180)
        elif rotation == 270:
            frame = cv2.rotate(frame, cv2.ROTATE_90_COUNTERCLOCKWISE)

        with camera_lock:
            raw_frame = frame

        time.sleep(0.01)

    if cap is not None:
        cap.release()
    print('Frame Grabber Thread Stopped')


def play_sound_host():
    """Plays doorbell sound on the host machine."""
    if HAS_WINSOUND and settings.get('bell_enabled', True):
        try:
            winsound.PlaySound(SOUND_FILE, winsound.SND_FILENAME | winsound.SND_ASYNC)
        except Exception as e:
            print(f'Host sound playback error: {e}')


def trigger_doorbell_event(match_info, embedding=None):
    """Logs a justified match or unknown visitor event to Supabase & SSE clients with cooldown."""
    now = time.time()
    cooldown = settings.get('cooldown_period', 10.0)
    cooldown_key = match_info['name']

    with events_lock:
        if cooldown_key in cooldowns and (now - cooldowns[cooldown_key]) < cooldown:
            return
        cooldowns[cooldown_key] = now

    # Verify match directly against Supabase match_face RPC when available
    if embedding is not None and engine is not None:
        thresh = settings.get('recognition_threshold', 0.363)
        match_info = engine.verify_match_with_supabase(embedding, threshold=thresh)

    is_known = bool(match_info.get('is_known', False))
    event_time = datetime.datetime.now().strftime('%I:%M:%S %p')
    event = {
        'id': str(uuid.uuid4()),
        'time': event_time,
        'name': match_info['name'],
        'type': 'registered' if is_known else 'unknown',
        'score': round(float(match_info.get('score', 0.0)), 3),
        'threshold': round(float(match_info.get('threshold', settings.get('recognition_threshold', 0.363))), 3),
        'is_matched': is_known,
        'user_id': match_info.get('user_id'),
        'face_id': match_info.get('face_id'),
        'photo_code': match_info.get('photo_code', ''),
        'justification': match_info.get('justification', ''),
    }

    with events_lock:
        event_history.insert(0, event)
        if len(event_history) > 50:
            event_history.pop()
        payload = json.dumps(event)
        clients_snapshot = list(sse_clients)

    if engine is not None and engine.supabase.connected:
        engine.supabase.log_doorbell_event(event)

    if is_known:
        play_sound_host()

    for q in clients_snapshot:
        q.put(payload)
    print(f"Doorbell Event: {event['name']} | {event['justification']}")


# Frame Processing Thread
def run_frame_processor():
    global raw_frame, processed_frame, frame_fps, system_running, engine
    print('Frame Processor Thread Started')

    try:
        engine = FaceEngine()
        print('Face Engine loaded successfully in processor thread.')
    except Exception as e:
        print(f'Failed to load Face Engine: {e}')
        return

    last_fps_time = time.time()
    frame_count = 0

    presence_start = {}
    last_seen = {}
    last_faces = None
    last_matches = []
    last_embeddings = []

    while system_running:
        start_time = time.time()

        curr_frame = None
        with camera_lock:
            if raw_frame is not None:
                curr_frame = raw_frame.copy()

        if curr_frame is None:
            with frame_lock:
                processed_frame = None
            time.sleep(0.05)
            continue

        annotated_frame = curr_frame.copy()

        if frame_count % 2 == 0 or last_faces is None:
            faces = engine.detect_faces(curr_frame)
            last_faces = faces
            last_matches = []
            last_embeddings = []

            if faces is not None:
                thresh = settings.get('recognition_threshold', 0.363)
                for face in faces:
                    embedding = engine.get_face_embedding(curr_frame, face)
                    match_info = engine.match_face(embedding, threshold=thresh)
                    last_matches.append(match_info)
                    last_embeddings.append(embedding)
        else:
            faces = last_faces

        detected_this_frame = set()

        if faces is not None:
            for idx, face in enumerate(faces):
                x, y, w, h = map(int, face[0:4])
                x = max(0, x)
                y = max(0, y)
                w = min(w, annotated_frame.shape[1] - x)
                h = min(h, annotated_frame.shape[0] - y)

                if idx < len(last_matches):
                    match_info = last_matches[idx]
                    embedding = last_embeddings[idx] if idx < len(last_embeddings) else None
                else:
                    match_info = {
                        'name': 'Unknown',
                        'is_known': False,
                        'score': 0.0,
                        'threshold': settings.get('recognition_threshold', 0.363),
                        'photo_code': '',
                        'justification': 'Face detection pending',
                    }
                    embedding = None

                name = match_info['name']
                is_known = match_info['is_known']
                score = match_info['score']
                photo_code = match_info.get('photo_code', '')

                detected_this_frame.add(name)
                if name not in presence_start:
                    presence_start[name] = start_time
                last_seen[name] = start_time

                elapsed_presence = start_time - presence_start[name]
                delay = settings.get('detection_delay', 1.5)

                if is_known:
                    color = (113, 204, 46)
                    if elapsed_presence < delay:
                        text = f'{name} (Wait {delay - elapsed_presence:.1f}s)'
                    else:
                        code_tag = f' [{photo_code}]' if photo_code else ''
                        text = f'{name}{code_tag} ({score:.2f})'
                else:
                    color = (60, 76, 231)
                    if elapsed_presence < delay:
                        text = f'Verifying... ({delay - elapsed_presence:.1f}s)'
                    else:
                        text = 'Unknown Visitor'

                cv2.rectangle(annotated_frame, (x, y), (x + w, y + h), color, 2)
                label_size, _ = cv2.getTextSize(text, cv2.FONT_HERSHEY_SIMPLEX, 0.58, 1)
                cv2.rectangle(
                    annotated_frame,
                    (x, y - label_size[1] - 10),
                    (x + label_size[0] + 10, y),
                    color,
                    cv2.FILLED,
                )
                cv2.putText(
                    annotated_frame,
                    text,
                    (x + 5, y - 5),
                    cv2.FONT_HERSHEY_SIMPLEX,
                    0.58,
                    (255, 255, 255),
                    1,
                    cv2.LINE_AA,
                )

                if elapsed_presence >= delay:
                    trigger_doorbell_event(match_info, embedding=embedding)

        for name in list(presence_start.keys()):
            if name not in detected_this_frame:
                if start_time - last_seen.get(name, 0) > 1.0:
                    presence_start.pop(name, None)
                    last_seen.pop(name, None)

        frame_count += 1
        curr_time = time.time()
        elapsed = curr_time - last_fps_time
        if elapsed >= 1.0:
            frame_fps = frame_count / elapsed
            frame_count = 0
            last_fps_time = curr_time

        cv2.putText(
            annotated_frame,
            f'FPS: {frame_fps:.1f}',
            (10, 30),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.7,
            (0, 255, 255),
            2,
            cv2.LINE_AA,
        )

        with frame_lock:
            processed_frame = annotated_frame

        elapsed_processing = time.time() - start_time
        sleep_time = max(0.001, 0.033 - elapsed_processing)
        time.sleep(sleep_time)

    print('Frame Processor Thread Stopped')


# Flask Routes
@app.route('/')
def index():
    return render_template('index.html')


def gen_video():
    global processed_frame, system_running
    while system_running:
        frame_to_encode = None
        with frame_lock:
            if processed_frame is not None:
                frame_to_encode = processed_frame.copy()
        if frame_to_encode is not None:
            ret, jpeg = cv2.imencode('.jpg', frame_to_encode)
            if ret:
                yield (
                    b'--frame\r\n'
                    b'Content-Type: image/jpeg\r\n\r\n' + jpeg.tobytes() + b'\r\n\r\n'
                )
        time.sleep(0.04)


@app.route('/video_feed')
def video_feed():
    return Response(gen_video(), mimetype='multipart/x-mixed-replace; boundary=frame')


@app.route('/api/events')
def events():
    def event_stream():
        q = queue.Queue()
        with events_lock:
            sse_clients.append(q)
        try:
            yield f"data: {json.dumps({'type': 'init'})}\n\n"
            while True:
                data = q.get()
                yield f'data: {data}\n\n'
        except GeneratorExit:
            pass
        finally:
            with events_lock:
                if q in sse_clients:
                    sse_clients.remove(q)

    return Response(event_stream(), mimetype='text/event-stream')


@app.route('/api/settings', methods=['GET', 'POST'])
def api_settings():
    global camera_source, settings
    eng = get_engine()
    if request.method == 'GET':
        resp = settings.copy()
        resp['camera_active'] = raw_frame is not None
        resp['fps'] = round(frame_fps, 1)
        resp['supabase_connected'] = bool(eng.supabase.connected)
        resp['supabase_error'] = eng.supabase.last_error
        return jsonify(resp)

    data = request.json
    if not data:
        return jsonify({'success': False, 'message': 'No data provided'}), 400

    source = data.get('camera_source', settings['camera_source'])
    if isinstance(source, str) and (source.startswith('http://') or source.startswith('https://')):
        from urllib.parse import urlparse
        parsed = urlparse(source)
        if parsed.netloc and (not parsed.path or parsed.path == '/'):
            source = f'{parsed.scheme}://{parsed.netloc}/video'

    settings['camera_source'] = source
    settings['recognition_threshold'] = float(
        data.get('recognition_threshold', settings['recognition_threshold'])
    )
    settings['bell_enabled'] = bool(data.get('bell_enabled', settings.get('bell_enabled', True)))
    settings['cooldown_period'] = float(data.get('cooldown_period', settings.get('cooldown_period', 10.0)))
    settings['camera_enabled'] = bool(data.get('camera_enabled', settings.get('camera_enabled', True)))
    settings['video_rotation'] = int(data.get('video_rotation', settings.get('video_rotation', 0)))
    settings['detection_delay'] = float(data.get('detection_delay', settings.get('detection_delay', 1.5)))

    config.save_settings(settings)

    with camera_lock:
        camera_source = settings['camera_source']

    return jsonify({'success': True, 'settings': settings})


@app.route('/api/supabase/sync', methods=['POST'])
def sync_supabase():
    eng = get_engine()
    ok = eng.supabase.health_check()
    if ok:
        eng.load_registry()
    return jsonify({
        'success': ok,
        'supabase_connected': eng.supabase.connected,
        'supabase_error': eng.supabase.last_error,
        'faces_count': len(eng.registry),
    })


@app.route('/api/faces', methods=['GET'])
def get_faces():
    eng = get_engine()
    return jsonify(eng.get_registered_faces())


@app.route('/api/faces/<face_id>/photo', methods=['GET'])
def get_face_photo(face_id):
    eng = get_engine()
    data = eng.get_face_photo_bytes(face_id)
    if not data:
        return jsonify({'success': False, 'message': 'Photo not found'}), 404
    return Response(data, mimetype='image/jpeg')


@app.route('/api/faces/upload', methods=['POST'])
def upload_face():
    eng = get_engine()
    full_name = (request.form.get('full_name') or request.form.get('name') or '').strip()
    if not full_name:
        return jsonify({'success': False, 'message': 'Full name is required'}), 400

    if 'file' not in request.files:
        return jsonify({'success': False, 'message': 'No photo uploaded'}), 400

    file = request.files['file']
    if file.filename == '':
        return jsonify({'success': False, 'message': 'No file selected'}), 400

    user_details = {
        'full_name': full_name,
        'relation': request.form.get('relation', 'Family'),
        'phone': request.form.get('phone', ''),
        'email': request.form.get('email', ''),
        'notes': request.form.get('notes', ''),
    }

    try:
        file_bytes = np.frombuffer(file.read(), np.uint8)
        img = cv2.imdecode(file_bytes, cv2.IMREAD_COLOR)
        if img is None:
            return jsonify({'success': False, 'message': 'Invalid image format'}), 400

        result = eng.register_face_from_image(user_details, img)
        return jsonify({'success': True, 'face': result})
    except Exception as e:
        return jsonify({'success': False, 'message': str(e)}), 400


@app.route('/api/camera/snapshot', methods=['GET'])
def camera_snapshot():
    """Returns the current live camera frame in memory (never writes to disk)."""
    with camera_lock:
        frame = None if raw_frame is None else raw_frame.copy()
    if frame is None:
        return jsonify({'success': False, 'message': 'Camera stream is not active'}), 400
    ok, encoded = cv2.imencode('.jpg', frame)
    if not ok:
        return jsonify({'success': False, 'message': 'Failed to encode camera frame'}), 500
    return Response(encoded.tobytes(), mimetype='image/jpeg')


@app.route('/api/faces/capture', methods=['POST'])
def capture_face():
    global raw_frame
    eng = get_engine()
    payload = request.json or {}
    full_name = (payload.get('full_name') or payload.get('name') or '').strip()
    if not full_name:
        return jsonify({'success': False, 'message': 'Full name is required'}), 400

    curr_frame = None
    image_data_url = payload.get('image_data')
    if image_data_url and isinstance(image_data_url, str) and ',' in image_data_url:
        import base64
        try:
            raw_bytes = base64.b64decode(image_data_url.split(',', 1)[1])
            arr = np.frombuffer(raw_bytes, np.uint8)
            curr_frame = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        except Exception:
            curr_frame = None

    if curr_frame is None:
        with camera_lock:
            if raw_frame is not None:
                curr_frame = raw_frame.copy()

    if curr_frame is None:
        return jsonify({'success': False, 'message': 'No frame available from camera stream'}), 400

    user_details = {
        'full_name': full_name,
        'relation': payload.get('relation', 'Family'),
        'phone': payload.get('phone', ''),
        'email': payload.get('email', ''),
        'notes': payload.get('notes', ''),
    }

    try:
        result = eng.register_face_from_image(user_details, curr_frame)
        return jsonify({'success': True, 'face': result})
    except Exception as e:
        return jsonify({'success': False, 'message': str(e)}), 400


@app.route('/api/faces/<face_id>', methods=['DELETE'])
def delete_face(face_id):
    eng = get_engine()
    try:
        success = eng.delete_face(face_id)
        if success:
            return jsonify({'success': True})
        return jsonify({'success': False, 'message': 'Face ID not found'}), 404
    except Exception as e:
        return jsonify({'success': False, 'message': str(e)}), 500


@app.route('/api/logs', methods=['GET', 'DELETE'])
def handle_logs():
    eng = get_engine()
    if request.method == 'DELETE':
        with events_lock:
            event_history.clear()
        if eng.supabase.connected:
            try:
                eng.supabase.clear_doorbell_logs()
            except Exception as e:
                return jsonify({'success': False, 'message': str(e)}), 500
        return jsonify({'success': True})

    if eng.supabase.connected:
        try:
            return jsonify(eng.supabase.get_doorbell_logs(limit=50))
        except Exception as e:
            print(f'Supabase get_doorbell_logs fallback: {e}')

    with events_lock:
        return jsonify(list(event_history))


@app.route('/api/trigger_bell', methods=['POST'])
def trigger_bell():
    eng = get_engine()
    play_sound_host()

    event_time = datetime.datetime.now().strftime('%I:%M:%S %p')
    event = {
        'id': str(uuid.uuid4()),
        'time': event_time,
        'name': 'Manual Bell Button',
        'type': 'manual',
        'score': 1.0,
        'threshold': 1.0,
        'is_matched': False,
        'photo_code': '',
        'justification': 'Manual doorbell test triggered from control panel',
    }

    with events_lock:
        event_history.insert(0, event)
        if len(event_history) > 50:
            event_history.pop()
        payload = json.dumps(event)
        clients_snapshot = list(sse_clients)

    if eng.supabase.connected:
        eng.supabase.log_doorbell_event(event)

    for q in clients_snapshot:
        q.put(payload)

    return jsonify({'success': True})


def cleanup():
    global system_running, grabber_thread, processor_thread
    system_running = False
    if grabber_thread is not None:
        grabber_thread.join(timeout=2.0)
    if processor_thread is not None:
        processor_thread.join(timeout=2.0)


if __name__ == '__main__':
    grabber_thread = threading.Thread(target=run_frame_grabber, daemon=True)
    grabber_thread.start()

    processor_thread = threading.Thread(target=run_frame_processor, daemon=True)
    processor_thread.start()

    try:
        port = int(os.environ.get('PORT', 5000))
        app.run(host='0.0.0.0', port=port, debug=False, threaded=True)
    finally:
        cleanup()
