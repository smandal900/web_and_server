// The idle time (System settings > Server processes) is saved by the admin page in the app child, or in this process when APP_CHILD=0.
// Either way the children that are already waiting for their idle time must hear of it: this pass-through middleware sees the save
// succeed and tells them (a child that is idle arms its timer with the new time, 0 = it stays). Mount it before the proxies.
import { forgetChildIdle } from '../core/system-config.js';
import { rewatchIdle } from './service.js';

export function followIdleSetting(req, res, next) {
  if (req.method === 'PUT' && /^\/api\/admin\/config\/?$/.test(req.path)) {
    res.once('finish', () => {
      if (res.statusCode >= 300) return;
      forgetChildIdle(); // the main process reads the setting through a few seconds of cache
      rewatchIdle();
    });
  }
  next();
}
