import { SchemaFields, type Field } from '../SchemaFields';

const format = [
  { value: 'webp', label: 'WebP' },
  { value: 'jpeg', label: 'JPEG' },
];

const fields: Field[] = [
  { path: 'image.thumbnail.size', type: 'number', label: 'Thumbnail size (px)', min: 50 },
  { path: 'image.thumbnail.format', type: 'select', label: 'Thumbnail format', options: format },
  { path: 'image.thumbnail.quality', type: 'number', label: 'Thumbnail quality', min: 1, max: 100 },
  { path: 'image.preview.size', type: 'number', label: 'Preview size (px)', min: 100 },
  { path: 'image.preview.format', type: 'select', label: 'Preview format', options: format },
  { path: 'image.preview.quality', type: 'number', label: 'Preview quality', min: 1, max: 100 },
];

export default function ImageSettings() {
  return <SchemaFields fields={fields} />;
}
