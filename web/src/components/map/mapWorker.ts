// maplibre-gl 6 looks for "maplibre-gl-worker.mjs" next to the script that holds the library. Vite bundles the library into
// a hashed chunk and never writes that file, so in the built app the map's worker failed to load ("Worker failed to load")
// and no map tiles were drawn. Importing it with ?url makes Vite copy it into the build; we then tell maplibre where it is.
// Import this file (for its effect) from every component that creates a map.
import { setWorkerUrl } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';

setWorkerUrl(workerUrl);
