// shareUrl is the link Copy link puts on the clipboard: the page as the
// browser has it (origin, basePath, path and search params, so a deep link
// such as ?run=, ?turn=, ?agent=, ?proj=, ?task= or ?project= opens the same
// view), without the hash or Next's internal _rsc param. The other params
// are kept as written, not re-encoded.
export function shareUrl(href: string): string {
  const url = new URL(href);
  url.hash = '';
  url.search = url.search
    .slice(1)
    .split('&')
    .filter((kv) => kv && kv.split('=')[0] !== '_rsc')
    .join('&');
  return url.toString();
}
