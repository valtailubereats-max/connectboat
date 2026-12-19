import { createElement, type ReactElement, type ReactNode } from 'react';
import { Helmet } from 'react-helmet-async';
import { useLocation } from 'react-router-dom';

const listingSeoSelector = [
  'title',
  'link[rel="canonical" i]',
  'meta[name="description" i]',
  'meta[name="robots" i]',
  'meta[property^="og:" i]',
  'meta[name^="twitter:" i]',
  'meta[property^="product:" i]',
].join(', ');

export const isListingSeoPath = (pathname: string) =>
  /^\/(?:anuncio|listing)\/[^/]+\/?$/i.test(pathname);

let initialListingSeo: { pathname: string; tags: ReactElement[] } | undefined;

// Called once, before createRoot. React 19 hoists its own metadata; it
// does not reliably replace the static HTML or server-generated SEO tags.
// Never remove these nodes after React has begun managing the document.
export function prepareClientSeo(head: HTMLHeadElement, pathname: string) {
  const nodes = Array.from(head.querySelectorAll(listingSeoSelector));
  const serverNodes = nodes.filter((node) => node.getAttribute('data-rh') === 'true');
  const canonical = serverNodes.find((node) => node.matches('link[rel="canonical" i]'));
  initialListingSeo = undefined;

  if (isListingSeoPath(pathname) && canonical) {
    // Retain the server's listing SEO in React during the Firestore loading
    // state. Do not use the homepage template as fallback for a listing.
    let canonicalPath = '';
    try {
      canonicalPath = new URL(canonical.getAttribute('href') || '').pathname;
    } catch {
      // An invalid canonical is not a listing fallback.
    }
    const requestedId = pathname.replace(/\/$/, '').split('-').pop()?.split('/').pop();
    const canonicalId = canonicalPath.replace(/\/$/, '').split('-').pop()?.split('/').pop();
    if (isListingSeoPath(canonicalPath) && requestedId === canonicalId) {
      const seen = new Set<string>();
      const tags: ReactElement[] = [];
      for (const node of serverNodes) {
        const type = node.tagName.toLowerCase();
        const name = node.getAttribute('name');
        const property = node.getAttribute('property');
        const key = type === 'meta' ? `meta:${name || property}` : type;
        if (seen.has(key)) continue;
        seen.add(key);
        if (type === 'title') {
          tags.push(createElement('title', { key }, node.textContent || ''));
        } else if (type === 'link') {
          tags.push(createElement('link', { key, rel: 'canonical', href: canonical.getAttribute('href') }));
        } else if (type === 'meta') {
          tags.push(createElement('meta', { key, ...(name ? { name } : { property }), content: node.getAttribute('content') || '' }));
        }
      }
      initialListingSeo = { pathname, tags };
    }
  }

  nodes.forEach((node) => node.remove());
}

// The homepage defaults must not coexist with a listing Helmet.
export function RouteDefaultSeo({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return isListingSeoPath(pathname) ? null : <Helmet>{children}</Helmet>;
}

// Only the initial, successfully served listing gets this temporary fallback.
// React removes it normally as soon as the listing content loads.
export function InitialListingSeo() {
  const { pathname } = useLocation();
  if (initialListingSeo?.pathname !== pathname) return null;
  return <Helmet>{initialListingSeo.tags}</Helmet>;
}
