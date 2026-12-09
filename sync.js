// Copies records between the phone and the cloud. The newest change wins.

export const pendingRecords = (records, pushed = {}) => records.filter(r => pushed[r.id] !== r.updatedAt);

// Decide which cloud records to save on this phone.
export function applyRemote(local, incoming, pushedBefore, firstTime, now = Date.now()) {
  const mineById = new Map(local.map(r => [r.id, r]));
  const pushed = { ...pushedBefore };
  const writes = [];
  for (const theirs of incoming) {
    const mine = mineById.get(theirs.id);
    if (mine && mine.updatedAt === theirs.updatedAt) { pushed[theirs.id] = mine.updatedAt; continue; }
    if (mine && firstTime && theirs.type === 'settings') {
      const [main, other] = theirs.updatedAt > mine.updatedAt ? [theirs, mine] : [mine, theirs];
      writes.push({
        ...main,
        costTypes: [...new Set([...(main.costTypes || []), ...(other.costTypes || [])])],
        units: [...new Set([...(main.units || []), ...(other.units || [])])],
        updatedAt: now
      });
      continue;
    }
    if (!mine || theirs.updatedAt > mine.updatedAt) {
      writes.push(theirs);
      pushed[theirs.id] = theirs.updatedAt;
    } else delete pushed[theirs.id]; // phone is newer: send it again
  }
  return { writes, pushed };
}

export const stateKey = uid => `sync:${uid}`;

// Cloud uploads have a size limit, so photos go a few at a time.
export function groups(records, maxCount = 400, maxBytes = 3000000) {
  const out = [];
  let size = 0;
  for (const r of records) {
    const bytes = (r.deleted ? 0 : r.bytes || 0) + 1000;
    if (!out.length || out.at(-1).length >= maxCount || size + bytes > maxBytes) { out.push([]); size = 0; }
    out.at(-1).push(r);
    size += bytes;
  }
  return out;
}

export async function syncOnce({ db, remote, uid }) {
  const key = stateKey(uid);
  const state = (await db.getMeta(key)) || { cursor: 0, pushed: {} };
  const { records: incoming, cursor } = await remote.pull(uid, state.cursor);
  let pushed = state.pushed;
  // Read and write in one step, so a record being saved right now is not lost.
  const received = await db.change(local => {
    const result = applyRemote(local, incoming, state.pushed, !state.lastAt);
    pushed = result.pushed;
    return result.writes;
  });
  const waiting = pendingRecords(await db.allRecords(), pushed);
  for (const part of groups(waiting)) {
    await remote.push(uid, await db.withData(part));
    for (const r of part) pushed[r.id] = r.updatedAt;
    await db.setMeta(key, { ...state, pushed });
  }
  await db.setMeta(key, { cursor, pushed, lastAt: Date.now() });
  return received;
}
