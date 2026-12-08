// Run with `npm test`. Face recognition without the neural networks: alignment, grouping of faces into people, and the triggers
// that keep person_assets right. Uses a throwaway database: DB_PATH is set before the server code is loaded.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'faces-test-'));
process.env.DB_PATH = path.join(dir, 'test.db');
const { db, closeDb } = await import('../src/core/db.js');
const { alignFace, distance } = await import('../src/faces/embed.js');
const { groupFaces, DIM } = await import('../src/faces/people.js');
const { cropAround } = await import('../src/faces/picture.js');
const { getAdminConfig, setAdminConfig } = await import('../src/core/system-config.js');

after(() => {
  closeDb();
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---- helpers -------------------------------------------------------------------------------------------------------

/** A repeatable random generator (mulberry32), so a failing run can be run again. */
const random = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const unit = (rand) => {
  const v = Array.from({ length: DIM }, () => rand() * 2 - 1);
  const length = Math.hypot(...v);
  return v.map((x) => x / length);
};
const stored = (v) => {
  const length = Math.hypot(...v);
  return Buffer.from(Int8Array.from(v, (x) => Math.round((x / length) * 127)).buffer);
};
/** A face of the person whose direction is `centre`: the same direction with some noise, as a real photo of them gives. */
const faceOf = (centre, rand, noise = 0.5) => stored(centre.map((x, i) => x + noise * unit(rand)[i]));

const owner = crypto.randomUUID();
db.prepare("INSERT INTO users (id, email, name, password_hash) VALUES (?, 'a@example.com', 'A', 'x')").run(owner);
let assetNumber = 0;
const newAsset = () => {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO assets (id, owner_id, original_file_name, original_path, mime_type, type, checksum, file_size, file_created_at, file_modified_at, local_date_time)
     VALUES (?, ?, ?, ?, 'image/jpeg', 'IMAGE', ?, 1, ?, ?, ?)`,
  ).run(id, owner, `${++assetNumber}.jpg`, `${owner}/${assetNumber}.jpg`, crypto.randomBytes(20).toString('hex'), now, now, now);
  return id;
};
const addFace = (assetId, embedding, over = {}) => {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO asset_faces (id, asset_id, person_id, image_width, image_height, x1, y1, x2, y2, score, embedding, model, excluded)
     VALUES (?, ?, ?, 1000, 800, 100, 100, 200, 220, ?, ?, 'test', ?)`,
  ).run(id, assetId, over.person ?? null, over.score ?? 0.9, embedding, over.excluded ?? 0);
  return id;
};
const options = { ownerId: owner, model: 'test', maxDistance: 0.5, minFaces: 3 };
const personOf = (faceId) => db.prepare('SELECT person_id FROM asset_faces WHERE id = ?').get(faceId).person_id;

// ---- alignment and distance --------------------------------------------------------------------------------------------

describe('alignFace', () => {
  const template = [
    [38.2946, 51.6963],
    [73.5318, 51.5014],
    [56.0252, 71.7366],
    [41.5493, 92.3655],
    [70.7299, 92.2041],
  ];
  /** A picture whose red grows to the right, green downwards. */
  const picture = (size) => {
    const data = Buffer.alloc(size * size * 3);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        data[(y * size + x) * 3] = Math.round((x / size) * 255);
        data[(y * size + x) * 3 + 1] = Math.round((y / size) * 255);
      }
    }
    return { data, width: size, height: size };
  };
  const at = (out, c, x, y) => out[c * 112 * 112 + y * 112 + x];

  it('leaves a face alone whose landmarks are already where ArcFace wants them', () => {
    const out = alignFace(picture(112), template);
    // red at x = 56 of 112 is half of 255, normalised to about 0
    assert.ok(Math.abs(at(out, 0, 56, 56) - ((56 / 112) * 255 - 127.5) / 127.5) < 0.02);
    assert.ok(Math.abs(at(out, 1, 20, 80) - ((80 / 112) * 255 - 127.5) / 127.5) < 0.02);
  });
  it('shrinks a face that is twice as big, so the result is the same', () => {
    const small = alignFace(picture(112), template);
    const big = alignFace(picture(224), template.map(([x, y]) => [x * 2, y * 2]));
    for (const [x, y] of [[30, 30], [56, 56], [80, 90]]) assert.ok(Math.abs(at(small, 0, x, y) - at(big, 0, x, y)) < 0.03);
  });
  it('turns a tilted face upright: every landmark ends up on its place in the template', () => {
    // a white picture with a black dot on each landmark of a face that is turned by 30 degrees around the middle
    const angle = Math.PI / 6;
    const turned = template.map(([x, y]) => [112 + (x - 56) * Math.cos(angle) - (y - 56) * Math.sin(angle), 112 + (x - 56) * Math.sin(angle) + (y - 56) * Math.cos(angle)]);
    const size = 224;
    const data = Buffer.alloc(size * size * 3, 255);
    for (const [px, py] of turned) {
      for (let y = Math.round(py) - 3; y <= Math.round(py) + 3; y++) for (let x = Math.round(px) - 3; x <= Math.round(px) + 3; x++) data.fill(0, (y * size + x) * 3, (y * size + x) * 3 + 3);
    }
    const out = alignFace({ data, width: size, height: size }, turned);
    for (const [x, y] of template) assert.ok(at(out, 0, Math.round(x), Math.round(y)) < -0.5, `no landmark at ${x},${y}`);
    assert.ok(at(out, 0, 10, 10) > 0.5, 'the rest is white');
  });
});

