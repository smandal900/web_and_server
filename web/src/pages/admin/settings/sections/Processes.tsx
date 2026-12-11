import { SchemaFields, type Field } from '../SchemaFields';

const fields: Field[] = [
  {
    path: 'processes.idleSeconds',
    type: 'number',
    label: 'Stop a process when idle (seconds)',
    help: 'The server runs the web app and API, and the uploads and downloads, in separate processes that start when a request needs them. Each one stops after this long without a request and starts again by itself with the next one, which gives its memory back. The same for both. 0 = keep them running. A change counts within a few seconds.',
    min: 0,
    max: 86400,
    step: 1,
  },
];

export default function Processes() {
  return <SchemaFields fields={fields} />;
}
