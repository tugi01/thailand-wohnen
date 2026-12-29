// Nur lokale Quellen und synthetische Daten. Kein Netzwerk im VM-Kontext.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const app = read('site/app.js');
const index = read('site/index.html');

test('Ortssuche bleibt lokal bis zur ausdrücklichen Websuche', async () => {
  const calls = [], hits = {};
  const source = app.match(/async function searchPlace\([\s\S]*?\n}/)[0];
  const search = runInNewContext(source + '\nsearchPlace', {
    $: () => hits, TOWNS: [['Testort', 1, 2]], esc: String, fetch: async (url, opts) => {
      calls.push(new Request(url, opts)); return Response.json([]);
    }, Request, Response
  });
  await search('Testort');
  assert.match(hits.innerHTML, /Testort/);
  assert.equal(calls.length, 0);
  await search('  ', true);
  await search('Test & Ort', true);
  assert.equal(calls.length, 1);
  const [req] = calls;
  assert.equal(new URL(req.url).searchParams.get('q'), 'Test & Ort');
  assert.equal(req.credentials, 'omit');
  assert.equal(req.cache, 'no-store');
  assert.equal(req.redirect, 'error');
  assert.equal(req.referrerPolicy, 'strict-origin');
  assert.match(index, /id="plWeb" type="button"[^>]*>[^<]*Nominatim/);
  assert.match(app, /#plForm'\).onsubmit.*searchPlace\(\$\('#plInput'\).value\);/);
  assert.match(app, /#plWeb'\).onclick.*searchPlace\(\$\('#plInput'\).value, true\)/);
});
const vietnam = index.includes('Vietnam Wohnen');
const prefix = vietnam ? 'vietnamwohnen-v' : 'thailandwohnen-v';
test('Service Worker löscht und liest nur eigene Caches im eigenen Bereich', async () => {
  const handlers = {}, removed = [], reads = [];
  const scope = 'https://test.invalid/app/';
  const code = read('site/sw.js');
  const current = runInNewContext(code + '\nCACHE', {
    self: {registration:{scope}, clients:{claim(){}}, addEventListener:(k, fn) => handlers[k] = fn},
    URL, location:new URL(scope), caches:{
      keys: async () => [prefix+'1', current, 'andere-v1', prefix+'1-notizen'],
      delete: k => removed.push(k),
      match: async (_, opts) => { reads.push(opts?.cacheName); return 'Treffer'; }
    }
  });
  let pending;
  handlers.activate({waitUntil:p => pending = p});
  await pending;
  assert.deepEqual(removed, [prefix+'1']);
  for(const path of ['../andere/app.js?v=3', 'app.js?v=3']) {
    handlers.fetch({request:new Request(new URL(path, scope)), respondWith:p => pending = p});
    await pending;
  }
  assert.deepEqual(reads, [current]);
});
test('Statische Seiten schützen Referrer, Skripte und Formulare', () => {
  for (const html of [index, read('site/datenschutz.html')]) {
    assert.ok(html.includes('<meta name="referrer" content="no-referrer">'));
    const policy = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1];
    for (const rule of ["default-src 'none'", "base-uri 'none'", "form-action 'none'", "object-src 'none'"])
      assert.ok(policy?.split('; ').includes(rule), rule);
    if (html === index) {
      assert.ok(policy.split('; ').includes("script-src 'self'"));
      const connect = policy.split('; ').find(x => x.startsWith('connect-src '));
      assert.equal(connect, `connect-src 'self' https://nominatim.openstreetmap.org https://${vietnam?'vietnam':'krabi'}-wohnen-img.tugrulc.workers.dev`);
    }
  }
});
const listing = `https://www.dotproperty.${vietnam?'com.vn':'co.th'}/en/ads/test`;
const workerSource = read((vietnam?'worker':'img-proxy')+'/worker.js');
function service(hit, calls) {
  return runInNewContext(workerSource.replace(/^export \{.*$/m, '').replace('export default {', 'const worker = {') + '\nworker', {
    URL, Request, Response, Headers, caches:{default:{match:async () => hit}},
    fetch: async (url, opts) => { calls.push(new Request(url,opts)); return new Response('', {status:503}); }
  });
}
const detail = new Request('https://worker.invalid/detail?u='+encodeURIComponent(listing));
test('Worker schützt auch Cachetreffer und Fehlermeldungen', async () => {
  const worker = service(Response.json({ok:true}), []);
  for(const req of [detail, new Request('https://worker.invalid/')]) {
    const res = await worker.fetch(req, {}, {waitUntil(){}});
    assert.equal(res.headers.get('Referrer-Policy'), 'no-referrer');
    assert.equal(res.headers.get('X-Frame-Options'), 'DENY');
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.match(res.headers.get('Content-Security-Policy'), /frame-ancestors 'none'/);
    assert.ok(res.headers.has('Permissions-Policy'));
    if (!res.ok) assert.equal(res.headers.get('Cache-Control'), 'no-store');
    else assert.equal((await res.json()).ok, true);
  }
});
test('Portalabruf ohne Weiterleitung und ohne Browserdaten', async () => {
  const calls = [];
  await service(null, calls).fetch(detail, {}, {waitUntil(){}});
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, listing);
  assert.equal(calls[0].redirect, 'error');
  assert.equal(calls[0].headers.has('cookie'), false);
});
test('Nur öffentliche Inseratpfade, keine eigenen Daten oder URL-Zusätze', async () => {
  const calls = [];
  const allow = app.match(/const DETAIL_URL = .+?;/)[0];
  const th = runInNewContext(allow+'\n'+read('site/th.js')+'\nTH', {
    fetch: async (url, opts) => { calls.push(new Request(url,opts)); return Response.json({gone:true}); }
  });
  await th.loadDetail({own:true, url:listing});
  await th.loadDetail({url:listing+'?notiz=test'});
  await th.loadDetail({url:listing+'#test'});
  assert.equal(calls.length, 0);
  await th.loadDetail({url:listing, note:'privat'});
  assert.equal(calls.length, 1);
  assert.deepEqual([...new URL(calls[0].url).searchParams], [['u', listing]]);
  assert.equal(calls[0].credentials, 'omit');
  assert.equal(calls[0].redirect, 'error');
});
