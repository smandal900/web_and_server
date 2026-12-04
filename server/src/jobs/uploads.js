// Housekeeping job: drops abandoned chunked uploads (assets/chunk-sweep.js), with a safe point after each one for the admin's Stop.
import { sweepExpiredUploads } from '../assets/chunk-sweep.js';
import { checkStop } from './control.js';

export const sweepUploads = () => sweepExpiredUploads(checkStop);
