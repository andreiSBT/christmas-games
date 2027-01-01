# christmas-games
a few games with a sesonal vibe.


## The leaderboard

On claude.ai the leaderboard works by itself. On the website it runs on `api/board.js` and needs a free database, connected once:

1. In Vercel, open this project and go to **Storage**.
2. Create an **Upstash Redis** database (free plan) and connect it to the project.
3. Redeploy the project.

Until then the game still works, without the leaderboard.
