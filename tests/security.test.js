// Регрессии по безопасности: закрываем то, что уже ломалось или могло сломаться.
// Запуск: npm test (отдельный процесс на файл — лимитеры не пересекаются).
'use strict';

process.env.MOCK_LLM = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');

const app = require('../server');
const { helpers } = require('../server');

let server;
let baseUrl;

test.before(async () => {
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => {
    server.close();
});

async function request(pathname, options = {}) {
    const response = await fetch(baseUrl + pathname, options);
    return response;
}

async function postJson(pathname, body) {
    const response = await fetch(baseUrl + pathname, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => null);
    return { response, data };
}

/* ---------- CORS: любой сайт больше не может звать API из браузера ---------- */

test('CORS не отражает произвольный Origin', async () => {
    const response = await request('/api/health', { headers: { Origin: 'https://evil.example' } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), null);
});

test('CORS разрешает origin фронтенда', async () => {
    const response = await request('/api/health', { headers: { Origin: 'https://leonid4d.github.io' } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), 'https://leonid4d.github.io');
});

test('запрос без Origin (curl, health-check) не ломается', async () => {
    const response = await request('/api/health');
    assert.equal(response.status, 200);
});

/* ---------- trust proxy: IP нельзя подделать заголовком ---------- */

test('TRUST_PROXY по умолчанию — один хоп, а не «доверять всему»', () => {
    assert.equal(helpers.parseTrustProxy(undefined), 1);
    assert.equal(helpers.parseTrustProxy(''), 1);
    assert.equal(helpers.parseTrustProxy('1'), 1);
    assert.equal(helpers.parseTrustProxy('2'), 2);
    assert.equal(helpers.parseTrustProxy('false'), false);
    assert.equal(helpers.parseTrustProxy('мусор'), 1);
    // true остаётся доступным только как явный небезопасный opt-in
    assert.equal(helpers.parseTrustProxy('true'), true);
    assert.equal(helpers.config.trustProxy, helpers.parseTrustProxy(process.env.TRUST_PROXY));
});

/* ---------- платежи: эндпоинт под лимитером ---------- */

test('create-payment ограничен по частоте', async () => {
    const statuses = [];
    for (let index = 0; index < 12; index += 1) {
        const response = await postJson('/api/create-payment', { plan: 'premium' });
        statuses.push(response.response.status);
    }
    assert.ok(statuses.filter((status) => status === 429).length >= 1, `ожидали 429, получили: ${statuses.join(',')}`);
});

/* ---------- proxy-translate: валидация входа ---------- */

test('proxy-translate отбрасывает CRLF в targetLang', async () => {
    const { response } = await postJson('/api/proxy-translate', {
        url: 'https://example.com/',
        targetLang: 'ru\r\nX-Injected: 1',
        userTier: 2,
    });
    assert.equal(response.status, 400);
});

test('proxy-translate отбрасывает не-строковый url', async () => {
    const { response } = await postJson('/api/proxy-translate', {
        url: { href: 'https://example.com/' },
        targetLang: 'ru',
        userTier: 2,
    });
    assert.equal(response.status, 400);
});

/* ---------- глоссарий: размеры полей ограничены ---------- */

test('normalizeGlossary режет объём и нестроковые значения', () => {
    const raw = {};
    for (let index = 0; index < 80; index += 1) raw['term' + index] = 'x'.repeat(1000);
    raw.broken = { not: 'a string' };
    // JSON.parse создаёт собственный ключ __proto__ (как приходит из тела запроса).
    const withProto = Object.assign(JSON.parse('{"__proto__": {"polluted": true}}'), raw);

    const normalized = helpers.normalizeGlossary(withProto);
    assert.ok(normalized);
    assert.equal(Object.keys(normalized).length, 50);
    for (const value of Object.values(normalized)) assert.equal(value.length, 300);
    assert.equal(normalized.broken, undefined);
    assert.equal({}.polluted, undefined);
});

/* ---------- статика: CSP на GitHub Pages и безопасный iframe ---------- */

const root = path.join(__dirname, '..');
const readFile = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

test('в HTML есть meta-CSP со строгим script-src', () => {
    for (const file of ['index.html', 'about.html']) {
        const html = readFile(file);
        const match = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/i);
        assert.ok(match, `${file}: нет meta Content-Security-Policy`);
        assert.match(match[1], /script-src 'self'/);
        assert.doesNotMatch(match[1], /script-src[^;]*unsafe-(inline|eval)/);
        assert.match(match[1], /object-src 'none'/);
    }
});

test('iframe перевода не получает allow-same-origin', () => {
    const html = readFile('index.html');
    const frame = html.match(/<iframe[^>]*id="translatedFrame"[^>]*>/i);
    assert.ok(frame, 'нет iframe перевода');
    assert.match(frame[0], /sandbox="/);
    assert.doesNotMatch(frame[0], /allow-same-origin/);
    assert.doesNotMatch(frame[0], /allow-scripts/);
});

test('вендорный DOMPurify не старее 3.5 (закрытые XSS-байпасы)', () => {
    const source = readFile('assets/vendor/purify.min.js');
    const version = source.match(/DOMPurify\s+(\d+)\.(\d+)\.(\d+)/);
    assert.ok(version, 'не нашли версию DOMPurify в баннере');
    const [major, minor, patch] = version.slice(1).map(Number);
    const atLeast = (a, b, c) => major > a || (major === a && (minor > b || (minor === b && patch >= c)));
    assert.ok(atLeast(3, 5, 0), `DOMPurify ${major}.${minor}.${patch} устарел (нужно ≥ 3.5.0)`);
});

test('netlify-build не публикует бэкапы и карты', () => {
    const build = readFile('netlify/build.js');
    assert.match(build, /\.bak/);
    assert.match(build, /\.map/);
});
