-- The leaderboard's tables, used by api/board.js. Safe to run again.
CREATE TABLE IF NOT EXISTS cg_players (
  id     text PRIMARY KEY,
  secret text NOT NULL,      -- hash of the player's secret: only they can change their entry
  name   text,
  key    text UNIQUE,        -- the name in its plain form, so no two players share one
  at     bigint,             -- when the name was taken, in milliseconds
  scores jsonb
);
-- Counters for the limits on writes and new players.
CREATE TABLE IF NOT EXISTS cg_hits (
  key   text PRIMARY KEY,
  n     integer NOT NULL,
  until timestamptz NOT NULL
);
