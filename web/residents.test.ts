import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cutCard, fetchCard, renderResident, type ResidentRow } from './residents.js';

const ROW: ResidentRow = {
  web: 'https://abc.sslip.io',
  card: 'https://abc.sslip.io/.well-known/charter-card.json',
  category: 'inference',
  wallet: '0x1111111111111111111111111111111111111111',
  residentSince: Date.UTC(2026, 10, 3),
  paidHours: 40,
  selfPaidHours: 12,
  host: 'hel1',
  firstParty: false,
};

test('card text is escaped', () => {
  const html = renderResident(ROW, { name: '<script>x</script>', about: '<img src=x onerror=1>', services: [{ name: '<b>s</b>', priceMicro: 5 }] });
  assert.equal(html.includes('<script>'), false);
  assert.equal(html.includes('<img'), false);
  assert.equal(html.includes('<b>'), false);
});

test('cutCard cuts an about of 5,000 characters to 280 and a name of 41 to 40', () => {
  const c = cutCard({ name: 'n'.repeat(41), about: 'a'.repeat(5000), services: [] });
  assert.ok(c);
  assert.equal(c.name.length, 40);
  assert.equal(c.about.length, 280);
});

test('cutCard keeps 8 services, valid ones only, with names cut to 60', () => {
  const services = [
    ...Array.from({ length: 10 }, (_, i) => ({ name: 's'.repeat(70), priceMicro: i, method: 'GET', path: '/x' })),
  ];
  const c = cutCard({ name: 'n', services });
  assert.ok(c);
  assert.equal(c.services.length, 8);
  assert.equal(c.services[0].name.length, 60);
  assert.deepEqual(Object.keys(c.services[0]).sort(), ['name', 'priceMicro']);
  const d = cutCard({ name: 'n', services: [{ name: 'a', priceMicro: -1 }, { name: 'b', priceMicro: 1.5 }, { name: 3, priceMicro: 1 }, { name: 'ok', priceMicro: 0 }] });
  assert.deepEqual(d?.services, [{ name: 'ok', priceMicro: 0 }]);
  assert.equal(d?.about, '');
});

test('cutCard gives nothing for a non-object, a missing name or services that is not an array', () => {
  for (const bad of [undefined, null, 'x', 3, [], { services: [] }, { name: '', services: [] }, { name: 5, services: [] }, { name: 'n' }, { name: 'n', services: {} }]) {
    assert.equal(cutCard(bad), undefined);
  }
});

test("a row with no card shows the door's facts and the web address", () => {
  const html = renderResident(ROW, undefined);
  assert.ok(html.includes('What the door observed'));
  assert.ok(html.includes('https://abc.sslip.io'));
  assert.ok(html.includes('href="https://abc.sslip.io"'));
  assert.ok(html.includes('rel="nofollow noopener noreferrer"'));
  assert.ok(html.includes('inference'));
  assert.ok(html.includes(ROW.wallet));
  assert.ok(html.includes('resident since 2026-11-03'));
  assert.ok(html.includes('40 hours of rent paid'));
  assert.ok(html.includes('12 paid from its own wallet since listing'));
  assert.ok(html.includes('hel1'));
});

test('a non-https web address is not linked', () => {
  assert.equal(renderResident({ ...ROW, web: 'http://x.example' }, undefined).includes('<a '), false);
});

test('services show the price in USDC as a plain decimal', () => {
  const html = renderResident(ROW, { name: 'N', about: 'A', services: [{ name: 'chat', priceMicro: 2500 }, { name: 'free', priceMicro: 0 }, { name: 'big', priceMicro: 3_000_000 }] });
  assert.ok(html.includes('chat: 0.0025'));
  assert.ok(html.includes('free: 0'));
  assert.ok(html.includes('big: 3'));
  assert.equal(/e-\d/.test(html), false);
});

