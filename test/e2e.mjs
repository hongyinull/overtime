// End-to-end check with no internet: a static server (under a sub-path, like GitHub Pages),
// two local MQTT relays standing in for the public ones, a big screen and a phone remote.
import { chromium } from 'playwright-core';
import { Aedes } from 'aedes';
import { WebSocketServer, createWebSocketStream } from 'ws';
import mqtt from 'mqtt';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..'), OUT = process.env.SHOTS || '/tmp/shots2';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : '')); };

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.woff2': 'font/woff2' };
const web = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (!url.pathname.startsWith('/overtime/')) { res.writeHead(404).end(); return; }
  const file = path.join(ROOT, url.pathname.slice(10) || 'index.html');
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' }).end(fs.readFileSync(file));
}).listen(8790);

async function relay(port) {
  const broker = await Aedes.createBroker();
  const wss = new WebSocketServer({ port });
  wss.on('connection', (ws, req) => broker.handle(createWebSocketStream(ws), req));
  return { stop: () => new Promise(r => { for (const c of wss.clients) c.terminate(); wss.close(() => broker.close(r)); }) };
}
const relayA = await relay(9001), relayB = await relay(9002);
const RELAYS = ['ws://127.0.0.1:9001/mqtt', 'ws://127.0.0.1:9002/mqtt'];
const BASE = 'http://127.0.0.1:8790/overtime/';

