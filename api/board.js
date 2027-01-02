/* The online leaderboard for the game outside claude.ai. It runs on Vercel and keeps its data in a Postgres database (Neon), which is
   connected to the project under Storage and gives the setting read below. Its tables are in db/schema.sql.
   GET  /api/board            everyone on the board: {names: {id: {name, key, at}}, scores: {id: {...}}}
   GET  /api/board?key=ann    who has that user name: {id} or {}
   POST /api/board            {id, secret, kind: 'names' | 'scores', data} saves a player's own entry, or removes it when data is null
   The first write of an id fixes its secret, so nobody else can change that entry. Scores come from the player's own phone, so they can't be proved. */
const {createHash} = require('crypto');
const {neon} = require('@neondatabase/serverless');
const sql = process.env.DATABASE_URL ? neon(process.env.DATABASE_URL) : null;
const MOST_PLAYERS = 2000, WRITES_A_MINUTE = 40, NEW_A_DAY = 20;

// counts one more hit on a limit and gives the total; old counters are cleared along the way
async function hit(key, seconds) {
  const [{n}] = await sql`INSERT INTO cg_hits (key, n, until) VALUES (${key}, 1, now() + make_interval(secs => ${seconds}))
    ON CONFLICT (key) DO UPDATE SET n = cg_hits.n + 1 RETURNING n`;
  if (n === 1) await sql`DELETE FROM cg_hits WHERE until < now()`;
  return n;
}
const sha = v => createHash('sha256').update(String(v)).digest('hex');
const nameKey = v => { const q = String(v).normalize('NFKC').toLowerCase(); return q.replace(/[^\p{L}\p{N}]/gu, '') || q.replace(/\s/g, '') };
const word = v => typeof v === 'string' && /^[A-Za-z]{1,16}$/.test(v) ? v : undefined;
const SCORE = /^((snow_|flake_|flake90_)?best(_easy|_hard)?|elo|chess|chess_top|chessWins|chess_[wg][1-8])$/;
function numbers(from) {
  const o = {};
  for (const [k, v] of Object.entries(from || {})) if (SCORE.test(k) && Number.isSafeInteger(v) && v > 0 && v <= 1e6) o[k] = v;
  return o;
}
function cleanScores(d) { // only what the board shows
  const o = numbers(d), s = {};
  for (const k of ['col', 'av', 'hat']) if (word(d[k])) o[k] = d[k];
  for (const [n, part] of Object.entries(d.s && typeof d.s === 'object' ? d.s : {}).slice(-60)) if (/^[1-9]\d{0,3}$/.test(n) && part && typeof part === 'object') { const q = numbers(part); if (Object.keys(q).length) s[n] = q }
  if (Object.keys(s).length) o.s = s;
  return o;
}
module.exports = async (req, res) => {
  const say = (code, body) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store'); res.end(JSON.stringify(body)) };
  if (!sql) return say(501, {error: 'not set up'});
  try {
    if (req.method === 'GET') {
      const key = new URL(req.url, 'http://x').searchParams.get('key');
      if (key !== null) { const [holder] = await sql`SELECT id FROM cg_players WHERE key = ${key.slice(0, 40)}`; return say(200, holder ? {id: holder.id} : {}) }
      const names = {}, scores = {};
      for (const q of await sql`SELECT id, name, key, at, scores FROM cg_players WHERE key IS NOT NULL`) { names[q.id] = {name: q.name, key: q.key, at: Number(q.at)}; if (q.scores) scores[q.id] = q.scores }
      return say(200, {names, scores});
    }
    if (req.method !== 'POST') return say(405, {error: 'method'});
    let body = req.body;
    if (body === undefined) { body = ''; for await (const part of req) { body += part; if (body.length > 40000) return say(413, {error: 'too big'}) } }
    if (typeof body === 'string') try { body = JSON.parse(body) } catch { return say(400, {error: 'bad'}) }
    const {id, secret, kind, data} = body || {};
    if (!/^[a-z0-9]{20,40}$/.test(id) || !/^[a-z0-9]{20,80}$/.test(secret) || !['names', 'scores'].includes(kind) || data !== null && (typeof data !== 'object' || Array.isArray(data)) || JSON.stringify(data).length > 40000) return say(400, {error: 'bad'});

    const from = sha(String(req.headers['x-forwarded-for'] || '').split(',')[0]).slice(0, 16);
    if (await hit('rate:' + from + ':' + Math.floor(Date.now() / 6e4), 120) > WRITES_A_MINUTE) return say(429, {error: 'slow down'});
    let [me] = await sql`SELECT secret, key FROM cg_players WHERE id = ${id}`;
    if (!me) {
      if (data === null) return say(200, {});
      const fresh = await hit('new:' + from + ':' + Math.floor(Date.now() / 864e5), 90000), [{players}] = await sql`SELECT count(*)::int AS players FROM cg_players`;
      if (players >= MOST_PLAYERS || fresh > NEW_A_DAY) return say(429, {error: 'full'});
      await sql`INSERT INTO cg_players (id, secret) VALUES (${id}, ${sha(secret)}) ON CONFLICT (id) DO NOTHING`;
      [me] = await sql`SELECT secret, key FROM cg_players WHERE id = ${id}`;
    }
    if (me.secret !== sha(secret)) return say(403, {error: 'not yours'});

    if (kind === 'names') {
      if (data === null) { await sql`UPDATE cg_players SET name = NULL, key = NULL, at = NULL, scores = NULL WHERE id = ${id}`; return say(200, {}) }
      const name = typeof data.name === 'string' ? data.name.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2060-\u206f]/g, '').trim().slice(0, 12) : '', key = nameKey(name);
      if (!key) return say(400, {error: 'bad'});
      try { await sql`UPDATE cg_players SET name = ${name}, at = CASE WHEN key = ${key} THEN at ELSE ${Date.now()}::bigint END, key = ${key} WHERE id = ${id}` } // the first to ask gets it
      catch (e) { if (e.code === '23505') return say(409, {error: 'taken'}); throw e }
      return say(200, {});
    }
    if (data === null) { await sql`UPDATE cg_players SET scores = NULL WHERE id = ${id}`; return say(200, {}) }
    const saved = await sql`UPDATE cg_players SET scores = ${JSON.stringify(cleanScores(data))}::jsonb WHERE id = ${id} AND key IS NOT NULL RETURNING id`;
    return saved.length ? say(200, {}) : say(403, {error: 'no name'});
  } catch (e) { console.error(e); return say(500, {error: 'try later'}) }
};
