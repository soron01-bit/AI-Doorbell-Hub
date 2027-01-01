import os
import json
import uuid
import datetime
import numpy as np
from dotenv import load_dotenv

try:
    from supabase import create_client, Client
except ImportError:
    create_client = None
    Client = None


class SupabaseStore:
    """Manages Supabase persistence for users, unique face photo codes, vector matching, and logs."""

    def __init__(self, base_dir=None):
        if base_dir is None:
            base_dir = os.path.dirname(os.path.abspath(__file__))

        load_dotenv(os.path.join(base_dir, '.env'))

        self.url = os.environ.get('SUPABASE_URL', '').strip().rstrip('/')
        if self.url.endswith('/rest/v1'):
            self.url = self.url[:-8]

        self.secret_key = (
            os.environ.get('SUPABASE_SECRET_KEY', '').strip()
            or os.environ.get('SUPABASE_SERVICE_ROLE_KEY', '').strip()
        )
        self.bucket = os.environ.get('SUPABASE_BUCKET', 'face-photos').strip() or 'face-photos'
        self.client = None
        self.connected = False
        self.last_error = None

        if not self.url or not self.secret_key:
            self.last_error = 'SUPABASE_URL or SUPABASE_SECRET_KEY missing in .env'
            return

        if create_client is None:
            self.last_error = 'supabase Python package is not installed'
            return

        try:
            self.client = create_client(self.url, self.secret_key)
            self.health_check()
        except Exception as exc:
            self.last_error = str(exc)
            self.connected = False

    def health_check(self):
        """Verifies database table access and marks connection status."""
        if not self.client:
            self.connected = False
            return False
        try:
            self.client.table('registered_users').select('id').limit(1).execute()
            self.connected = True
            self.last_error = None
            return True
        except Exception as exc:
            self.connected = False
            self.last_error = str(exc)
            return False

    @staticmethod
    def generate_photo_code():
        """Generates a unique human-readable code for every captured or uploaded face photo."""
        date_part = datetime.datetime.now().strftime('%Y%m%d')
        rand_part = uuid.uuid4().hex[:8].upper()
        return f'FACE-{date_part}-{rand_part}'

    @staticmethod
    def _parse_embedding(raw_emb):
        """Converts pgvector string or JSON array into a float32 numpy vector shaped (1, 128)."""
        if raw_emb is None:
            return None
        if isinstance(raw_emb, str):
            arr = json.loads(raw_emb)
        else:
            arr = raw_emb
        vec = np.asarray(arr, dtype=np.float32)
        if vec.ndim == 1:
            vec = vec.reshape(1, -1)
        return vec

    @staticmethod
    def _embedding_to_list(embedding):
        """Serializes a numpy embedding array into a flat 128-element Python float list."""
        return np.asarray(embedding, dtype=np.float32).reshape(-1).tolist()

    def load_face_profiles(self, target_engine='sface'):
        """Loads all active registered users and their unique photo codes + embeddings."""
        if not self.client:
            raise RuntimeError(self.last_error or 'Supabase client unavailable')

        resp = (
            self.client.table('face_profiles')
            .select(
                'id, user_id, photo_code, photo_url, model_engine, embedding, created_at, '
                'registered_users!inner(id, full_name, relation, phone, email, notes, is_active)'
            )
            .eq('model_engine', target_engine)
            .order('created_at', desc=True)
            .execute()
        )

        self.connected = True
        self.last_error = None
        profiles = []
        for row in resp.data or []:
            user = row.get('registered_users') or {}
            if not user.get('is_active', True):
                continue

            embedding = self._parse_embedding(row.get('embedding'))
            if embedding is None:
                continue

            profiles.append({
                'id': row['id'],
                'user_id': row['user_id'],
                'name': user.get('full_name', 'Unknown'),
                'full_name': user.get('full_name', 'Unknown'),
                'relation': user.get('relation') or 'Family',
                'phone': user.get('phone') or '',
                'email': user.get('email') or '',
                'notes': user.get('notes') or '',
                'photo_code': row['photo_code'],
                'photo_url': row.get('photo_url') or '',
                'added_at': (row.get('created_at') or '')[:19].replace('T', ' '),
                'embedding': embedding,
            })

        return profiles

    def upload_photo(self, photo_code, jpeg_bytes):
        """Uploads cropped face JPEG bytes to Supabase Storage and returns the storage path."""
        if not self.client or not jpeg_bytes:
            raise RuntimeError('Supabase client or photo bytes missing.')
        storage_path = f'{photo_code}.jpg'
        self.client.storage.from_(self.bucket).upload(
            path=storage_path,
            file=jpeg_bytes,
            file_options={'content-type': 'image/jpeg', 'upsert': 'true'},
        )
        return storage_path

    def download_photo(self, storage_path):
        """Downloads face photo bytes from Supabase Storage."""
        if not self.client or not storage_path:
            return None
        try:
            return self.client.storage.from_(self.bucket).download(storage_path)
        except Exception as exc:
            print(f'Supabase storage download warning ({storage_path}): {exc}')
            return None

    def register_user_and_face(self, user_details, embedding, jpeg_bytes, model_engine='sface'):
        """Creates a registered_users record and stores the photo's unique code + 128-D embedding."""
        if not self.client:
            raise RuntimeError(self.last_error or 'Supabase client unavailable')

        photo_code = self.generate_photo_code()
        storage_path = self.upload_photo(photo_code, jpeg_bytes)

        user_payload = {
            'full_name': user_details['full_name'].strip(),
            'relation': (user_details.get('relation') or 'Family').strip(),
            'phone': (user_details.get('phone') or '').strip() or None,
            'email': (user_details.get('email') or '').strip() or None,
            'notes': (user_details.get('notes') or '').strip() or None,
            'is_active': True,
        }

        try:
            user_resp = self.client.table('registered_users').insert(user_payload).execute()
            if not user_resp.data:
                raise RuntimeError('Failed to insert user record in Supabase.')

            user_row = user_resp.data[0]
            user_id = user_row['id']

            face_payload = {
                'user_id': user_id,
                'photo_code': photo_code,
                'photo_url': storage_path,
                'model_engine': model_engine,
                'embedding': self._embedding_to_list(embedding),
            }

            face_resp = self.client.table('face_profiles').insert(face_payload).execute()
            if not face_resp.data:
                raise RuntimeError('Failed to insert face profile in Supabase.')
            face_row = face_resp.data[0]
        except Exception:
            # Clean up uploaded photo and orphan user if DB insert fails
            try:
                self.client.storage.from_(self.bucket).remove([storage_path])
            except Exception:
                pass
            if 'user_id' in locals():
                try:
                    self.client.table('registered_users').delete().eq('id', user_id).execute()
                except Exception:
                    pass
            raise

        self.connected = True
        self.last_error = None
        return {
            'id': face_row['id'],
            'user_id': user_id,
            'name': user_row['full_name'],
            'full_name': user_row['full_name'],
            'relation': user_row.get('relation') or 'Family',
            'phone': user_row.get('phone') or '',
            'email': user_row.get('email') or '',
            'notes': user_row.get('notes') or '',
            'photo_code': photo_code,
            'photo_url': storage_path,
            'added_at': (face_row.get('created_at') or '')[:19].replace('T', ' '),
            'embedding': np.asarray(embedding, dtype=np.float32).reshape(1, -1),
        }

    def match_face_rpc(self, embedding, threshold=0.363, target_engine='sface'):
        """Queries Supabase match_face RPC to verify a match against stored database embeddings."""
        if not self.client:
            return None
        try:
            resp = self.client.rpc(
                'match_face',
                {
                    'query_embedding': self._embedding_to_list(embedding),
                    'match_threshold': float(threshold),
                    'target_engine': target_engine,
                    'match_count': 1,
                },
            ).execute()
            rows = resp.data or []
            return rows[0] if rows else None
        except Exception as exc:
            print(f'Supabase match_face RPC warning: {exc}')
            return None

    def delete_face_profile(self, face_id, user_id=None, storage_path=None):
        """Deletes a face profile, removes its photo from Storage, and cleans up empty user rows."""
        if not self.client:
            raise RuntimeError(self.last_error or 'Supabase client unavailable')

        self.client.table('face_profiles').delete().eq('id', face_id).execute()

        if storage_path:
            try:
                self.client.storage.from_(self.bucket).remove([storage_path])
            except Exception as exc:
                print(f'Supabase storage delete warning ({storage_path}): {exc}')

        if user_id:
            remaining = (
                self.client.table('face_profiles')
                .select('id')
                .eq('user_id', user_id)
                .limit(1)
                .execute()
            )
            if not (remaining.data or []):
                self.client.table('registered_users').delete().eq('id', user_id).execute()

        return True

    def log_doorbell_event(self, event):
        """Stores a justified match or unknown visitor event in doorbell_logs."""
        if not self.client:
            return None
        payload = {
            'event_type': event['type'],
            'matched_user_id': event.get('user_id') or None,
            'matched_face_id': event.get('face_id') or None,
            'matched_photo_code': event.get('photo_code') or None,
            'visitor_name': event['name'],
            'similarity_score': float(event.get('score', 0.0)),
            'threshold_used': float(event.get('threshold', 0.363)),
            'is_matched': bool(event.get('is_matched', False)),
            'justification': event.get('justification', ''),
        }
        try:
            resp = self.client.table('doorbell_logs').insert(payload).execute()
            return resp.data[0] if resp.data else None
        except Exception as exc:
            print(f'Supabase log insert warning: {exc}')
            return None

    def get_doorbell_logs(self, limit=50):
        """Fetches recent doorbell logs with match justification."""
        if not self.client:
            return []
        resp = (
            self.client.table('doorbell_logs')
            .select(
                'id, event_type, matched_user_id, matched_face_id, matched_photo_code, '
                'visitor_name, similarity_score, threshold_used, is_matched, justification, created_at'
            )
            .order('created_at', desc=True)
            .limit(limit)
            .execute()
        )
        logs = []
        for row in resp.data or []:
            created_raw = row.get('created_at') or ''
            display_time = created_raw
            if created_raw:
                try:
                    dt = datetime.datetime.fromisoformat(created_raw.replace('Z', '+00:00')).astimezone()
                    display_time = dt.strftime('%I:%M:%S %p')
                except ValueError:
                    display_time = created_raw[:19].replace('T', ' ')

            logs.append({
                'id': row['id'],
                'time': display_time,
                'name': row['visitor_name'],
                'type': row['event_type'],
                'score': round(float(row.get('similarity_score') or 0.0), 3),
                'threshold': round(float(row.get('threshold_used') or 0.0), 3),
                'is_matched': bool(row.get('is_matched', False)),
                'photo_code': row.get('matched_photo_code') or '',
                'justification': row.get('justification') or '',
            })
        return logs

    def clear_doorbell_logs(self):
        """Deletes all rows in doorbell_logs."""
        if not self.client:
            return False
        self.client.table('doorbell_logs').delete().neq(
            'id', '00000000-0000-0000-0000-000000000000'
        ).execute()
        return True