const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox', '--no-proxy-server'] });
const errors = [];
const watch = (page, name) => {
  page.on('pageerror', e => errors.push(name + ': ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/WebSocket connection|ERR_CONNECTION_REFUSED/.test(m.text())) errors.push(name + ' console: ' + m.text()); });
};
const setup = (relays, skewMs = 0) => `
  window.__OT_RELAYS = ${JSON.stringify(relays)};
  window.__rings = 0;
  { const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...a) { window.__rings++; return start.apply(this, a); }; }
  if (${skewMs}) { const real = Date.now.bind(Date); Date.now = () => real() + ${skewMs}; }
`;
const digits = (page, sel) => page.evaluate((s) => document.querySelector(s + ' .digits').textContent, sel);

const big = await browser.newContext({ viewport: { width: 1280, height: 720 } });
await big.addInitScript(setup(RELAYS));
const display = await big.newPage(); watch(display, 'display');
await display.goto(BASE);
await display.waitForSelector('#pair:not([hidden]) #qr svg');
const code = (await display.textContent('#code')).replace(/\s/g, '');
check('big screen makes a 6-digit room', /^\d{6}$/.test(code), code);
await display.waitForSelector('#lost', { state: 'hidden' });
await display.screenshot({ path: OUT + '/01-pair.png' });

// The phone's clock runs 7 seconds fast: with no server clock, the remote has to work that out itself.
const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
await phone.addInitScript(setup(RELAYS, 7000));
const remote = await phone.newPage(); watch(remote, 'remote');
await remote.goto(BASE + '#' + code);
await remote.waitForSelector('#remote:not(.down)');
await sleep(900);
check('pairing screen goes away once a remote joins', await display.isHidden('#pair'));
check('remote sees the big screen', await remote.isHidden('#noScreen'));
const off = await remote.evaluate(() => offset);
check('remote measured its 7 s clock error', Math.abs(off + 7000) < 150, Math.round(off) + ' ms');

await display.mouse.click(640, 360);
await sleep(700);
check('click arms sound and rings once', await display.evaluate(() => window.__rings) === 1 && await display.isHidden('#sound'));

await remote.tap('#go');
await sleep(2350);
const t1 = await digits(display, '#face'), t1r = await digits(remote, '#mini');
check('big screen counts up after start', t1 === '0:02', t1);
check('remote mirror matches despite the clock error', t1r === t1, t1r);
await display.screenshot({ path: OUT + '/02-running.png' });
await remote.screenshot({ path: OUT + '/03-remote.png' });

const before = await display.evaluate(() => window.__rings);
await remote.tap('#ring');
await sleep(400);
check('bell rings once even though it travels over two relays', await display.evaluate(() => window.__rings) === before + 1);

// scripted remote on one relay only: short limit so we can watch overtime
const bot = mqtt.connect(RELAYS[1]);
await new Promise(r => bot.on('connect', r));
let n = 0;
const send = (op, extra) => bot.publish(`overtime-k3x9/v1/${code}/c`, JSON.stringify({ id: 'bot' + n++, op, ...extra }), { qos: 1 });
send('set', { n: 3 }); send('start');
await sleep(2600);
check('bar turns to warning colour near the limit', await display.evaluate(() => document.querySelector('#face').classList.contains('near')));
const r0 = await display.evaluate(() => window.__rings);
await sleep(3100);
const over = await display.evaluate(() => ({ cls: document.querySelector('#face').className, txt: document.querySelector('#face .digits').textContent, rings: window.__rings }));
check('overtime: red state + hundredths', /over/.test(over.cls) && /^0:0\d:\d\d$/.test(over.txt), over.txt);
check('auto bell rang exactly once at the limit', over.rings === r0 + 1, `${r0} -> ${over.rings}`);
await display.screenshot({ path: OUT + '/04-over.png' });

send('set', { auto: false }); send('start');
await sleep(3600);
check('auto bell off: silent at the limit', await display.evaluate(() => window.__rings) === over.rings);
send('set', { n: 60, auto: true });

await remote.tap('#swatches button[data-c="#1d4ed8"]');
await sleep(500);
const bg = await display.evaluate(() => getComputedStyle(document.querySelector('#face')).backgroundColor);
check('colour change reaches the big screen', bg === 'rgb(29, 78, 216)', bg);

await remote.tap('#more'); await remote.tap('#more');
await sleep(700);
check('stepper sets the limit in minutes', await display.evaluate(() => S.n) === 180);

await remote.tap('#halt');
await sleep(400);
check('stop returns to idle 0:00', await digits(display, '#face') === '0:00');

// the meeting total starts with the first start and survives restarts and stops
const meet = (page, sel) => page.evaluate((s) => document.querySelector(s + ' .meet').textContent, sel);
const m1 = await meet(display, '#face'), m1r = await meet(remote, '#mini');
check('meeting total keeps running after stop', /^會議 0:[12]\d$/.test(m1), m1);
check('remote shows the same meeting total', m1r === m1, m1r);

// a second big screen in the same room, clock 5 s slow, whose animation frames never fire (covered by slides)
const hall = await browser.newContext({ viewport: { width: 1280, height: 720 } });
await hall.addInitScript(setup(RELAYS, -5000) + ';window.requestAnimationFrame = () => 0;');
const second = await hall.newPage(); watch(second, 'second');
await second.goto(BASE + '#' + code + '/screen');
await second.waitForSelector('#lost', { state: 'hidden' });
await second.mouse.click(640, 360);
await sleep(900);
check('second screen joins without a pairing screen', await second.isHidden('#pair'));
check('second screen shows the same meeting total', await meet(second, '#face') === await meet(display, '#face'), await meet(second, '#face'));
send('set', { n: 3 });
await remote.tap('#go');
await sleep(1500);
const [d1, d2] = await Promise.all([digits(display, '#face'), digits(second, '#face')]);
check('both screens show the same time', d1 === d2 && d1 === '0:01', d1 + ' vs ' + d2);
const rings = () => Promise.all([display, second].map(p => p.evaluate(() => window.__rings)));
const q0 = await rings();
await remote.tap('#ring');
await sleep(400);
const q1 = await rings();
check('bell rings once on every screen', q1.every((v, i) => v === q0[i] + 1), q0 + ' -> ' + q1);
await sleep(1900);
const q2 = await rings();
check('time-up rings once on every screen, covered or not', q2.every((v, i) => v === q1[i] + 1), q1 + ' -> ' + q2);
await second.screenshot({ path: OUT + '/09-second-screen.png' });
send('set', { n: 180 });

// picture-in-picture, both kinds
if (await display.evaluate(() => 'documentPictureInPicture' in window)) {
  const [win] = await Promise.all([big.waitForEvent('page'), display.click('#pip', { force: true })]);
  await sleep(600);
  const t = await win.evaluate(() => [document.querySelector('.digits').textContent, document.querySelector('.meet').textContent]);
  check('floating page shows the timer and the meeting total', /^\d:\d\d/.test(t[0]) && /^會議/.test(t[1]), t.join(' | '));
  await win.screenshot({ path: OUT + '/10-pip.png' }).catch(() => {});
  await display.evaluate(() => documentPictureInPicture.window.close());
}
const old = await browser.newContext({ viewport: { width: 1280, height: 720 } });
await old.addInitScript(setup(RELAYS) + ';delete window.documentPictureInPicture;');
const vid = await old.newPage(); watch(vid, 'video-pip');
await vid.goto(BASE + '#' + code + '/screen');
await vid.waitForSelector('#lost', { state: 'hidden' });
await vid.waitForFunction(() => document.querySelector('.pipsrc')?.readyState >= 2);
await vid.mouse.move(600, 300);
await vid.click('#pip');
await sleep(800);
check('video picture-in-picture opens where a page cannot float', await vid.evaluate(() => document.pictureInPictureElement?.className) === 'pipsrc');
const frame = await vid.evaluate(() => { const v = document.querySelector('.pipsrc'), c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight; c.getContext('2d').drawImage(v, 0, 0); return c.toDataURL('image/png'); });
fs.writeFileSync(OUT + '/11-video-pip.png', Buffer.from(frame.split(',')[1], 'base64'));
await old.close(); await hall.close();

// ending the meeting takes two taps
await remote.tap('#end');
await sleep(300);
check('one tap does not end the meeting', await meet(display, '#face') !== '');
await remote.tap('#end');
await sleep(400);
check('second tap ends the meeting', await meet(display, '#face') === '' && await digits(display, '#face') === '0:00');

// coming back to the page while relays are still connecting must not break the links
const waker = await phone.newPage(); watch(waker, 'waker');
await waker.goto(BASE + '#' + code);
await waker.evaluate(() => { for (let i = 0; i < 5; i++) document.dispatchEvent(new Event('visibilitychange')); });
await waker.waitForSelector('#remote:not(.down)');
await sleep(500);
await waker.tap('#go'); await sleep(400);
check('commands arrive after waking mid-connection', await display.evaluate(() => S.startAt != null));
await waker.close();

// one relay dies: everything keeps working through the other
await relayA.stop();
await sleep(600);
await remote.tap('#go');
await sleep(1300);
check('still works with one relay down', /^0:0[01]$/.test(await digits(display, '#face')), await digits(display, '#face'));
check('no "offline" sign while one relay is left', await display.isHidden('#lost') && await remote.isHidden('#noNet'));

// reload the big screen: same room, timer still running, nothing lost
await display.reload();
await display.waitForSelector('#face .digits span');
await sleep(900);
const after = await display.evaluate(() => ({ code: document.querySelector('#code').textContent.replace(/\s/g, ''), t: document.querySelector('#face .digits').textContent, pair: document.querySelector('#pair').hidden }));
check('reload keeps the room and the running timer', after.code === code && after.pair && /^0:0[2-4]$/.test(after.t), JSON.stringify(after));

// a remote that joins late gets the current state from the relay
const late = await phone.newPage(); watch(late, 'late');
await late.goto(BASE + '#' + code);
await late.waitForSelector('#remote:not(.down)');
await sleep(900);
const tl = await digits(late, '#mini'), td = await digits(display, '#face');
check('late joiner shows the running time', tl === td, tl + ' vs ' + td);
await late.screenshot({ path: OUT + '/05-late-remote.png' });
await late.close();

// big screen goes away: the remote says so
await display.close();
await sleep(100);
const lonely = await phone.newPage(); watch(lonely, 'lonely');
await lonely.goto(BASE + '#' + code);
await lonely.waitForSelector('#remote:not(.down)');
await sleep(4800);
check('remote flags a missing big screen', await lonely.isVisible('#noScreen'));
await lonely.close();

// both relays gone: offline sign
await relayB.stop();
await sleep(1200);
check('remote shows offline when every relay is gone', await remote.isVisible('#noNet'));

// layouts
const land = await browser.newContext({ viewport: { width: 844, height: 390 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
await land.addInitScript(setup(RELAYS));
const lp = await land.newPage();
await lp.goto(BASE);
await lp.waitForSelector('#pair:not([hidden]) #qr svg');
await lp.screenshot({ path: OUT + '/06-phone-landscape-pair.png' });
const port = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
await port.addInitScript(setup(RELAYS));
const pp = await port.newPage();
await pp.goto(BASE);
await pp.waitForSelector('#pair:not([hidden]) #qr svg');
await pp.screenshot({ path: OUT + '/07-phone-portrait-pair.png' });
await pp.tap('#toJoin');
await pp.waitForSelector('#join:not([hidden])');
await pp.tap('#pad button[data-k="1"]'); await pp.tap('#pad button[data-k="2"]');
await pp.tap('#as button[data-as="/screen"]');
await pp.screenshot({ path: OUT + '/08-join.png' });

for (const k of '3456') await pp.tap(`#pad button[data-k="${k}"]`);
await pp.waitForFunction(() => location.hash === '#123456/screen');
check('typing a code can join as a big screen', await pp.isVisible('#display'));

bot.end(true);
console.log(errors.length ? 'ERRORS\n' + errors.join('\n') : 'no page errors');
console.log(results.filter(Boolean).length + '/' + results.length + ' passed');
await browser.close(); web.close();
process.exit(results.every(Boolean) && !errors.length ? 0 : 1);
