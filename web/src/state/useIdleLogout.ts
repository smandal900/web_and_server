import { useCallback, useEffect, useRef } from 'react';
import { ApiError } from '../api/client';
import { keepAlive } from '../api/core';

/** What shows that someone is there. Listened to in the capture phase, so a page that stops an event from bubbling still counts. */
const INPUT_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll'] as const;
/** The server is told about activity at most this often. */
const REPORT_EVERY_MS = 60_000;
const CHECK_EVERY_MS = 15_000;

/** A playing video counts: someone watching a long video does not touch anything. */
const videoPlaying = () => Array.from(document.querySelectorAll('video')).some((v) => !v.paused && !v.ended);

/**
 * Logs out a login made without "remember me" after it has been idle for the time the server allows (session.idleMinutes in the server's appsettings.json, 30 in the shipped file; the server tells the page how many seconds are left, so nothing here depends on the value).
 *
 * The server is the one that ends the login; this hook tells it when the user is active (POST /auth/keep-alive, at most once a
 * minute) and finds out when the time is up. It does not log out itself: any 401 already sends the page to the login screen
 * (`setUnauthorizedHandler` in AuthProvider, which `call` runs before it throws), and the page's own notifications poll usually
 * gets that 401 first. The page's own requests do not count as activity, it makes some by itself (that poll, every minute), so
 * activity here means input, a playing video, or `markActive()`.
 *
 * Several tabs share one login. A tab that sees no activity of its own does not log out at its deadline: it asks the server
 * how long is left, because another tab may have kept the login alive. A remembered login never runs out, so the hook stops
 * after the first answer.
 *
 * @returns `markActive`, for work that goes on without input (an upload)
 */
export function useIdleLogout(loggedIn: boolean) {
  const lastActive = useRef(Date.now());
  const markActive = useCallback(() => {
    lastActive.current = Date.now();
  }, []);

  useEffect(() => {
    if (!loggedIn) return;
    let lastReported = 0; // when the server was last told the user is active
    let deadline = Infinity; // when the login ends unless someone is active, by this computer's clock
    let asking = false;
    let stopped = false;

    function stop() {
      stopped = true;
      clearInterval(timer);
      for (const type of INPUT_EVENTS) window.removeEventListener(type, onInput, { capture: true });
    }

    async function ask(active: boolean) {
      if (asking || stopped) return;
      asking = true;
      if (active) lastReported = Date.now();
      try {
        const { expiresInSeconds } = await keepAlive(active);
        if (expiresInSeconds === null) stop();
        else deadline = Date.now() + expiresInSeconds * 1000;
      } catch (error) {
        // 401: the login ended, here or in another tab, and the page is already on its way to the login screen, so there is
        // nothing left to watch. (Do not log out from here: that would clear the cache while the login page is using it.)
        // Any other failure (offline, server restarting) is tried again at the next check.
        if (error instanceof ApiError && error.status === 401) stop();
      } finally {
        asking = false;
      }
    }

    function onInput() {
      lastActive.current = Date.now();
      if (Date.now() - lastReported >= REPORT_EVERY_MS) void ask(true);
    }

    function check() {
      const now = Date.now();
      if (videoPlaying()) lastActive.current = now;
      if (lastActive.current > lastReported && now - lastReported >= REPORT_EVERY_MS) void ask(true);
      else if (now >= deadline) void ask(false);
    }

    for (const type of INPUT_EVENTS) window.addEventListener(type, onInput, { capture: true, passive: true });
    const timer = setInterval(check, CHECK_EVERY_MS);
    void ask(true); // opening a page counts, and the answer says whether this login can run out at all
    return stop;
  }, [loggedIn]);

  return markActive;
}
