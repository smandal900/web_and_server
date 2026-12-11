import { SchemaFields, type Field } from '../SchemaFields';

const fields: Field[] = [
  { path: 'upload.chunkSizeMiB', type: 'number', label: 'Chunk size (MiB)', help: 'Large files are sent in pieces of this size.', min: 1, max: 100 },
  {
    path: 'upload.transferRestartAfter',
    type: 'number',
    label: 'Restart the upload process after (files)',
    help: 'The server restarts its upload and download process after this many uploaded files, to give its memory back during a long backup. Pieces of a big file do not count, and an upload in progress is never cut off. 0 = never.',
    min: 0,
    max: 1000,
    step: 1,
  },
];

export default function Upload() {
  return <SchemaFields fields={fields} />;
}
