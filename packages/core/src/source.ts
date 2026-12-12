import fs from 'node:fs';

/** Reads a config from a file, or from an https address. */
export async function loadConfigSource(source: string): Promise<unknown> {
  let text: string;
  if (/^https?:\/\//i.test(source)) {
    const url = new URL(source);
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
    if (url.protocol !== 'https:' && !local)
      throw new Error('Use an https:// address, so nobody can change the standard on the way.');
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000), redirect: 'follow' });
    if (!response.ok)
      throw new Error(`${url.href} answered ${response.status}.`);
    text = await response.text();
  } else {
    text = fs.readFileSync(source, 'utf8');
  }
  if (text.length > 1_000_000)
    throw new Error('The config is larger than 1 MB.');
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('The config is not valid JSON.');
  }
}