describe('distance', () => {
  it('is 0 for the same face and about 1 for faces that have nothing in common', () => {
    const rand = random(1);
    const a = stored(unit(rand));
    const b = stored(unit(rand));
    const bytes = (buffer) => new Int8Array(buffer.buffer, buffer.byteOffset, DIM);
    assert.ok(distance(bytes(a), bytes(a)) < 0.02);
    assert.ok(distance(bytes(a), bytes(b)) > 0.8);
  });
});

describe('cropAround', () => {
  const face = { x1: 400, y1: 300, x2: 500, y2: 420, image_width: 1000, image_height: 800 };
  it('takes a square with room around the face', () => {
    const crop = cropAround(face, 1000, 800);
    assert.equal(crop.width, crop.height);
    assert.ok(crop.width >= 150 && crop.left <= 400 && crop.left + crop.width >= 500);
  });
  it('stays inside the picture, also at the edge and in a smaller preview', () => {
    const edge = cropAround({ ...face, x1: 0, y1: 0, x2: 100, y2: 120 }, 1000, 800);
    assert.ok(edge.left >= 0 && edge.top >= 0);
    const small = cropAround(face, 500, 400); // the box is measured in a picture twice as big
    assert.ok(small.left + small.width <= 500 && small.top + small.height <= 400);
    assert.ok(Math.abs(small.left + small.width / 2 - 225) <= 1);
  });
});

// ---- grouping ------------------------------------------------------------------------------------------------------

