// A module's own stylesheet, put on the page once. Resolves when it is in force, or when it could not be read.
export function attachStyle(document, url) {
  const href = String(url), head = document?.head, present = [...head?.querySelectorAll?.('link[rel="stylesheet"]') ?? []].find(link => link.href === href);
  if (!head || present) return present?.ready ?? Promise.resolve();
  const link = document.createElement('link');
  link.rel = 'stylesheet'; link.href = href;
  link.ready = new Promise(resolve => { link.onload = link.onerror = () => resolve(); });
  head.append(link);
  return link.ready;
}
