-- Preserve historical email spelling while matching the normalized login lookup.
CREATE UNIQUE INDEX users_lower_email_key ON users (lower(email));
