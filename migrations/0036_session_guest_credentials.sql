CREATE TABLE session_guests (
  id varchar PRIMARY KEY,
  session_id integer NOT NULL REFERENCES counting_sessions(id) ON DELETE CASCADE,
  invite_id integer NOT NULL REFERENCES session_invite_links(id) ON DELETE CASCADE,
  display_name varchar(80) NOT NULL,
  credential_hash varchar(64) CONSTRAINT session_guests_credential_hash_unique UNIQUE,
  expires_at timestamp NOT NULL,
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX session_guests_session_idx ON session_guests(session_id);
ALTER TABLE upload_intents ADD COLUMN guest_id varchar;
ALTER TABLE upload_intents ADD COLUMN session_id integer;
ALTER TABLE upload_intents ADD COLUMN reserved_bytes integer;
ALTER TABLE upload_intents ADD COLUMN expires_at timestamp;
