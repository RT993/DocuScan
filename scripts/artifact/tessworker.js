// Worker wrapper: serves the OCR language data from files published next to the
// page (base64 text), because the viewer sandbox blocks fetches to other hosts.
const origFetch = self.fetch.bind(self);
self.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input.url;
  const m = /\/([A-Za-z_]+)\.traineddata\.gz(\?.*)?$/.exec(url);
  if (m) {
    const res = await origFetch(new URL('tess/' + m[1] + '.b64.txt', self.location.href).href);
    if (!res.ok) return new Response(null, { status: res.status });
    const bin = atob(await res.text());
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Response(bytes, { status: 200, headers: { 'content-type': 'application/octet-stream' } });
  }
  return origFetch(input, init);
};
importScripts('https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js');
