// Local experiment, one existing album per group. One SQLite row holds the
// received prefix, then the exact original, and each independently checked copy.
import { DatabaseSync } from 'node:sqlite';
import { hash, inspectCopy } from './checks.mjs';

const sizes = { view: [2048, 1365], thumb: [480, 320], download: [3024, 2016] };
const canEdit = role => role === 'admin' || role === 'editor';
const canRead = role => canEdit(role) || role === 'viewer';

// A numeric baseline stands in for existing files in this local experiment.
// The two copy estimates are replaced by their actual lengths on completion.
export function openPhotos(path, transform, {
  baseline = 0, limit = 8_000_000_000, viewBudget = 500_000, thumbBudget = 10_000,
} = {}) {
  if (![baseline, limit, viewBudget, thumbBudget].every(n => Number.isSafeInteger(n) && n >= 0) ||
      !limit || !viewBudget || !thumbBudget) throw new Error('invalid storage settings');
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA busy_timeout = 3000;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS members (
      user TEXT NOT NULL, team TEXT NOT NULL, role TEXT, revision INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (user, team)
    );
    CREATE TABLE IF NOT EXISTS photos (
      id INTEGER PRIMARY KEY, owner TEXT NOT NULL, team TEXT NOT NULL, request TEXT NOT NULL,
      size INTEGER NOT NULL CHECK (size BETWEEN 1 AND 20000000), digest TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'receiving' CHECK (state IN ('receiving','draft','shared','trash')),
      original BLOB NOT NULL DEFAULT X'', view BLOB, thumb BLOB,
      UNIQUE (owner, team, request),
      CHECK (length(original) <= size AND (state IN ('receiving','trash') OR length(original) = size)),
      CHECK (state <> 'shared' OR (view IS NOT NULL AND thumb IS NOT NULL))
    );
    CREATE TABLE IF NOT EXISTS storage (
      id INTEGER PRIMARY KEY CHECK (id=1), baseline INTEGER NOT NULL, capacity INTEGER NOT NULL,
      viewBudget INTEGER NOT NULL, thumbBudget INTEGER NOT NULL
    );
    CREATE VIEW IF NOT EXISTS usage AS
      SELECT capacity, viewBudget, thumbBudget,
        baseline + COALESCE(SUM(length(original) + COALESCE(length(view),0) +
          COALESCE(length(thumb),0)),0) AS used,
        COALESCE(SUM(CASE WHEN state <> 'trash' THEN
          size - length(original) + CASE WHEN view IS NULL THEN viewBudget ELSE 0 END +
          CASE WHEN thumb IS NULL THEN thumbBudget ELSE 0 END ELSE 0 END),0) AS reserved
      FROM storage LEFT JOIN photos ON 1 GROUP BY storage.id;

    -- Check inside the write, after conflicts have been ignored. A retry
    -- for an existing request still succeeds when capacity is exhausted.
    CREATE TRIGGER IF NOT EXISTS reserve_photo AFTER INSERT ON photos
      WHEN (SELECT used + reserved > capacity FROM usage)
      BEGIN SELECT RAISE(ABORT, 'storage full'); END;
    CREATE TRIGGER IF NOT EXISTS settle_copy AFTER UPDATE OF view, thumb ON photos
      WHEN NEW.state='draft' AND EXISTS (
        SELECT 1 FROM usage WHERE used + reserved > capacity AND
          ((OLD.view IS NULL AND length(NEW.view) > viewBudget) OR
           (OLD.thumb IS NULL AND length(NEW.thumb) > thumbBudget))
      )
      BEGIN SELECT RAISE(ABORT, 'storage full'); END;
  `);
  db.prepare('INSERT OR IGNORE INTO storage VALUES (1, ?, ?, ?, ?)').run(baseline, limit, viewBudget, thumbBudget);
  const totals = db.prepare('SELECT capacity, used, reserved FROM usage');
  function usage() {
    const { capacity, used, reserved } = totals.get();
    const total = used + reserved;
    const warning = [95, 85, 70].find(level => total * 100 >= capacity * level) ?? 0;
    return { capacity, used, reserved, total, available: Math.max(0, capacity - total), warning };
  }
  function setLimit(bytes) {
    if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new Error('invalid capacity');
    db.prepare('UPDATE storage SET capacity=? WHERE id=1').run(bytes);
  }
  const preparing = new Map();
  const membership = db.prepare('SELECT role, revision FROM members WHERE user = ? AND team = ?');
  const status = db.prepare(`SELECT owner, team, state, size, digest, length(original) AS received,
    view IS NOT NULL AS hasView, thumb IS NOT NULL AS hasThumb FROM photos WHERE id = ?`);

  // Only the test harness changes these simulated memberships.
  function setRole(user, team, role) {
    db.prepare(`INSERT INTO members(user, team, role) VALUES (?, ?, ?)
      ON CONFLICT(user, team) DO UPDATE SET role = excluded.role, revision = revision + 1
      WHERE role IS NOT excluded.role`).run(user, team, role ?? null);
  }

  function begin({ owner, team, request, size, digest }) {
    if (!canEdit(membership.get(owner, team)?.role)) throw new Error('upload denied');
    if (!request || !Number.isSafeInteger(size) || size < 1 || size > 20_000_000 ||
        !/^[a-f0-9]{64}$/.test(digest)) throw new Error('invalid upload');
    db.prepare(`INSERT INTO photos(owner, team, request, size, digest) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(owner, team, request) DO NOTHING`).run(owner, team, request, size, digest);
    const row = db.prepare('SELECT id, state, size, digest FROM photos WHERE owner=? AND team=? AND request=?')
      .get(owner, team, request);
    if (row.state === 'trash' || row.digest !== digest || row.size !== size) throw new Error('request conflict');
    return row.id;
  }

  function photo(id) {
    const info = () => status.get(id);
    const { owner, team, size, digest } = info();
    const access = user => membership.get(user, team);
    const current = (user, grant) => access(user)?.revision === grant.revision && info().state !== 'trash';
    const source = () => Buffer.from(db.prepare('SELECT original FROM photos WHERE id=?').get(id).original);
    function original() {
      const bytes = source();
      if (bytes.length !== size || hash(bytes) !== digest) throw new Error('original mismatch');
      return bytes;
    }

    function append(user, offset, chunk) {
      if (user !== owner || !canEdit(access(user)?.role) || info().state === 'trash') throw new Error('upload denied');
      if (!Number.isSafeInteger(offset) || offset < 0 || !Buffer.isBuffer(chunk) ||
          !chunk.length || offset + chunk.length > size) throw new Error('invalid range');
      const prefix = source();
      if (offset < prefix.length && prefix.subarray(offset, offset + chunk.length).equals(chunk)) return prefix.length;
      if (offset !== prefix.length) throw new Error('offset conflict');
      const bytes = Buffer.concat([prefix, chunk]);
      const complete = bytes.length === size;
      if (complete && hash(bytes) !== digest) throw new Error('original mismatch');
      // Commit bytes and the new state together. A competing append or trash
      // cannot overwrite a different prefix or resurrect the upload.
      const saved = db.prepare(`UPDATE photos SET original=?, state=?
        WHERE id=? AND state='receiving' AND length(original)=?`)
        .run(bytes, complete ? 'draft' : 'receiving', id, offset);
      if (!saved.changes) throw new Error('offset conflict');
      return bytes.length;
    }

    async function checkedCopy(kind, bytes) {
      try {
        await inspectCopy(bytes, ...sizes[kind]);
      } catch {
        throw new Error('copy rejected');
      }
      return bytes;
    }

    async function prepareCopies() {
      const grant = access(owner);
      if (info().state !== 'draft' || !canEdit(grant?.role)) return false;
      for (const [kind, flag] of [['view', 'hasView'], ['thumb', 'hasThumb']]) {
        if (info()[flag]) continue;
        const bytes = await checkedCopy(kind, await transform(kind, original()));
        // No open transaction during conversion. Check the original permission
        // revision even when a removed member has since been added back.
        const saved = db.prepare(`UPDATE photos SET ${kind}=? WHERE id=? AND state='draft'
          AND ${kind} IS NULL AND EXISTS (SELECT 1 FROM members
            WHERE user=photos.owner AND team=photos.team AND revision=?)`).run(bytes, id, grant.revision);
        if (!saved.changes) return false;
      }
      return true;
    }

    return {
      status(user) {
        if (user !== owner || !canRead(access(user)?.role)) return;
        const { state, received, hasView, hasThumb } = info();
        return { state, received, hasView: !!hasView, hasThumb: !!hasThumb };
      },
      append,
      prepare() {
        if (!preparing.has(id)) preparing.set(id, prepareCopies().finally(() => preparing.delete(id)));
        return preparing.get(id);
      },
      publish(user) {
        if (user !== owner) return false;
        return db.prepare(`UPDATE photos SET state='shared' WHERE id=? AND state='draft'
          AND view IS NOT NULL AND thumb IS NOT NULL AND EXISTS (SELECT 1 FROM members
            WHERE user=photos.owner AND team=photos.team AND role IN ('admin','editor'))`).run(id).changes === 1;
      },
      async read(user, kind) {
        const { state } = info();
        if (state !== 'shared' && !(state === 'draft' && user === owner)) return;
        const grant = access(user);
        if (!canRead(grant?.role)) return;
        if (kind === 'original') return user === owner && canEdit(grant.role) ? original() : undefined;
        if (kind === 'download' && canEdit(grant.role)) {
          if (user === owner) return original();
          const bytes = await checkedCopy('download', await transform('download', original()));
          if (current(user, grant)) return bytes;
          return;
        }
        const copy = kind === 'download' ? 'view' : kind;
        if (copy !== 'view' && copy !== 'thumb') return;
        const bytes = db.prepare(`SELECT ${copy} AS data FROM photos WHERE id=? AND state <> 'trash'`).get(id)?.data;
        if (!bytes) return;
        const checked = await checkedCopy(copy, Buffer.from(bytes));
        if (current(user, grant)) return checked;
      },
      trash(user) {
        if (user !== owner || !canRead(access(user)?.role)) return false;
        return db.prepare(`UPDATE photos SET state='trash', view=NULL, thumb=NULL
          WHERE id=? AND state <> 'trash'`).run(id).changes === 1;
      },
    };
  }

  return {
    begin, photo, setRole, usage, setLimit,
    pending: () => db.prepare(`SELECT id FROM photos WHERE state='draft'
      AND (view IS NULL OR thumb IS NULL) ORDER BY id`).all().map(row => row.id),
    close: () => db.close(),
  };
}
