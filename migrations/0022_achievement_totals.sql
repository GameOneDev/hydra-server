-- How many achievements a game has in all. The launcher syncs only the ones a
-- player unlocked, so the total has to come from the store. Kept apart from
-- game_metadata, whose fetched_at is about the name and holds back the next
-- attempt at it.
CREATE TABLE game_achievement_totals (
    shop TEXT NOT NULL,
    object_id TEXT NOT NULL,
    -- NULL when the store lists none, or hasn't answered yet.
    total INTEGER,
    check_again_at TEXT NOT NULL,
    PRIMARY KEY (shop, object_id)
);
