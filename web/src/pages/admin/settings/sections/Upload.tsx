import { SchemaFields, type Field } from '../SchemaFields';

const fields: Field[] = [
  {
    path: 'upload.parallelUploads',
    type: 'number',
    label: 'Files uploaded at the same time',
    help: 'How many files the web app uploads at once, in each browser tab, from 1 to 6. More can finish many small files sooner, but the server needs more memory. A change also reaches uploads that are already running. The phone app is not affected.',
    min: 1,
    max: 6,
    step: 1,
  },
];

export default function Upload() {
  return <SchemaFields fields={fields} />;
}
