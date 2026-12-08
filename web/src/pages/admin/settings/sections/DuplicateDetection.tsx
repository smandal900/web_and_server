import { SchemaFields, type Field } from '../SchemaFields';

const on = (c: Record<string, any>) => !!c.machineLearning?.duplicateDetection?.enabled;

const fields: Field[] = [
  {
    path: 'machineLearning.duplicateDetection.enabled',
    type: 'switch',
    label: 'Duplicate detection',
    help: 'The job "Find duplicate photos" (see Jobs) looks for photos that look the same, for Utilities > Review duplicates. It reads the small thumbnails on this server; no photo is sent anywhere. Nothing is deleted until you decide on the Review duplicates page.',
  },
  {
    path: 'machineLearning.duplicateDetection.maxDifference',
    type: 'number',
    label: 'How alike photos must be',
    help: 'How many of the 128 bits of a photo\'s fingerprint may differ (0 to 32). A copy that was resized or saved again differs in 0 to 4. Lower is stricter: only copies of one picture. Higher also finds edited versions and shots taken one after another, and more that are not really duplicates. It counts from the next run of the job.',
    min: 0,
    max: 32,
    step: 1,
    when: on,
  },
];

export default function DuplicateDetection() {
  return <SchemaFields fields={fields} />;
}
