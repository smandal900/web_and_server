// Import this FIRST in a script that is started from any folder (by the system scheduler, or by hand). It reads server/.env the way
// the service does, because core/paths.js reads DB_PATH the moment it is first imported. A variable that is already set wins,
// as with `node --env-file`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '.env');
if (fs.existsSync(file)) process.loadEnvFile(file);
