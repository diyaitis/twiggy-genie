import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { promisify } from 'node:util';
import pg from 'pg';

const derive = promisify(scrypt);
const digest = value => createHash('sha256').update(value).digest('hex');
const sessionLength = 30 * 24 * 60 * 60 * 1000;

export class DomainError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export async function openStore({ databaseUrl, sqlitePath = '.state/twiggy.sqlite', migrateState = data => data } = {}) {
  const pool = databaseUrl ? new pg.Pool({ connectionString: databaseUrl, max: 5 }) : null;
  if (!pool && sqlitePath !== ':memory:') mkdirSync(dirname(sqlitePath), { recursive: true });
  const sqlite = pool ? null : new DatabaseSync(sqlitePath);
  if (sqlite) sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  const query = async (sql, ...args) => {
    if (pool) return pool.query(sql, args);
    const statement = sqlite.prepare(sql.replace(/\$\d+/g, '?'));
    if (/^\s*SELECT/i.test(sql)) return { rows: statement.all(...args) };
    return { rowCount: statement.run(...args).changes };
  };
  await query(`CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, email TEXT UNIQUE, password TEXT, state TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0
  )`);
  await query(`CREATE TABLE IF NOT EXISTS sessions (
    hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at BIGINT NOT NULL
  )`);

  await query(`CREATE TABLE IF NOT EXISTS group_invites (
    hash TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id), expires_at BIGINT NOT NULL
  )`);

  async function state(id) {
    const { rows: [row] } = await query('SELECT state, revision FROM users WHERE id = $1', id);
    if (!row) throw new DomainError('unauthorized', 'Sign in to continue.', 401);
    return { data: migrateState(JSON.parse(row.state)), revision: row.revision };
  }

  async function issue(id, temporary = false) {
    const token = randomBytes(32).toString('base64url');
    await query('INSERT INTO sessions (hash, user_id, expires_at) VALUES ($1, $2, $3)',
      digest(token), id, Date.now() + (temporary ? sessionLength / 15 : sessionLength));
    return token;
  }

  return {
    async create(profile, credentials) {
      const id = randomUUID();
      const salt = credentials && randomBytes(16).toString('hex');
      const password = credentials && salt + ':' + Buffer.from(await derive(credentials.password, salt, 64)).toString('hex');
      try {
        await query('INSERT INTO users (id, email, password, state) VALUES ($1, $2, $3, $4)',
          id, credentials?.email ?? null, password ?? null, JSON.stringify(migrateState({
            profile, cart: { lines: [], revision: 0 }, orders: [], confirmation: null, chat: null,
          })));
      } catch (error) {
        if (error.code === '23505' || error.errcode === 2067) {
          throw new DomainError('account_exists', 'An account already uses this email.', 409);
        }
        throw error;
      }
      return { id, token: await issue(id, !credentials) };
    },
    async login(email, password) {
      const { rows: [row] } = await query('SELECT id, password FROM users WHERE email = $1', email);
      const [salt, expected] = row?.password?.split(':') ?? ['0'.repeat(32), '0'.repeat(128)];
      const candidate = Buffer.from(await derive(password, salt, 64));
      if (!row || !timingSafeEqual(candidate, Buffer.from(expected, 'hex'))) {
        throw new DomainError('bad_credentials', 'Email or password is incorrect.', 401);
      }
      return { id: row.id, token: await issue(row.id) };
    },
    async authenticate(token) {
      if (!token || !/^[\w-]{43}$/.test(token)) return null;
      const { rows: [row] } = await query('SELECT user_id FROM sessions WHERE hash = $1 AND expires_at > $2',
        digest(token), Date.now());
      return row?.user_id ?? null;
    },
    async revoke(token) {
      await query('DELETE FROM sessions WHERE hash = $1', digest(token));
    },
    async createInvite(ownerId, expires) {
      const token = randomBytes(24).toString('base64url'), hash = digest(token);
      await query('INSERT INTO group_invites (hash, owner_id, expires_at) VALUES ($1, $2, $3)',hash,ownerId,expires);
      return { token,hash,expires };
    },
    async invite(token, now) {
      if(!token || !/^[\w-]{32}$/.test(token))return null;
      const hash = digest(token);
      const {rows:[row]}=await query('SELECT owner_id, expires_at FROM group_invites WHERE hash = $1 AND expires_at > $2',hash,now);
      return row?{ownerId:row.owner_id,hash,expires:Number(row.expires_at)}:null;
    },
    async read(id) { return (await state(id)).data; },
    async mutate(id, apply) {
      for (let attempt = 0; attempt < 8; attempt++) {
        const { data, revision } = await state(id);
        const result = apply(data);
        const next = await query('UPDATE users SET state = $1, revision = revision + 1 WHERE id = $2 AND revision = $3',
          JSON.stringify(data), id, revision);
        if (next.rowCount === 1) return result;
      }
      throw new DomainError('busy', 'This cart changed in another request. Please retry.', 409);
    },
    async close() {
      if (pool) await pool.end();
      else sqlite.close();
    },
  };
}
