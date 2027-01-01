import os
import json
import uuid
import datetime
import threading
import numpy as np
import cv2

from supabase_store import SupabaseStore


class FaceEngine:
    def __init__(self, base_dir=None):
        if base_dir is None:
            base_dir = os.path.dirname(os.path.abspath(__file__))

        self.base_dir = base_dir
        self.models_dir = os.path.join(base_dir, 'models')
        self.faces_dir = os.path.join(base_dir, 'static', 'registered_faces')

        os.makedirs(self.models_dir, exist_ok=True)
        os.makedirs(self.faces_dir, exist_ok=True)

        self.registry_file = os.path.join(self.faces_dir, 'registry.json')
        self.registry_lock = threading.RLock()
        self._model_lock = threading.Lock()

        # Model paths
        self.yunet_model = os.path.join(self.models_dir, 'face_detection_yunet_2023mar.onnx')
        self.sface_model = os.path.join(self.models_dir, 'face_recognition_sface_2021dec.onnx')

        if not os.path.exists(self.yunet_model) or not os.path.exists(self.sface_model):
            raise FileNotFoundError(
                'YuNet or SFace models are missing from the models directory. Please download them first.'
            )

        # Initialize Face Detector (YuNet)
        self.detector = cv2.FaceDetectorYN.create(
            model=self.yunet_model,
            config='',
            input_size=(320, 320),
            score_threshold=0.6,
            nms_threshold=0.3,
            top_k=10,
        )

        # Initialize Face Recognizer (SFace)
        self.recognizer = cv2.FaceRecognizerSF.create(
            model=self.sface_model,
            config='',
        )

        # Initialize Supabase persistence & in-memory photo cache (no local disk writes when Supabase is active)
        self.supabase = SupabaseStore(base_dir=self.base_dir)
        self._photo_cache = {}

        # Active face cache: [{"id", "user_id", "name", "relation", "phone", "email", "notes", "photo_code", "photo_url", "added_at", "embedding"}]
        self.registry = []
        self.load_registry()

    def load_registry(self):
        """Loads registered face profiles from Supabase (falls back to local JSON if offline)."""
        with self.registry_lock:
            if self.supabase.client:
                try:
                    self.registry = self.supabase.load_face_profiles(target_engine='sface')
                    print(f'Loaded {len(self.registry)} face profile(s) from Supabase.')
                    return
                except Exception as exc:
                    self.supabase.connected = False
                    self.supabase.last_error = str(exc)
                    print(f'Supabase load_face_profiles fallback ({exc})')

            self.registry = []
            if not os.path.exists(self.registry_file):
                with open(self.registry_file, 'w') as f:
                    json.dump([], f)
                return

            try:
                with open(self.registry_file, 'r') as f:
                    metadata = json.load(f)

                for item in metadata:
                    emb_path = os.path.join(self.faces_dir, f"{item['id']}.npy")
                    if os.path.exists(emb_path):
                        try:
                            embedding = np.load(emb_path)
                            self.registry.append({
                                'id': item['id'],
                                'user_id': item.get('user_id', item['id']),
                                'name': item['name'],
                                'full_name': item['name'],
                                'relation': item.get('relation', 'Family'),
                                'phone': item.get('phone', ''),
                                'email': item.get('email', ''),
                                'notes': item.get('notes', ''),
                                'photo_code': item.get('photo_code') or f"LOCAL-{item['id'][:8].upper()}",
                                'photo_url': '',
                                'added_at': item.get('added_at', ''),
                                'embedding': embedding,
                            })
                        except Exception as e:
                            print(f"Error loading embedding for {item['name']}: {e}")
            except Exception as e:
                print(f'Error reading registry file: {e}')

    def save_local_registry_metadata(self):
        try:
            metadata = []
            for item in self.registry:
                metadata.append({
                    'id': item['id'],
                    'user_id': item.get('user_id', item['id']),
                    'name': item['name'],
                    'relation': item.get('relation', 'Family'),
                    'phone': item.get('phone', ''),
                    'email': item.get('email', ''),
                    'notes': item.get('notes', ''),
                    'photo_code': item.get('photo_code', ''),
                    'added_at': item.get('added_at', ''),
                })
            with open(self.registry_file, 'w') as f:
                json.dump(metadata, f, indent=4)
        except Exception as e:
            print(f'Error saving registry metadata: {e}')

    def get_registered_faces(self):
        """Returns metadata list of registered faces including user details and unique photo code."""
        with self.registry_lock:
            return [{
                'id': item['id'],
                'user_id': item.get('user_id', ''),
                'name': item['name'],
                'full_name': item.get('full_name', item['name']),
                'relation': item.get('relation', 'Family'),
                'phone': item.get('phone', ''),
                'email': item.get('email', ''),
                'notes': item.get('notes', ''),
                'photo_code': item.get('photo_code', ''),
                'added_at': item.get('added_at', ''),
                'image_url': f"/api/faces/{item['id']}/photo",
            } for item in self.registry]

    def get_face_photo_bytes(self, face_id):
        """Returns JPEG bytes for a registered face from in-memory cache or Supabase Storage."""
        if face_id in self._photo_cache:
            return self._photo_cache[face_id]

        storage_path = None
        with self.registry_lock:
            for item in self.registry:
                if item['id'] == face_id:
                    storage_path = item.get('photo_url') or (
                        f"{item['photo_code']}.jpg" if item.get('photo_code') else None
                    )
                    break

        if storage_path and self.supabase.client:
            data = self.supabase.download_photo(storage_path)
            if data:
                self._photo_cache[face_id] = data
                return data

        local_path = os.path.join(self.faces_dir, f'{face_id}.jpg')
        if os.path.exists(local_path):
            with open(local_path, 'rb') as f:
                return f.read()
        return None

    def detect_faces(self, frame):
        """Detect faces in a frame and scale coordinates back to the original size."""
        h, w = frame.shape[:2]
        max_w = 640
        if w > max_w:
            scale = max_w / w
            target_w = max_w
            target_h = int(h * scale)
            resized = cv2.resize(frame, (target_w, target_h))
        else:
            scale = 1.0
            resized = frame
            target_w = w
            target_h = h

        with self._model_lock:
            self.detector.setInputSize((target_w, target_h))
            retval, faces = self.detector.detect(resized)
            faces = None if faces is None else faces.copy()

        if retval and faces is not None:
            if scale != 1.0:
                scaled_faces = faces.copy()
                scaled_faces[:, 0:14] = scaled_faces[:, 0:14] / scale
                return scaled_faces
            return faces
        return None

    def get_face_embedding(self, frame, face_box):
        """Extracts an L2-normalized 128-D face embedding from a frame and detected face box."""
        try:
            with self._model_lock:
                aligned_face = self.recognizer.alignCrop(frame, face_box).copy()
                raw_embedding = self.recognizer.feature(aligned_face).copy()
            embedding = np.asarray(raw_embedding, dtype=np.float32).reshape(1, -1)
            norm = float(np.linalg.norm(embedding))
            if not np.isfinite(norm) or norm <= 1e-6:
                return None
            return embedding / norm
        except Exception as e:
            print(f'Error generating face embedding: {e}')
            return None

    def match_face(self, embedding, threshold=0.363):
        """Compares L2-normalized embeddings against stored face profiles using cosine similarity."""
        with self.registry_lock:
            total = len(self.registry)
            if total == 0 or embedding is None:
                return {
                    'name': 'Unknown',
                    'is_known': False,
                    'score': 0.0,
                    'threshold': float(threshold),
                    'face_id': None,
                    'user_id': None,
                    'photo_code': '',
                    'relation': '',
                    'justification': 'No registered face codes in database to match against',
                }

            q_vec = np.asarray(embedding, dtype=np.float32).reshape(-1)
            q_norm = float(np.linalg.norm(q_vec))
            if q_norm > 0:
                q_vec = q_vec / q_norm

            best_item = None
            best_score = -1.0

            for item in self.registry:
                r_vec = np.asarray(item['embedding'], dtype=np.float32).reshape(-1)
                r_norm = float(np.linalg.norm(r_vec))
                if r_norm <= 1e-6:
                    continue
                r_vec = r_vec / r_norm
                score = float(np.dot(q_vec, r_vec))
                if score > best_score:
                    best_score = score
                    best_item = item

        best_score = max(0.0, best_score)
        if best_item is not None and best_score >= threshold:
            relation = best_item.get('relation') or 'Family'
            photo_code = best_item.get('photo_code') or ''
            return {
                'name': best_item['name'],
                'is_known': True,
                'score': best_score,
                'threshold': float(threshold),
                'face_id': best_item['id'],
                'user_id': best_item.get('user_id'),
                'photo_code': photo_code,
                'relation': relation,
                'justification': (
                    f"Matched {best_item['name']} ({relation}) via code {photo_code} "
                    f"— similarity {best_score:.3f} >= threshold {threshold:.3f}"
                ),
            }

        return {
            'name': 'Unknown',
            'is_known': False,
            'score': best_score,
            'threshold': float(threshold),
            'face_id': None,
            'user_id': None,
            'photo_code': '',
            'relation': '',
            'justification': (
                f"No match across {total} stored face code(s) "
                f"— best similarity {best_score:.3f} < threshold {threshold:.3f}"
            ),
        }

    def verify_match_with_supabase(self, embedding, threshold=0.363):
        """Verifies a live face directly against Supabase match_face RPC and produces match justification."""
        local_result = self.match_face(embedding, threshold=threshold)
        if not self.supabase.connected or embedding is None:
            return local_result

        rpc_match = self.supabase.match_face_rpc(embedding, threshold=threshold, target_engine='sface')
        if rpc_match:
            score = float(rpc_match.get('similarity') or local_result['score'])
            name = rpc_match.get('full_name') or local_result['name']
            relation = rpc_match.get('relation') or 'Family'
            photo_code = rpc_match.get('photo_code') or ''
            return {
                'name': name,
                'is_known': True,
                'score': score,
                'threshold': float(threshold),
                'face_id': rpc_match.get('face_id'),
                'user_id': rpc_match.get('user_id'),
                'photo_code': photo_code,
                'relation': relation,
                'justification': (
                    f"Supabase DB verified {name} ({relation}) via code {photo_code} "
                    f"— cosine similarity {score:.3f} >= threshold {threshold:.3f}"
                ),
            }

        return local_result

    def register_face(self, user_details, frame, face_box):
        """Registers user details, generates unique photo_code + embedding, and stores in Supabase."""
        if isinstance(user_details, str):
            user_details = {'full_name': user_details}

        full_name = (user_details.get('full_name') or user_details.get('name') or '').strip()
        if not full_name:
            raise ValueError('Full name is required.')

        user_details = {
            'full_name': full_name,
            'relation': user_details.get('relation') or 'Family',
            'phone': user_details.get('phone') or '',
            'email': user_details.get('email') or '',
            'notes': user_details.get('notes') or '',
        }

        embedding = self.get_face_embedding(frame, face_box)
        if embedding is None:
            raise ValueError('Could not extract facial features from image.')

        with self._model_lock:
            aligned_face = self.recognizer.alignCrop(frame, face_box).copy()
        ok, encoded = cv2.imencode('.jpg', aligned_face)
        if not ok:
            raise ValueError('Failed to encode aligned face image.')
        jpeg_bytes = encoded.tobytes()

        # Store photo + unique code + embedding exclusively in Supabase (in-memory cache only, no local disk file)
        if self.supabase.client and (self.supabase.connected or self.supabase.health_check()):
            record = self.supabase.register_user_and_face(
                user_details=user_details,
                embedding=embedding,
                jpeg_bytes=jpeg_bytes,
                model_engine='sface',
            )
            self._photo_cache[record['id']] = jpeg_bytes

            with self.registry_lock:
                self.registry.insert(0, record)

            return {
                'id': record['id'],
                'user_id': record['user_id'],
                'name': record['name'],
                'full_name': record['full_name'],
                'relation': record['relation'],
                'phone': record['phone'],
                'email': record['email'],
                'notes': record['notes'],
                'photo_code': record['photo_code'],
                'added_at': record['added_at'],
                'image_url': f"/api/faces/{record['id']}/photo",
            }

        if self.supabase.client and self.supabase.last_error:
            raise RuntimeError(f'Supabase error: {self.supabase.last_error}')

        # Local fallback if no .env Supabase credentials exist
        face_id = str(uuid.uuid4())
        photo_code = SupabaseStore.generate_photo_code()
        emb_path = os.path.join(self.faces_dir, f'{face_id}.npy')
        np.save(emb_path, embedding)
        img_path = os.path.join(self.faces_dir, f'{face_id}.jpg')
        with open(img_path, 'wb') as f:
            f.write(jpeg_bytes)

        added_at = datetime.datetime.now().strftime('%Y-%m-%d %H:%M:%S')
        record = {
            'id': face_id,
            'user_id': face_id,
            'name': full_name,
            'full_name': full_name,
            'relation': user_details['relation'],
            'phone': user_details['phone'],
            'email': user_details['email'],
            'notes': user_details['notes'],
            'photo_code': photo_code,
            'photo_url': '',
            'added_at': added_at,
            'embedding': embedding,
        }
        with self.registry_lock:
            self.registry.insert(0, record)
            self.save_local_registry_metadata()

        return {
            'id': face_id,
            'user_id': face_id,
            'name': full_name,
            'full_name': full_name,
            'relation': user_details['relation'],
            'phone': user_details['phone'],
            'email': user_details['email'],
            'notes': user_details['notes'],
            'photo_code': photo_code,
            'added_at': added_at,
            'image_url': f'/api/faces/{face_id}/photo',
        }

    def register_face_from_image(self, user_details, image_data):
        """Validates a clear face and registers it from a frame or uploaded photo."""
        faces = self.detect_faces(image_data)
        if faces is None or len(faces) == 0:
            raise ValueError('No faces detected in the image. Please ensure your face is clearly visible.')

        img_h, img_w = image_data.shape[:2]
        valid_faces = []
        for face in faces:
            x, y, w, h = float(face[0]), float(face[1]), float(face[2]), float(face[3])
            score = float(face[14]) if len(face) > 14 else 1.0
            if score < 0.78 or w < 60 or h < 60:
                continue
            # Ensure box overlaps meaningfully inside the frame and landmarks fall near the box
            if x + w <= 0 or y + h <= 0 or x >= img_w or y >= img_h:
                continue
            landmarks_x = face[4:14:2]
            landmarks_y = face[5:14:2]
            if (
                np.any(landmarks_x < x - w * 0.25)
                or np.any(landmarks_x > x + w * 1.25)
                or np.any(landmarks_y < y - h * 0.25)
                or np.any(landmarks_y > y + h * 1.25)
            ):
                continue
            valid_faces.append(face)

        if not valid_faces:
            raise ValueError('Detected face is too blurry, small, or unclear. Please face the camera directly.')

        # Rank by confidence * area so a huge background false-positive never beats a clear face
        faces_sorted = sorted(
            valid_faces,
            key=lambda f: float(f[14]) * float(f[2]) * float(f[3]),
            reverse=True,
        )
        return self.register_face(user_details, image_data, faces_sorted[0])

    def delete_face(self, face_id):
        """Deletes a face profile from Supabase and local cache."""
        with self.registry_lock:
            item_to_remove = next((item for item in self.registry if item['id'] == face_id), None)
            if not item_to_remove:
                return False

            if self.supabase.client and (self.supabase.connected or self.supabase.health_check()):
                storage_path = item_to_remove.get('photo_url') or (
                    f"{item_to_remove['photo_code']}.jpg" if item_to_remove.get('photo_code') else None
                )
                self.supabase.delete_face_profile(
                    face_id=face_id,
                    user_id=item_to_remove.get('user_id'),
                    storage_path=storage_path,
                )

            self.registry.remove(item_to_remove)
            self._photo_cache.pop(face_id, None)
            if not self.supabase.connected:
                self.save_local_registry_metadata()

        for ext in ('.jpg', '.npy'):
            file_path = os.path.join(self.faces_dir, f'{face_id}{ext}')
            if os.path.exists(file_path):
                try:
                    os.remove(file_path)
                except Exception as e:
                    print(f'Error deleting file {file_path}: {e}')

        return True
