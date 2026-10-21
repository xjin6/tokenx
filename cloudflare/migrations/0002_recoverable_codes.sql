-- Existing codes retain their digest and binding; unrecoverable plaintext stays NULL.
ALTER TABLE licenses ADD COLUMN code_ciphertext TEXT;
