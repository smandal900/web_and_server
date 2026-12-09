import { SchemaFields, type Field } from '../SchemaFields';

const fields: Field[] = [
  { path: 'upload.chunkSizeMiB', type: 'number', label: 'Chunk size (MiB)', help: 'Large files are sent in pieces of this size.', min: 1, max: 100 },
];

export default function Upload() {
  return <SchemaFields fields={fields} />;
}
