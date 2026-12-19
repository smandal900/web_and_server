import { SchemaFields, type Field } from '../SchemaFields';

// The map is off by default: while it is on, every map in the app loads its background from the style address below, so the
// map server (tiles.immich.cloud unless you change it) sees which places are looked at. Off = nothing is requested.
const fields: Field[] = [
  {
    path: 'map.enabled',
    type: 'switch',
    label: 'Maps',
    help: 'Show the map page, the map in photo details and the place picker. The map background is loaded from the addresses below.',
  },
  { path: 'map.lightStyle', type: 'url', label: 'Light theme style URL', when: (c) => !!c.map?.enabled },
  { path: 'map.darkStyle', type: 'url', label: 'Dark theme style URL', when: (c) => !!c.map?.enabled },
];

export default function MapSettings() {
  return <SchemaFields fields={fields} />;
}
