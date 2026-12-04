// CHILD SIDE of the API child, started by api.js: every API request that is not an upload or a download.
// The groups to mount (API_GROUPS in api.js) arrive in ROUTE_GROUPS.
import { startRouteWorker } from './route-worker.js';

await startRouteWorker('api');
