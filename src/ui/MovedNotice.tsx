import { useState } from 'react';

/** The game's new home. Players still on the old address are pointed here. */
export const NEW_SITE = 'https://driverstationplus.vercel.app/';
const NEW_HOST = new URL(NEW_SITE).hostname;
const DISMISSED_KEY = 'drive-practice.moved-dismissed';

/**
 * A card in the main screen's corner, shown everywhere but the new address,
 * telling players the game has moved and taking them there. Closing it hides
 * it until the browser tab is opened again.
 */
export function MovedNotice() {
  const [hidden, setHidden] = useState(() => {
    if (window.location.hostname === NEW_HOST) return true;
    try {
      return sessionStorage.getItem(DISMISSED_KEY) === '1';
    } catch {
      return false;
    }
  });
  if (hidden) return null;

  const close = () => {
    setHidden(true);
    try {
      sessionStorage.setItem(DISMISSED_KEY, '1');
    } catch {
      // Without storage it is just hidden for now.
    }
  };

  return (
    <aside className="moved-notice" role="status">
      <a className="moved-link" href={NEW_SITE}>
        <span className="moved-title">Driverstation+ has a new link</span>
        <span className="moved-url">{NEW_SITE.replace(/^https:\/\/|\/$/g, '')}</span>
        <span className="moved-note">
          Saved robots and settings stay on this address. Sign in to keep your record, and use Export file in the robot builder to
          bring robots along.
        </span>
        <span className="moved-go">Go there &rarr;</span>
      </a>
      <button className="moved-close" aria-label="Close" title="Close" onClick={close}>
        &times;
      </button>
    </aside>
  );
}
