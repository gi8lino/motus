ALTER TABLE authentication_settings ADD COLUMN IF NOT EXISTS trusted_subject_headers TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS display_name_override TEXT;
-- Preserve existing user choices; only an explicit reset opts existing users into provider updates.
UPDATE users SET display_name_override = name WHERE display_name_override IS NULL;
ALTER TABLE users ALTER COLUMN display_name_override SET DEFAULT '';
ALTER TABLE users ALTER COLUMN display_name_override SET NOT NULL;
