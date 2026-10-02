// node scripts/test_gemini_auto.js — воспроизводимые сценарии DNS/cron.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const code = fs.readFileSync(__dirname + '/gemini-auto.js', 'utf8');
const key = 'gemini-auto-v1';
const store = new Map();
let time = 1000000;
let failures = new Set();
let dnsFailures = new Set();
const timeouts = new Set();
const blockedPages = new Set();
const probes = { 'ai.google.dev': 'xbox', 'makersuite.google.com': 'geohide',
  'bard.google.com': 'bezmezhau', 'gemini.google': 'comss' };
const ips = { xbox: '188.68.214.130', geohide: '193.233.112.68',
  bezmezhau: '143.20.64.55', comss: '89.150.59.128' };
const origins = new Map();
const notes = [];
function packet(ip) {
  return Uint8Array.from([71,77,129,128,0,0,0,1,0,0,0,0,
    0,0,1,0,1,0,0,0,30,0,4,...ip.split('.').map(Number)]);
}
function run(domain) {
  return new Promise(resolve => {
    function http(options, callback) {
      const url = new URL(options.url);
      const provider = probes[url.hostname];
      if (provider) {
        const binding = JSON.parse(store.get(key)).bindings[provider];
        // Модель pool сохраняет IP живого origin: тест выявляет неверный rebind.
        const actual = origins.get(url.hostname) || binding.ip;
        origins.set(url.hostname, actual);
        if (timeouts.has(provider)) {
          callback('stream timeout', {status: 0}, null);
        } else if (failures.has(provider)) {
          origins.delete(url.hostname);
          callback('connection failed', {status: 0}, null);
        } else {
          assert.equal(binding.ip, actual);
          callback(null, {status: 200}, '<title>Google Gemini</title>' +
            (blockedPages.has(provider) ? "Gemini isn't currently supported in your country" : ''));
        }
      } else {
        const id = url.hostname === 'xbox-dns.ru' ? 'xbox' : url.hostname === 'geohide.ru'
          ? 'geohide' : url.hostname === 'dns.bezmezhau.com' ? 'bezmezhau' : 'comss';
        callback(dnsFailures.has(id) ? 'dns failed' : null, {status: 200}, packet(ips[id]));
      }
    }
    vm.runInNewContext(code, {Uint8Array, Date: {now: () => time},
      $domain: domain, console: {log() {}}, $httpClient: {get: http, head: http},
      $persistentStore: {read: k => store.get(k), write: (v,k) => store.set(k,v)},
      $notification: {post: (...args) => notes.push(args)}, $done: resolve});
  });
}
(async () => {
  assert.deepEqual(Array.from((await run('gemini.google.com')).addresses), []);
  await run();
  assert.equal(JSON.parse(store.get(key)).selected, 'xbox');
  assert.deepEqual(Array.from((await run('gemini.google.com')).addresses), [ips.xbox]);
  // Ответ DNS поменял порядок/IP, но живой pool всё ещё подключён к прежнему.
  ips.xbox = '188.68.214.143'; time += 60000;
  await run();
  assert.equal(JSON.parse(store.get(key)).bindings.xbox.ip, '188.68.214.130');
  dnsFailures.add('xbox'); time += 60000;
  await run();
  assert.equal(JSON.parse(store.get(key)).selected, 'geohide');
  assert.equal(JSON.parse(store.get(key)).bindings.xbox.ip, '188.68.214.130');
  dnsFailures.clear(); failures.add('geohide'); failures.add('xbox'); time += 60000;
  await run();
  assert.equal(JSON.parse(store.get(key)).selected, 'bezmezhau');
  assert.deepEqual(Array.from((await run('gemini.google.com')).addresses), [ips.bezmezhau]);
  failures.add('bezmezhau'); failures.add('comss'); time += 60000;
  await run();
  assert.equal(JSON.parse(store.get(key)).unavailable, true);
  assert.equal(JSON.parse(store.get(key)).selected, 'bezmezhau');
  const before = notes.length;
  await run(); assert.equal(notes.length, before);
  dnsFailures.add('bezmezhau');
  time += 180000;
  assert.deepEqual(Array.from((await run('gemini.google.com')).addresses), []);
  assert.deepEqual(Array.from((await run('fonts.gstatic.com')).addresses), [ips.xbox]);
  for (const id of Object.keys(ips)) dnsFailures.add(id);
  assert.deepEqual(Array.from((await run('fonts.gstatic.com')).addresses), []);
  assert.deepEqual(Array.from((await run('invalid!domain')).addresses), []);
  // HTTP/2 timeout может оставить pool живым. После него новый IP не выдаём.
  store.clear(); origins.clear(); failures.clear(); dnsFailures.clear();
  await run();
  const pinned = JSON.parse(store.get(key)).bindings.xbox.ip;
  ips.xbox = '188.68.214.130'; timeouts.add('xbox'); time += 60000;
  await run(); assert.equal(JSON.parse(store.get(key)).selected, 'geohide');
  assert.equal(JSON.parse(store.get(key)).bindings.xbox.ip, pinned);
  assert.equal(origins.get('ai.google.dev'), pinned);
  timeouts.clear(); failures.add('geohide'); time += 60000;
  await run(); assert.equal(JSON.parse(store.get(key)).selected, 'xbox');
  assert.equal(JSON.parse(store.get(key)).bindings.xbox.ip, pinned);
  // HTTP200 со страницей регионального отказа на полном GET — отказ маршрута.
  failures.clear(); blockedPages.add('xbox'); time += 660000;
  await run(); assert.equal(JSON.parse(store.get(key)).selected, 'geohide');
  console.log('PASS: selection, pinned IP, DNS fallback, gateway failure, all-down, expiration, pooled timeout, region page');
})().catch(e => {console.error(e); process.exitCode = 1;});
