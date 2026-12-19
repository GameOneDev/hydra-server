-- Which admin sessions an account may still use.
--
-- A launcher admin session is a signed cookie naming the account and this
-- number as it was when the cookie was issued. Taking the account's admin
-- access away (off the list, blocked, deleted) bumps it, so every cookie
-- issued before stops working for good — putting the account back on the
-- list later does not bring them back. A missing row is generation 0.
--
-- No foreign key on purpose: the row has to outlive a deleted account, or an
-- account that signs in again would start over at 0 and revive old cookies.
CREATE TABLE admin_session_generations (
    user_id TEXT PRIMARY KEY,
    generation INTEGER NOT NULL DEFAULT 0
);