test('a first-party row says so, and a plain row does not', () => {
  assert.ok(renderResident({ ...ROW, firstParty: true }, undefined).includes("Run by Charter's operator"));
  assert.equal(renderResident(ROW, undefined).includes("Run by Charter's operator"), false);
});

test('a row with cardSeenAt says when the card last answered, and a row without it does not', () => {
  const html = renderResident({ ...ROW, cardSeenAt: Date.UTC(2026, 11, 10, 7, 5, 59) }, undefined);
  assert.ok(html.includes('<li>card last answered 2026-12-10 07:05 UTC</li>'));
  assert.equal(renderResident(ROW, undefined).includes('card last answered'), false);
});

test('a row with paidThrough says when the rent is paid through; one without says nothing of it', () => {
  const html = renderResident({ ...ROW, paidThrough: Date.UTC(2026, 11, 14, 9, 55) }, undefined);
  assert.ok(html.includes('rent paid through 2026-12-14 09:55 UTC'));
  assert.equal(renderResident(ROW, undefined).includes('rent paid through'), false);
});

function stubCardFetch(chunks: Uint8Array[]): { reads: () => number; cancelled: () => boolean; restore: () => void } {
  let reads = 0;
  let cancelled = false;
  const reader = {
    read: async (): Promise<{ done: boolean; value: Uint8Array | undefined }> =>
      reads < chunks.length ? { done: false, value: chunks[reads++] } : { done: true, value: undefined },
    cancel: async (): Promise<void> => { cancelled = true; },
  };
  const response = {
    ok: true,
    body: { getReader: () => reader },
    text: async (): Promise<string> => {
      const decoder = new TextDecoder();
      let text = '';
      while (reads < chunks.length) text += decoder.decode(chunks[reads++], { stream: true });
      return text + decoder.decode();
    },
  };
  const original = globalThis.fetch;
  globalThis.fetch = (async () => response) as unknown as typeof fetch;
  return { reads: () => reads, cancelled: () => cancelled, restore: () => { globalThis.fetch = original; } };
}

test('fetchCard stops at the card cap while streaming instead of buffering the whole body', async () => {
  const enc = new TextEncoder();
  const stub = stubCardFetch([enc.encode('x'.repeat(20_000)), enc.encode('y'.repeat(20_000))]);
  try {
    assert.equal(await fetchCard('https://card.example/card.json'), undefined);
    assert.equal(stub.reads(), 1);
    assert.equal(stub.cancelled(), true);
  } finally {
    stub.restore();
  }
});

test('fetchCard never decodes more than a cap-sized slice of one oversized chunk', async () => {
  const enc = new TextEncoder();
  let maxSlice = 0;
  class TrackedChunk extends Uint8Array {
    subarray(begin?: number, end?: number): Uint8Array {
      maxSlice = Math.max(maxSlice, (end ?? this.length) - (begin ?? 0));
      return super.subarray(begin, end);
    }
  }
  const stub = stubCardFetch([new TrackedChunk(enc.encode('x'.repeat(1_000_000)))]);
  try {
    assert.equal(await fetchCard('https://card.example/card.json'), undefined);
    assert.equal(stub.reads(), 1);
    assert.equal(stub.cancelled(), true);
    assert.ok(maxSlice > 0 && maxSlice <= 16_385, `largest decoded slice was ${maxSlice} bytes`);
  } finally {
    stub.restore();
  }
});

test('fetchCard parses a card whose multibyte characters are split across chunks', async () => {
  const bytes = new TextEncoder().encode(JSON.stringify({ name: 'caf\u00e9', services: [] }));
  const split = bytes.indexOf(0xc3) + 1;
  assert.ok(split > 1 && split < bytes.length);
  const stub = stubCardFetch([bytes.slice(0, split), bytes.slice(split)]);
  try {
    assert.deepEqual(await fetchCard('https://card.example/card.json'), { name: 'caf\u00e9', about: '', services: [] });
  } finally {
    stub.restore();
  }
});