describe('groupFaces', () => {
  let anna; // set by the first test, used by the second
  it('makes a person of three or more alike faces and leaves the strangers alone', async () => {
    const rand = random(7);
    const [annaCentre, ben] = [unit(rand), unit(rand)];
    const faces = { anna: [], ben: [], strangers: [] };
    for (let i = 0; i < 5; i++) faces.anna.push(addFace(newAsset(), faceOf(annaCentre, rand)));
    for (let i = 0; i < 3; i++) faces.ben.push(addFace(newAsset(), faceOf(ben, rand)));
    for (let i = 0; i < 4; i++) faces.strangers.push(addFace(newAsset(), stored(unit(rand))));

    const { created, attached } = await groupFaces(options);
    assert.equal(created.length, 2);
    assert.equal(attached, 0);
    assert.equal(new Set(faces.anna.map(personOf)).size, 1);
    assert.equal(new Set(faces.ben.map(personOf)).size, 1);
    assert.notEqual(personOf(faces.anna[0]), personOf(faces.ben[0]));
    assert.ok(created.includes(personOf(faces.anna[0])));
    for (const stranger of faces.strangers) assert.equal(personOf(stranger), null);
    // the person's picture is one of their own faces
    const annaPerson = db.prepare('SELECT face_id FROM people WHERE id = ?').get(personOf(faces.anna[0]));
    assert.ok(faces.anna.includes(annaPerson.face_id));
    // and person_assets (kept by the triggers) lists each photo
    assert.equal(db.prepare('SELECT COUNT(*) n FROM person_assets WHERE person_id = ?').get(personOf(faces.anna[0])).n, 5);
    anna = { centre: annaCentre, person: personOf(faces.anna[0]), rand };
  });

  it('adds a new photo of a known person to them, and does not look at the same faces twice', async () => {
    const { centre, person, rand } = anna;
    const face = addFace(newAsset(), faceOf(centre, rand));
    const { created, attached } = await groupFaces(options);
    assert.equal(attached, 1);
    assert.equal(created.length, 0);
    assert.equal(personOf(face), person);
    assert.deepEqual(await groupFaces(options), { attached: 0, created: [] });
  });

  it('keeps two loose faces apart until a third alike one arrives, then makes a person of all three', async () => {
    const rand = random(99);
    const carl = unit(rand);
    const first = [addFace(newAsset(), faceOf(carl, rand)), addFace(newAsset(), faceOf(carl, rand))];
    assert.equal((await groupFaces(options)).created.length, 0);
    for (const face of first) assert.equal(personOf(face), null);
    const third = addFace(newAsset(), faceOf(carl, rand));
    const { created } = await groupFaces(options);
    assert.equal(created.length, 1);
    assert.equal(new Set([...first, third].map(personOf)).size, 1);
  });

  it('ignores faces that were taken off a person, and faces of another model', async () => {
    const rand = random(5);
    const dora = unit(rand);
    const refused = [1, 2, 3].map(() => addFace(newAsset(), faceOf(dora, rand), { excluded: 1 }));
    const other = [1, 2, 3].map(() => addFace(newAsset(), faceOf(dora, rand)));
    db.prepare("UPDATE asset_faces SET model = 'other' WHERE id IN (?, ?, ?)").run(...other);
    assert.equal((await groupFaces(options)).created.length, 0);
    for (const face of [...refused, ...other]) assert.equal(personOf(face), null);
  });

  it('stops where it is asked to, and what it saved stays', async () => {
    const rand = random(11);
    const eve = unit(rand);
    const faces = [1, 2, 3, 4].map(() => addFace(newAsset(), faceOf(eve, rand)));
    let ticks = 0;
    await assert.rejects(
      groupFaces({
        ...options,
        tick: async () => {
          if (++ticks > 2) throw new Error('stopped');
        },
      }),
      /stopped/,
    );
    // the person made before the stop is saved whole, and a new run does not make another one of the same faces
    const person = personOf(faces[0]);
    assert.ok(person);
    assert.equal((await groupFaces(options)).created.length, 0);
    assert.deepEqual(new Set(faces.map(personOf)), new Set([person]));
  });
});

// ---- person_assets stays right -----------------------------------------------------------------------------------------

