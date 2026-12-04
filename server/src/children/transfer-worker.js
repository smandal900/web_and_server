// CHILD SIDE of the transfer child, started by transfer.js: the upload and download APIs, and the heavy work of an upload
// (hashing, metadata, thumbnails, joining chunks). The groups to mount (TRANSFER_GROUPS in routes/index.js) arrive in ROUTE_GROUPS.
import { startRouteWorker } from './route-worker.js';

await startRouteWorker('transfer');
