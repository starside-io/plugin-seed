import { useCallback, useEffect, useState } from "react";

/**
 * The router: a handful of screens, so the History API and a few string
 * comparisons rather than a dependency.
 *
 * The host serves index.html for every path it does not own, so a deep link
 * opens the right screen. A new screen is one more member of Route, one more
 * line in parseRoute and one more case in hrefOf.
 */

export type Route = { name: "notes" } | { name: "settings" } | { name: "unknown"; path: string };

export function parseRoute(path: string): Route {
  const clean = decodeURI(path).replace(/\/+$/, "") || "/";

  if (clean === "/") return { name: "notes" };
  if (clean === "/settings") return { name: "settings" };

  return { name: "unknown", path: clean };
}

export function hrefOf(route: Route): string {
  switch (route.name) {
    case "notes":
      return "/";
    case "settings":
      return "/settings";
    default:
      return route.path;
  }
}

export function navigate(path: string): void {
  if (path === `${window.location.pathname}${window.location.search}`) return;
  window.history.pushState({}, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

export function useRoute(): Route {
  const [path, setPath] = useState(() => window.location.pathname);

  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  return parseRoute(path);
}

/** For an anchor that should navigate without a page load. */
export function useLinkHandler(): (event: React.MouseEvent<HTMLAnchorElement>) => void {
  return useCallback((event: React.MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    const href = event.currentTarget.getAttribute("href");
    if (!href || !href.startsWith("/")) return;
    event.preventDefault();
    navigate(href);
  }, []);
}
