// PARENT SIDE (runs in the server). Hands an Express request to a child process (service.js) over localhost and streams the
// answer back; used by app.js and transfer.js. Nothing is buffered: request and response bodies flow through in small
// pieces, so a 2 GB video costs the server a few KB of memory.
// Mount the middleware that uses this BEFORE express.json(): the child reads the request body itself.
import http from 'node:http';
import { pipeline } from 'node:stream';
import { HttpError } from '../auth/auth.js';

const HOP_BY_HOP = ['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'proxy-connection', 'te', 'trailer'];

/** Forward the request to the service's child (started if needed). A failure goes to `next` as a 502 / 503. */
export function proxyToChild(service, req, res, next) {
  const ticket = service.begin(); // counted before the child is ready, so the idle timer cannot stop it under us
  res.once('close', () => service.end(ticket));
  forward(service, req, res, next, true, ticket);
}

function forward(service, req, res, next, firstTry, ticket) {
  service.ensure(ticket).then(
    (port) => {
      if (res.destroyed) return; // the browser gave up while the child was starting

      const headers = { ...req.headers };
      for (const h of HOP_BY_HOP) delete headers[h];
      const ip = req.socket.remoteAddress;
      headers['x-forwarded-for'] = headers['x-forwarded-for'] ? `${headers['x-forwarded-for']}, ${ip}` : ip; // for the error log
      // Without this header Node sends "Connection: close" (agent: false), and a child that answers before it has read the
      // whole body (a refused upload chunk) closes its socket with data still unread: Windows then resets the connection and
      // the answer is lost (a 502 instead of the real 409). Kept open, the child reads and drops the rest.
      headers.connection = 'keep-alive';

      let answered = false;
      // The client's request body: stop forwarding it and just read (discard) what is still coming, so the client can finish
      // sending and then read our answer. Destroying it instead would reset the client's connection.
      const dropBody = () => {
        req.unpipe(upstream);
        if (!req.complete) req.resume();
      };
      const upstream = http.request({ host: '127.0.0.1', port, method: req.method, path: req.originalUrl, headers, agent: service.agent }, (reply) => {
        answered = true;
        dropBody(); // the child answered, often before the body was read (a refused upload chunk): no more body needed
        const out = { ...reply.headers };
        for (const h of HOP_BY_HOP) delete out[h];
        res.writeHead(reply.statusCode, reply.statusMessage, out);
        res.flushHeaders(); // writeHead alone waits for the first body byte: a download that has to wait its turn (routes/downloads.js) must show in the browser at once
        pipeline(reply, res, () => {});
      });
      upstream.on('error', (error) => {
        // The child closed its side after it had already answered, or the browser left (res closed, which is how we destroy
        // the upstream below): not a failure of the child, so nothing is reported.
        if (answered || res.destroyed) return;
        // A kept-alive connection the child had just closed: try once more on a fresh one (only a request without a body).
        const bodyless = req.method === 'GET' || req.method === 'HEAD';
        if (firstTry && service.agent && bodyless && !res.headersSent && error.code === 'ECONNRESET') return forward(service, req, res, next, false, ticket);
        dropBody();
        next(new HttpError(502, `Service temporarily unavailable (the ${service.name} child did not answer: ${error.message})`));
      });
      res.on('close', () => upstream.destroy()); // the browser left: stop the child's work too
      if (firstTry) req.pipe(upstream); // not pipeline(): a failing upstream must not destroy the client's request (and its connection)
      else upstream.end();
    },
    (error) => next(new HttpError(503, `Service is starting, please retry (${error.message})`)),
  );
}
