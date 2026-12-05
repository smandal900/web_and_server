// CHILD SIDE of the app child, started by app.js: every request that is not an upload or a download. The API groups (API_GROUPS of
// app.js) arrive in ROUTE_GROUPS; the built React app (web/build) answers whatever is not /api.
import { startRouteWorker } from './route-worker.js';

await startRouteWorker('app', { web: true });
