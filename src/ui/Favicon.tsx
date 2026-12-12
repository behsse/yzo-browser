import { useEffect, useState } from "react";
import { displayHost } from "../lib/url";

/** Window event sent when a favicon fails to load, so useMissingFavicons can look the icon up again. */
export const FAVICON_BROKEN_EVENT = "yzo:favicon-broken";

/** Icons loaded through the main process, by URL: shared by every Favicon on screen. */
const loadedIcons = new Map<string, Promise<string | null>>();

/**
 * Turns a favicon into something the UI may show. The UI's content security policy allows no image
 * from the web: http(s) icons are loaded by the main process, in the tabs' session (shield, cookies),
 * and come back as data URLs.
 * @param src Favicon reported by the page or stored in the state.
 * @returns Promise of a data URL, or null when there is no usable icon.
 */
function loadIcon(src: string): Promise<string | null> {
  if (src.startsWith("data:image/")) return Promise.resolve(src);
  if (!/^https?:/i.test(src) || !window.yzo?.faviconImage) return Promise.resolve(null);
  let pending = loadedIcons.get(src);
  if (!pending) {
    pending = window.yzo.faviconImage(src).catch(() => null);
    loadedIcons.set(src, pending);
  }
  return pending;
}

/**
 * Reads an icon once it is loaded.
 * @param src Favicon URL or data URL.
 * @returns The data URL once ready, null meanwhile or when it failed.
 */
function useIcon(src: string | null): { image: string | null; failed: boolean } {
  const [state, setState] = useState<{ src: string | null; image: string | null; failed: boolean }>({ src: null, image: null, failed: false });
  useEffect(() => {
    if (!src) return;
    let alive = true;
    void loadIcon(src).then((image) => {
      if (alive) setState({ src, image, failed: image === null });
    });
    return () => {
      alive = false;
    };
  }, [src]);
  return state.src === src ? state : { image: null, failed: false };
}

/**
 * Shows a page favicon, falling back to the host's first letter when the page has none or the image
 * fails to load.
 * @param props.src Favicon URL reported by the page.
 * @param props.url Page URL, used for the fallback letter.
 * @param props.size Pixel size (default 16).
 * @returns Image or letter badge.
 */
export function Favicon({ src, url, size = 16 }: { src: string | null; url: string; size?: number }) {
  const [broken, setBroken] = useState<string | null>(null);
  const { image, failed } = useIcon(src);
  useEffect(() => {
    if (src && failed) window.dispatchEvent(new CustomEvent(FAVICON_BROKEN_EVENT, { detail: src }));
  }, [src, failed]);
  if (src && image && broken !== image) {
    return (
      <img
        className="favicon"
        src={image}
        width={size}
        height={size}
        alt=""
        onError={() => {
          setBroken(image);
          window.dispatchEvent(new CustomEvent(FAVICON_BROKEN_EVENT, { detail: src }));
        }}
      />
    );
  }
  const letter = displayHost(url).charAt(0).toUpperCase() || "•";
  return (
    <span className="favicon favicon-letter" style={{ width: size, height: size, fontSize: size * 0.62 }} aria-hidden="true">
      {letter}
    </span>
  );
}
