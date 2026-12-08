import { SchemaFields, type Field } from '../SchemaFields';

const on = (c: Record<string, any>) => !!c.machineLearning?.facialRecognition?.enabled;

const fields: Field[] = [
  {
    path: 'machineLearning.facialRecognition.enabled',
    type: 'switch',
    label: 'Face recognition',
    help: 'The job "Recognize faces" (see Jobs) looks for faces in the photos and groups them into people. It runs on this server; no photo is sent anywhere.',
  },
  {
    path: 'machineLearning.facialRecognition.modelName',
    type: 'select',
    label: 'Model',
    help: 'buffalo_s is small and quick, made for a Raspberry Pi. buffalo_l tells people apart better but needs about 200 MB more memory and is much slower. Faces already found are kept when you change the model; only photos looked at afterwards use the new one.',
    options: [
      { value: 'buffalo_s', label: 'buffalo_s (small, fast)' },
      { value: 'buffalo_l', label: 'buffalo_l (more exact, slow)' },
    ],
    when: on,
  },
  {
    path: 'machineLearning.facialRecognition.minScore',
    type: 'number',
    label: 'Minimum detection score',
    help: 'How sure the detector must be that it is a face (0.1 to 1). Lower finds more faces, and more things that are not faces.',
    min: 0.1,
    max: 1,
    step: 0.05,
    when: on,
  },
  {
    path: 'machineLearning.facialRecognition.maxDistance',
    type: 'number',
    label: 'Maximum distance',
    help: 'How alike two faces must be to be the same person (0.1 to 2). Lower is stricter: more people, each with fewer mix-ups.',
    min: 0.1,
    max: 2,
    step: 0.05,
    when: on,
  },
  {
    path: 'machineLearning.facialRecognition.minFaces',
    type: 'number',
    label: 'Minimum recognized faces',
    help: 'How many alike faces make a new person (at least 1). Higher keeps people who are in only a few photos out of the People page.',
    min: 1,
    step: 1,
    when: on,
  },
];

export default function FaceRecognition() {
  return <SchemaFields fields={fields} />;
}