describe('person_assets triggers', () => {
  const people = () => {
    const make = () => {
      const id = crypto.randomUUID();
      db.prepare('INSERT INTO people (id, owner_id) VALUES (?, ?)').run(id, owner);
      return id;
    };
    return [make(), make()];
  };
  const photosOf = (person) => db.prepare('SELECT asset_id FROM person_assets WHERE person_id = ?').all(person).map((r) => r.asset_id);

  it('follows a face that is given, moved and removed', () => {
    const [p, q] = people();
    const asset = newAsset();
    const face = addFace(asset, null, { person: p });
    assert.deepEqual(photosOf(p), [asset]);
    db.prepare('UPDATE asset_faces SET person_id = ? WHERE id = ?').run(q, face);
    assert.deepEqual(photosOf(p), []);
    assert.deepEqual(photosOf(q), [asset]);
    db.prepare('UPDATE asset_faces SET person_id = NULL WHERE id = ?').run(face);
    assert.deepEqual(photosOf(q), []);
  });

  it('keeps a photo of a person while another of their faces is still in it', () => {
    const [p] = people();
    const asset = newAsset();
    const one = addFace(asset, null, { person: p });
    const two = addFace(asset, null, { person: p });
    db.prepare('DELETE FROM asset_faces WHERE id = ?').run(one);
    assert.deepEqual(photosOf(p), [asset]);
    db.prepare('DELETE FROM asset_faces WHERE id = ?').run(two);
    assert.deepEqual(photosOf(p), []);
  });

  it('goes with a deleted photo or a deleted person', () => {
    const [p, q] = people();
    const gone = newAsset();
    const kept = newAsset();
    addFace(gone, null, { person: p });
    const face = addFace(kept, null, { person: q });
    db.prepare('DELETE FROM assets WHERE id = ?').run(gone);
    assert.deepEqual(photosOf(p), []);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM asset_faces WHERE asset_id = ?').get(gone).n, 0);
    db.prepare('DELETE FROM people WHERE id = ?').run(q);
    assert.deepEqual(photosOf(q), []);
    assert.equal(personOf(face), null); // the face stays, as nobody's
  });
});

// ---- settings ------------------------------------------------------------------------------------------------------------

describe('face recognition settings', () => {
  const store = (config) =>
    db.prepare("INSERT INTO settings (key, value) VALUES ('admin-config', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(config));

  it('is on with the small model when nothing was saved', () => {
    db.prepare("DELETE FROM settings WHERE key = 'admin-config'").run();
    const { machineLearning: ml } = getAdminConfig();
    assert.equal(ml.enabled, true);
    assert.deepEqual([ml.facialRecognition.enabled, ml.facialRecognition.modelName], [true, 'buffalo_s']);
  });

  it('does not keep the old defaults that an earlier save of the whole config left behind', () => {
    const old = getAdminConfig();
    old.machineLearning.enabled = false;
    old.machineLearning.facialRecognition = { enabled: false, maxDistance: 0.5, minFaces: 3, minScore: 0.7, modelName: 'buffalo_l' };
    store(old);
    const { machineLearning: ml } = getAdminConfig();
    assert.equal(ml.enabled, true);
    assert.deepEqual([ml.facialRecognition.enabled, ml.facialRecognition.modelName], [true, 'buffalo_s']);
  });

  it('keeps a setting saved after the update, even one that equals the old defaults', () => {
    const chosen = getAdminConfig();
    chosen.machineLearning.facialRecognition = { enabled: false, maxDistance: 0.5, minFaces: 3, minScore: 0.7, modelName: 'buffalo_l' };
    setAdminConfig(chosen); // the page saves machineLearning.enabled = true with it
    assert.equal(getAdminConfig().machineLearning.facialRecognition.enabled, false);
    assert.equal(getAdminConfig().machineLearning.facialRecognition.modelName, 'buffalo_l');
  });

  it('keeps what the admin chose', () => {
    const chosen = getAdminConfig();
    chosen.machineLearning.facialRecognition.enabled = false; // switched off on purpose: the model is no longer the old one
    setAdminConfig(chosen);
    assert.equal(getAdminConfig().machineLearning.facialRecognition.enabled, false);
    const large = getAdminConfig();
    large.machineLearning.facialRecognition = { ...large.machineLearning.facialRecognition, enabled: true, modelName: 'buffalo_l', minFaces: 5 };
    setAdminConfig(large);
    const { facialRecognition: fr } = getAdminConfig().machineLearning;
    assert.deepEqual([fr.enabled, fr.modelName, fr.minFaces], [true, 'buffalo_l', 5]);
  });
});
