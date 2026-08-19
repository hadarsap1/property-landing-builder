-- Per-image alt text (accessibility — תקן ישראלי 5568) so descriptions typed in
-- the wizard survive publishing, and an edit token that lets an anonymous
-- builder session keep write access to its own ownerless listing.
ALTER TABLE listings
  ADD COLUMN IF NOT EXISTS image_alts text[],
  ADD COLUMN IF NOT EXISTS edit_token text;
