// Local model of one approved upload into an existing album, location hidden.
// The caller supplies current membership and the synthetic transform transport.
import { inspectCopy } from './checks.mjs';

const sizes = { view: [2048, 1365], thumb: [480, 320], download: [3024, 2016] };
const canEdit = role => role === 'admin' || role === 'editor';
const canRead = role => canEdit(role) || role === 'viewer';

export function hiddenPhoto({ owner, group, jpeg, currentRole, transform }) {
  const role = user => currentRole(user, group);
  if (!canEdit(role(owner))) throw new Error('upload denied');
  const original = Buffer.from(jpeg);
  const copies = new Map();
  let preparing;
  let shared = false;
  let trashed = false;

  async function checkedCopy(kind) {
    const bytes = await transform(kind, Buffer.from(original));
    try {
      await inspectCopy(bytes, ...sizes[kind]);
    } catch {
      throw new Error('copy rejected');
    }
    return bytes;
  }

  async function prepareCopies() {
    for (const kind of ['view', 'thumb']) {
      if (trashed) return false;
      if (copies.has(kind)) continue;
      const bytes = await checkedCopy(kind);
      if (trashed) return false;
      copies.set(kind, bytes);
    }
    return true;
  }

  return {
    prepare() {
      // Only coalesce work on this draft. A new upload has its own state.
      preparing ??= prepareCopies().finally(() => { preparing = undefined; });
      return preparing;
    },
    publish(user) {
      if (trashed || shared || user !== owner || !canEdit(role(user)) ||
          !copies.has('view') || !copies.has('thumb')) return false;
      shared = true;
      return true;
    },
    async read(user, kind) {
      if (trashed || (!shared && user !== owner)) return;
      const access = role(user);
      if (!canRead(access)) return;
      if (kind === 'original') {
        if (user === owner && canEdit(access)) return Buffer.from(original);
        return;
      }
      if (kind === 'download' && canEdit(access)) {
        if (user === owner) return Buffer.from(original);
        const bytes = await checkedCopy('download');
        // Access may have changed while the binding was processing the photo.
        if (!trashed && shared && canEdit(role(user))) return bytes;
        return;
      }
      const copy = copies.get(kind === 'download' ? 'view' : kind);
      if (copy) return Buffer.from(copy);
    },
    trash(user) {
      if (trashed || user !== owner || !canRead(role(user))) return false;
      trashed = true;
      shared = false;
      copies.clear();
      return true;
    },
  };
}
