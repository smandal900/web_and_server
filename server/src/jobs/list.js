// The housekeeping jobs, in the order they run: jobs/index.js runs them, and the admin page (routes/admin.js, System settings >
// Jobs) lists them with the name and text shown there. A job's code is loaded when it runs, so the app child that only lists
// them does not load it. A job may return a short text, which the admin sees under the job when it is done (jobs/index.js).
export const JOBS = [
  {
    id: 'uploads',
    name: 'Clean up abandoned uploads',
    text: 'Removes unfinished uploads older than the resume window (see Uploads).',
    run: async () => (await import('./uploads.js')).sweepUploads(),
  },
  {
    id: 'places',
    name: 'Name the places of photos',
    text: 'Adds city and country to photos and videos that have GPS but no place yet.',
    run: async () => (await import('./places.js')).fillPlaces(),
  },
  {
    id: 'trash',
    name: 'Empty the old trash',
    text: 'Deletes for good what has been in the trash longer than the days to keep (see Trash).',
    run: async () => (await import('./trash.js')).emptyOldTrash(),
  },
  {
    id: 'previews',
    name: 'Delete old previews',
    text: 'Removes on-demand previews nobody has viewed lately (see Image settings).',
    run: async () => (await import('./previews.js')).sweepOldPreviews(),
  },
  {
    id: 'similar',
    name: 'Group similar photos',
    text: 'Finds photos taken seconds apart that look alike, so every app shows them as one tile. New photos are grouped as they arrive; this fills in older ones.',
    run: async () => (await import('./similar.js')).groupSimilarPhotos(),
  },
  // last: it can take a long time on a big library, so the quick jobs are not kept waiting behind it
  {
    id: 'create-previews',
    name: 'Create previews',
    text: 'Renders the preview of every photo and video that has none. Does nothing while previews on demand is on (see Image settings).',
    run: async () => (await import('./previews.js')).createMissingPreviews(),
  },
];

export const isJobId = (id) => JOBS.some((job) => job.id === id);
