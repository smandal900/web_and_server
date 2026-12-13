import { dateReplacer } from './dates.js';
import { flagReplacer } from './flags.js';

/** The one JSON.stringify replacer for everything the API answers: dates become seconds (dates.js), yes/no values 1 and 0 (flags.js). */
export const wireReplacer = (key, value) => dateReplacer(key, flagReplacer(key, value));
