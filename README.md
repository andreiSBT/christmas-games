# christmas-games
a few games with a sesonal vibe.


## The leaderboard

On claude.ai the leaderboard works by itself. On the website it runs on `api/board.js` and keeps its data in a free Neon (Postgres) database, `christmas-games-db`, connected to the project in Vercel under **Storage**.

To set it up again with a new database:

1. In Vercel, open this project and go to **Storage**.
2. Create a **Neon** database (free plan) and connect it to the project.
3. Run `db/schema.sql` in the database's SQL editor.
4. Redeploy the project.

Without a database the game still works, just without the leaderboard.
