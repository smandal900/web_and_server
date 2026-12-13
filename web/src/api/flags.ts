// The server sends yes/no values as 1 and 0 (server/src/core/flags.js has the same list): they become booleans again as an answer is read,
// so no component sees a number. A name missing from either list simply stays true/false, which is safe.
export const FLAG_KEYS = new Set([
  'isAdmin', 'isOnboarded', 'isInitialized', 'shouldChangePassword', 'isElevated', 'password', 'pinCode', 'maintenanceMode', 'licensed', 'showSupportBadge',
  'isFavorite', 'isArchived', 'isTrashed', 'isEdited', 'isHidden', 'isImage', 'isOffline', 'hasMetadata', 'hasNextPage', 'hasSharedLink', 'shared',
  'isActivityEnabled', 'isSaved', 'inTimeline', 'allowUpload', 'allowDownload', 'showMetadata', 'isPendingSyncReset', 'current', 'success',
  'map', 'trash', 'search', 'smartSearch', 'facialRecognition', 'duplicateDetection', 'ocr', 'oauth', 'oauthAutoLaunch', 'passwordLogin',
  'reverseGeocoding', 'sidecar', 'configFile', 'realtimeTranscoding',
  'enabled', 'sidebarWeb', 'gCastEnabled', 'includeEmbeddedVideos', 'mobileOverrideEnabled', 'progressive', 'temporalAQ', 'twoPass',
  'allowInsecureRequests', 'autoLaunch', 'autoRegister', 'enableCpuMemArena', 'enableMemPattern',
  'running', 'supported',
]);

/** JSON.parse reviver: a 1 or 0 under one of the FLAG_KEYS is a boolean; text and real booleans are kept. */
export function reviveFlags(key: string, value: unknown): unknown {
  return (value === 1 || value === 0) && FLAG_KEYS.has(key) ? value === 1 : value;
}
