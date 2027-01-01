/* The online leaderboard for the game outside claude.ai. It runs on Vercel and keeps its data in a Redis database (Upstash), which is
   connected to the project under Storage and gives the two settings read below.
   GET  /api/board            everyone on the board: {names: {id: {name, key, at}}, scores: {id: {...}}}
   GET  /api/board?key=ann    who has that user name: {id} or {}
   POST /api/board            {id, secret, kind: 'names' | 'scores', data} saves a player's own entry, or removes it when data is null
   The first write of an id fixes its secret, so nobody else can change that entry. Scores come from the player's own phone, so they can't be proved. */
const {createHash} = require('crypto');
const BASE = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const MOST_PLAYERS = 2000, WRITES_A_MINUTE = 40, NEW_A_DAY = 20;

async function redis(...commands) {
  const r = await fetch(BASE + '/pipeline', {method: 'POST', headers: {Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json'}, body: JSON.stringify(commands)});
  if (!r.ok) throw new Error('database ' + r.status);
  return (await r.json()).map(q => { if (q.error) throw new Error(q.error); return q.result });
}
const sha = v => createHash('sha256').update(String(v)).digest('hex');
const nameKey = v => { const q = String(v).normalize('NFKC').toLowerCase(); return q.replace(/[^\p{L}\p{N}]/gu, '') || q.replace(/\s/g, '') };
const word = v => typeof v === 'string' && /^[A-Za-z]{1,16}$/.test(v) ? v : undefined;
const SCORE = /^((snow_|flake_)?best(_easy|_hard)?|chess|chess_top|chessWins|chess_[wg][1-8])$/;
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
function pairs(list) { const o = {}; for (let i = 0; i < (list || []).length; i += 2) o[list[i]] = JSON.parse(list[i + 1]); return o }

module.exports = async (req, res) => {
  const say = (code, body) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store'); res.end(JSON.stringify(body)) };
  if (!BASE || !TOKEN) return say(501, {error: 'not set up'});
  try {
    if (req.method === 'GET') {
      const key = new URL(req.url, 'http://x').searchParams.get('key');
      if (key !== null) { const [id] = await redis(['HGET', 'cg:keys', key.slice(0, 40)]); return say(200, id ? {id} : {}) }
      const [names, scores] = await redis(['HGETALL', 'cg:names'], ['HGETALL', 'cg:scores']);
      return say(200, {names: pairs(names), scores: pairs(scores)});
    }
    if (req.method !== 'POST') return say(405, {error: 'method'});
    let body = req.body;
    if (body === undefined) { body = ''; for await (const part of req) { body += part; if (body.length > 40000) return say(413, {error: 'too big'}) } }
    if (typeof body === 'string') try { body = JSON.parse(body) } catch { return say(400, {error: 'bad'}) }
    const {id, secret, kind, data} = body || {};
    if (!/^[a-z0-9]{20,40}$/.test(id) || !/^[a-z0-9]{20,80}$/.test(secret) || !['names', 'scores'].includes(kind) || data !== null && (typeof data !== 'object' || Array.isArray(data)) || JSON.stringify(data).length > 40000) return say(400, {error: 'bad'});

    const from = sha(String(req.headers['x-forwarded-for'] || '').split(',')[0]).slice(0, 16), minute = 'cg:rate:' + from + ':' + Math.floor(Date.now() / 6e4), day = 'cg:new:' + from + ':' + Math.floor(Date.now() / 864e5);
    const [count, , owner, players] = await redis(['INCR', minute], ['EXPIRE', minute, 120], ['HGET', 'cg:who', id], ['HLEN', 'cg:who']);
    if (count > WRITES_A_MINUTE) return say(429, {error: 'slow down'});
    if (owner === null) {
      if (data === null) return say(200, {});
      const [fresh] = await redis(['INCR', day], ['EXPIRE', day, 90000]);
      if (players >= MOST_PLAYERS || fresh > NEW_A_DAY) return say(429, {error: 'full'});
      await redis(['HSETNX', 'cg:who', id, sha(secret)]);
      const [now] = await redis(['HGET', 'cg:who', id]);
      if (now !== sha(secret)) return say(403, {error: 'not yours'});
    } else if (owner !== sha(secret)) return say(403, {error: 'not yours'});

    const [had] = await redis(['HGET', 'cg:names', id]), old = had ? JSON.parse(had) : null;
    const free = async key => { const [holder] = await redis(['HGET', 'cg:keys', key]); if (holder === id) await redis(['HDEL', 'cg:keys', key]) };
    if (kind === 'names') {
      if (data === null) { await redis(['HDEL', 'cg:names', id], ['HDEL', 'cg:scores', id]); if (old) await free(old.key); return say(200, {}) }
      const name = typeof data.name === 'string' ? data.name.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2060-\u206f]/g, '').trim().slice(0, 12) : '', key = nameKey(name);
      if (!key) return say(400, {error: 'bad'});
      await redis(['HSETNX', 'cg:keys', key, id]); // the first to ask gets it
      const [holder] = await redis(['HGET', 'cg:keys', key]);
      if (holder !== id) return say(409, {error: 'taken'});
      await redis(['HSET', 'cg:names', id, JSON.stringify({name, key, at: old && old.key === key ? old.at : Date.now()})]);
      if (old && old.key !== key) await free(old.key);
      return say(200, {});
    }
    if (data === null) { await redis(['HDEL', 'cg:scores', id]); return say(200, {}) }
    if (!old) return say(403, {error: 'no name'});
    await redis(['HSET', 'cg:scores', id, JSON.stringify(cleanScores(data))]);
    return say(200, {});
  } catch (e) { console.error(e); return say(500, {error: 'try later'}) }
};
