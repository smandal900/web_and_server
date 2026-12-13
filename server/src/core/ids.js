import crypto from 'node:crypto';

// The id of a new row (asset, album, person, user, upload...): 8 random bytes written as 16 lower-case hex characters, e.g.
// "7af7da274902b1cb". It is not a secret (what protects a photo is the sign-in, see authOrKey in routes/assets.js), it only has to
// be unique, and 64 random bits are enough for that. Older rows keep the 36-character UUID they were given; both are plain text.
// Session tokens and shared-link keys are made elsewhere and stay long.
export const newId = () => crypto.randomBytes(8).toString('hex');

/** An id made by newId(). */
export const NEW_ID = /^[0-9a-f]{16}$/;
