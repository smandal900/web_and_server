// The one table of "which router answers which URL", used by index.js. Add a router here and it is mounted.
//
// Each row: [URL prefix under /api, module, name of the exported router]. The order inside a group matters.
export const GROUPS = {
  core: [
    ['/server', './server.js', 'router'],
    ['/public', './public.js', 'router'],
    ['/auth', './auth.js', 'router'],
    ['/users', './users.js', 'router'],
    ['/config', './config.js', 'router'],
    ['/sessions', './sessions.js', 'router'],
    ['/cluster-groups', './cluster-groups.js', 'router'],
    ['/', './library.js', 'router'],
    ['/error-logs', './error-logs.js', 'router'],
    ['/albums', './albums.js', 'router'],
    ['/activities', './albums.js', 'activitiesRouter'],
    ['/people', './organize.js', 'peopleRouter'],
    ['/faces', './organize.js', 'facesRouter'],
    ['/tags', './organize.js', 'tagsRouter'],
    ['/stacks', './organize.js', 'stacksRouter'],
    ['/partners', './sharing.js', 'partnersRouter'],
    ['/shared-links', './sharing.js', 'sharedLinksRouter'],
    ['/duplicates', './duplicates.js', 'router'],
    ['/search', './discover.js', 'searchRouter'],
    ['/map', './discover.js', 'mapRouter'],
    ['/view', './discover.js', 'viewRouter'],
    ['/memories', './discover.js', 'memoriesRouter'],
    ['/trash', './discover.js', 'trashRouter'],
  ],
  timeline: [['/timeline', './timeline.js', 'router']],
  // reads and changes of existing assets; it must come before upload, because visitors of a shared link carry a key, not a login
  media: [
    ['/assets', './assets.js', 'router'],
    ['/download', './downloads.js', 'router'],
  ],
  upload: [
    ['/assets/chunked', './chunked-uploads.js', 'router'],
    ['/admin/import-files', './admin-import.js', 'router'], // before the admin group, which only answers the folder listing
    ['/assets', './assets-upload.js', 'router'],
  ],
  admin: [['/admin', './admin.js', 'router']],
};

/** The groups the transfer child mounts (children/transfer.js): uploads, and downloads of originals and zips, which live in "media". */
export const TRANSFER_GROUPS = ['media', 'upload'];

/** Import the routers of these groups: [[prefix, router], ...] */
export async function loadRoutes(groups) {
  const routes = [];
  for (const group of groups) {
    for (const [prefix, file, name] of GROUPS[group]) routes.push([prefix, (await import(file))[name]]);
  }
  return routes;
}
