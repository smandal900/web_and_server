// Grouping faces into people, the way Immich's facial recognition job does (DBSCAN on the face numbers):
//  1. a face that is close enough (distance <= maxDistance) to a face of an existing person joins that person;
//  2. a face that has at least `minFaces - 1` close neighbours among the faces that belong to nobody starts a new person together
//     with them, and the group grows through every member that has enough neighbours itself;
//  3. anything else stays with nobody. A later photo may bring it a neighbour, so it is looked at again then.
// It reads the numbers into one block of memory (512 bytes a face) and compares by brute force. A face that was looked at is not
// a starting point again, so a run costs (new faces) x (faces nobody owns) x 512 multiplications, and the job calls it every 150 photos
// so the work is spread over the scan. Measured on a PC: 5,000 loose faces, all new at once, take 17 s; 100 new faces among 5,000
// loose ones and 50 people take 2.6 s. A Raspberry Pi 4 is several times slower.
import crypto from 'node:crypto';
import { db } from '../core/db.js';

export const DIM = 512;
const SCALE = 127 * 127; // dot product of two identical faces (they are stored as signed bytes: +-127 = +-1)
const EXEMPLARS = 12; // faces of a person that a new face is compared with: the 12 surest ones

/** Dot product of two stored faces that lie in memory at `a` and `b`. */
function dot(x, a, y, b) {
  let sum = 0;
  for (let k = 0; k < DIM; k += 4) sum += x[a + k] * y[b + k] + x[a + k + 1] * y[b + k + 1] + x[a + k + 2] * y[b + k + 2] + x[a + k + 3] * y[b + k + 3];
  return sum;
}

/** The faces of this owner that belong to nobody, in one block. */
function loadPool(ownerId, model) {
  const rows = db
    .prepare(
      `SELECT f.id, f.score, f.grouped, f.embedding, (f.x2 - f.x1) AS w, (f.y2 - f.y1) AS h
       FROM asset_faces f JOIN assets a ON a.id = f.asset_id
       WHERE a.owner_id = ? AND f.person_id IS NULL AND f.excluded = 0 AND length(f.embedding) = ${DIM} AND f.model = ?`,
    )
    .all(ownerId, model);
  const matrix = new Int8Array(rows.length * DIM);
  const pool = { ids: [], score: [], size: [], grouped: [], matrix };
  rows.forEach((row, i) => {
    matrix.set(new Int8Array(row.embedding.buffer, row.embedding.byteOffset, DIM), i * DIM);
    pool.ids.push(row.id);
    pool.score.push(row.score);
    pool.size.push(Math.min(row.w, row.h));
    pool.grouped.push(row.grouped);
  });
  return pool;
}

/** Every person of the owner with the numbers of their surest faces. */
function loadPeople(ownerId, model) {
  const people = [];
  for (const { id } of db.prepare('SELECT id FROM people WHERE owner_id = ?').all(ownerId)) {
    const vectors = db
      .prepare(`SELECT embedding FROM asset_faces WHERE person_id = ? AND length(embedding) = ${DIM} AND model = ? ORDER BY score DESC LIMIT ?`)
      .all(id, model, EXEMPLARS)
      .map((row) => new Int8Array(row.embedding.buffer.slice(row.embedding.byteOffset, row.embedding.byteOffset + DIM)));
    if (vectors.length) people.push({ id, vectors });
  }
  return people;
}

/**
 * Puts the faces that nobody owns into people.
 * @param {{ ownerId: string, model: string, maxDistance: number, minFaces: number, tick?: () => Promise<void> }} options
 *   `tick` runs between two faces: where the job lets other work run and ends if the admin pressed Stop
 * @returns {Promise<{ attached: number, created: string[] }>} how many faces joined people that existed, and the new people
 */
