// Yes/no values leave the server as 1 and 0 instead of true and false: shorter. Only the fields named here change, and only in answers:
// what clients send stays true/false, the database is untouched, and socket events (realtime/) are still sent as they were.
// web/src/api/flags.ts holds the same list and turns the numbers back into booleans as it reads an answer; the Android models do the
// same with FlagOrBool (data/FlagOrBool.kt). Keep the three lists in step: a name missing here simply stays true/false, which is safe.

export const FLAG_KEYS = new Set([
  // people and accounts
  'isAdmin', 'isOnboarded', 'isInitialized', 'shouldChangePassword', 'isElevated', 'password', 'pinCode', 'maintenanceMode', 'licensed', 'showSupportBadge',
  // photos, people, albums, sharing
  'isFavorite', 'isArchived', 'isTrashed', 'isEdited', 'isHidden', 'isImage', 'isOffline', 'hasMetadata', 'hasNextPage', 'hasSharedLink', 'shared',
  'isActivityEnabled', 'isSaved', 'inTimeline', 'allowUpload', 'allowDownload', 'showMetadata', 'isPendingSyncReset', 'current', 'success',
  // what the server offers (/server/features)
  'map', 'trash', 'search', 'smartSearch', 'facialRecognition', 'duplicateDetection', 'ocr', 'oauth', 'oauthAutoLaunch', 'passwordLogin',
  'reverseGeocoding', 'sidecar', 'configFile', 'realtimeTranscoding',
  // admin settings and user preferences, which the web reads, edits and sends back
  'enabled', 'sidebarWeb', 'gCastEnabled', 'includeEmbeddedVideos', 'mobileOverrideEnabled', 'progressive', 'temporalAQ', 'twoPass',
  'allowInsecureRequests', 'autoLaunch', 'autoRegister', 'enableCpuMemArena', 'enableMemPattern',
  // admin pages
  'running', 'supported',
]);

/** JSON.stringify replacer: a boolean under one of the FLAG_KEYS becomes 1 or 0; everything else is kept. */
export function flagReplacer(key, value) {
  return typeof value === 'boolean' && FLAG_KEYS.has(key) ? (value ? 1 : 0) : value;
}
