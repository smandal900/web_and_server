// emitToUser(userId, 'on_upload_success', asset): push a socket.io event to every open tab of that user.
// socket.io lives in the main server process, which registers its emitter here (server.js). The transfer child
// (startRouteWorker in children/route-worker.js) registers one that sends the event to the main process, so routes call emitToUser the same way
// wherever they run. Nothing is sent if no emitter is registered or nobody is connected.
let emitter = null;

export const setEmitter = (fn) => {
  emitter = fn;
};

export const emitToUser = (userId, event, ...args) => emitter?.(userId, event, ...args);