export async function groupFaces({ ownerId, model, maxDistance, minFaces, tick = async () => {} }) {
  const pool = loadPool(ownerId, model);
  const n = pool.ids.length;
  if (!n) return { attached: 0, created: [] };
  const people = loadPeople(ownerId, model);
  const limit = Math.ceil((1 - maxDistance) * SCALE); // dot >= limit  <=>  distance <= maxDistance
  const m = pool.matrix;
  const who = new Array(n).fill(null); // the person each face of the pool was given in this run
  const created = [];
  let attached = 0;

  const setPerson = db.prepare('UPDATE asset_faces SET person_id = ?, grouped = 1 WHERE id = ?');
  const markGrouped = db.prepare('UPDATE asset_faces SET grouped = 1 WHERE id = ?');

  // 1. join existing people
  if (people.length) {
    const joins = [];
    for (let i = 0; i < n; i++) {
      let best = limit - 1;
      let person = null;
      for (const p of people) {
        for (const vector of p.vectors) {
          const d = dot(m, i * DIM, vector, 0);
          if (d > best) {
            best = d;
            person = p.id;
          }
        }
      }
      if (person) {
        who[i] = person;
        joins.push([person, pool.ids[i]]);
      }
      if (i % 200 === 199) await tick();
    }
    db.transaction(() => joins.forEach(([person, face]) => setPerson.run(person, face)));
    attached = joins.length;
  }

  // the faces close to face i that are free or already in `person`
  const near = (i, person) => {
    const list = [];
    for (let j = 0; j < n; j++) if (j !== i && (who[j] === null || who[j] === person) && dot(m, i * DIM, m, j * DIM) >= limit) list.push(j);
    return list;
  };
  const isCore = (list) => list.length + 1 >= minFaces;
  // the face itself, or one of its neighbours, must have enough neighbours to be the centre of a new person
  const findCentre = (c) => {
    const own = near(c, null);
    if (isCore(own)) return { centre: c, list: own };
    for (const u of own) {
      const theirs = near(u, null);
      if (isCore(theirs)) return { centre: u, list: theirs };
    }
    return null;
  };

  // 2. new people, from the faces nobody has looked at yet (the ones looked at before only serve as neighbours)
  const candidates = [];
  for (let i = 0; i < n; i++) if (who[i] === null && !pool.grouped[i]) candidates.push(i);
  candidates.sort((a, b) => pool.score[b] * pool.size[b] - pool.score[a] * pool.size[a]);

  const seen = [];
  const flush = () => db.transaction(() => seen.splice(0).forEach((id) => markGrouped.run(id)));
  try {
    for (const c of candidates) {
      await tick();
      const found = who[c] === null ? findCentre(c) : null;
      if (found) {
        const person = makePerson(ownerId, pool, who, [found.centre, ...found.list], setPerson);
        created.push(person);
        await grow(person);
      }
      seen.push(pool.ids[c]);
    }
  } finally {
    flush(); // also when the job is stopped: what was looked at is not looked at again
  }
  return { attached, created };

  // a person grows through every member that has enough neighbours itself (the others are on the edge and stay as they are)
  async function grow(person) {
    const queue = [];
    for (let i = 0; i < n; i++) if (who[i] === person) queue.push(i);
    const added = [];
    for (let q = 0; q < queue.length; q++) {
      if (q % 20 === 19) await tick();
      const list = near(queue[q], person);
      if (!isCore(list)) continue;
      for (const j of list) {
        if (who[j] === null) {
          who[j] = person;
          added.push(pool.ids[j]);
          queue.push(j);
        }
      }
    }
    if (added.length) db.transaction(() => added.forEach((face) => setPerson.run(person, face)));
  }
}

/** Creates a person from these faces of the pool and returns its id. */
function makePerson(ownerId, pool, who, members, setPerson) {
  const id = crypto.randomUUID();
  // the picture of the person: the surest, biggest face
  const feature = members.reduce((best, i) => (pool.score[i] * pool.size[i] > pool.score[best] * pool.size[best] ? i : best), members[0]);
  db.transaction(() => {
    db.prepare('INSERT INTO people (id, owner_id, face_id) VALUES (?, ?, ?)').run(id, ownerId, pool.ids[feature]);
    for (const i of members) setPerson.run(id, pool.ids[i]);
  });
  for (const i of members) who[i] = id;
  return id;
}
