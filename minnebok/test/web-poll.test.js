// Den jevne hentingen som holder tidslinja og bokhylla ferske på en skjerm som står
// fremme (web/js/lib/poll.js). Her bare tidsplanen: en klokke og tidsur testen styrer
// selv, og en «henting» som teller hvor ofte den blir kalt.

import assert from 'node:assert/strict';
import test from 'node:test';
import { createPoller, POLL_MS } from '../web/js/lib/poll.js';

const flush = () => new Promise((resolve) => setImmediate(resolve));

/**
 * Klokke og tidsur i ett: advance(ms) kjører det som forfaller, i riktig rekkefølge.
 * Tidsurene går etter tiden som faktisk går, som ekte tidsur. Klokka (now) kan i tillegg
 * stilles med setClock, slik en PC gjør når nettet retter den.
 */
function fakeTime(start = 1_000_000) {
  let elapsed = start;
  let offset = 0;
  let nextId = 1;
  const pending = new Map();
  return {
    now: () => elapsed + offset,
    setClock(delta) {
      offset += delta;
    },
    pending,
    timers: {
      set(fn, ms) {
        const id = nextId++;
        pending.set(id, { fn, at: elapsed + ms });
        return id;
      },
      clear(id) {
        pending.delete(id);
      },
    },
    async advance(ms) {
      const target = elapsed + ms;
      for (;;) {
        const due = [...pending.entries()].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        const [id, timer] = due;
        pending.delete(id);
        elapsed = Math.max(elapsed, timer.at);
        timer.fn();
        await flush();
      }
      elapsed = target;
      await flush();
    },
  };
}

/** En poller med alt testen trenger for å styre den. */
function setup({ every = POLL_MS, run } = {}) {
  const time = fakeTime();
  const state = { active: true, freshAt: time.now(), runs: [] };
  const poller = createPoller({
    every,
    now: time.now,
    timers: time.timers,
    active: () => state.active,
    freshAt: () => state.freshAt,
    run: run
      ? () => run(state, time)
      : () => {
          state.runs.push(time.now());
          state.freshAt = time.now();
        },
  });
  return { time, state, poller };
}

test('henter hvert minutt mens siden står fremme – ikke med en gang', async () => {
  const { time, state, poller } = setup();
  const start = time.now();
  poller.wake();
  await time.advance(POLL_MS - 1);
  assert.equal(state.runs.length, 0, 'lista er nettopp hentet: ikke spør igjen med en gang');
  await time.advance(1);
  await time.advance(POLL_MS * 2);
  assert.deepEqual(state.runs, [start + POLL_MS, start + 2 * POLL_MS, start + 3 * POLL_MS]);
  assert.equal(time.pending.size, 1, 'alltid bare ett tidsur som venter');
});

test('står stille mens siden er skjult eller uten nett, og tar igjen med en gang den kommer fram', async () => {
  const { time, state, poller } = setup();
  poller.wake();
  state.active = false;
  poller.wake();
  assert.equal(time.pending.size, 0, 'på pause: ingen tidsur');
  await time.advance(POLL_MS * 10);
  assert.equal(state.runs.length, 0);

  state.active = true;
  poller.wake();
  await time.advance(0);
  assert.equal(state.runs.length, 1, 'lenge siden sist: henter med en gang siden synes igjen');

  // Kort tid borte: venter resten av minuttet, ikke et helt minutt på nytt.
  await time.advance(POLL_MS - 10_000);
  state.active = false;
  poller.wake();
  await time.advance(5_000);
  state.active = true;
  poller.wake();
  await time.advance(4_999);
  assert.equal(state.runs.length, 1);
  await time.advance(1);
  assert.equal(state.runs.length, 2);
});

test('et tidsur som forfaller mens siden er skjult, henter ingenting', async () => {
  const { time, state, poller } = setup();
  poller.wake();
  // Skjult uten at noen sa fra (wake ble ikke kalt): runden sjekker selv.
  state.active = false;
  await time.advance(POLL_MS * 3);
  assert.equal(state.runs.length, 0);
  assert.equal(time.pending.size, 0, 'venter på wake() i stedet for å telle videre');
});

test('lista ble hentet av en annen grunn: neste runde telles fra da', async () => {
  const { time, state, poller } = setup();
  poller.wake();
  await time.advance(40_000);
  // Fanen ble hentet fram, eller brukeren byttet skjerm, og tidslinja hentet seg selv.
  const other = time.now();
  state.freshAt = other;
  await time.advance(20_000);
  assert.equal(state.runs.length, 0, 'ikke en ny henting 20 sekunder etter den forrige');
  await time.advance(POLL_MS - 20_000);
  assert.deepEqual(state.runs, [other + POLL_MS]);
});

test('aldri to hentinger samtidig, og et tregt svar følges ikke av et nytt med en gang', async () => {
  let release;
  const calls = [];
  const { time, poller } = setup({
    run: (state, clock) => {
      calls.push(clock.now());
      return new Promise((resolve) => {
        release = () => {
          state.freshAt = clock.now();
          resolve();
        };
      });
    },
  });
  poller.wake();
  await time.advance(POLL_MS);
  assert.equal(calls.length, 1);
  // Svaret lar vente på seg. Ingen nye forsøk, uansett hvor mange som vekker oss.
  for (let i = 0; i < 5; i += 1) {
    poller.wake();
    await time.advance(POLL_MS);
  }
  assert.equal(calls.length, 1);
  assert.equal(time.pending.size, 0);
  const answered = time.now();
  release();
  await flush();
  await time.advance(POLL_MS - 1);
  assert.equal(calls.length, 1, 'neste runde telles fra svaret kom');
  await time.advance(1);
  assert.deepEqual(calls.slice(1), [answered + POLL_MS]);
});

test('en henting som feiler, prøves igjen neste runde – ikke i ett kjør', async () => {
  let attempts = 0;
  const { time, poller } = setup({
    run: async () => {
      attempts += 1;
      throw new Error('Ingen forbindelse');
    },
  });
  poller.wake();
  await time.advance(POLL_MS);
  assert.equal(attempts, 1);
  await time.advance(POLL_MS - 1);
  assert.equal(attempts, 1, 'lista er ikke hentet, men forsøket teller');
  await time.advance(1);
  assert.equal(attempts, 2);
});

test('stop() stanser alt, også en runde som er underveis', async () => {
  let release;
  let calls = 0;
  const { time, poller } = setup({
    run: () => {
      calls += 1;
      return new Promise((resolve) => {
        release = resolve;
      });
    },
  });
  poller.wake();
  await time.advance(POLL_MS);
  assert.equal(calls, 1);
  poller.stop();
  release();
  await flush();
  poller.wake();
  await time.advance(POLL_MS * 5);
  assert.equal(calls, 1);
  assert.equal(time.pending.size, 0);

  const idle = setup();
  idle.poller.wake();
  idle.poller.stop();
  assert.equal(idle.time.pending.size, 0, 'tidsuret som ventet, er fjernet');
  await idle.time.advance(POLL_MS * 2);
  assert.equal(idle.state.runs.length, 0);
});

test('klokka stilles tilbake: hentingen fortsetter, i stedet for å vente til klokka tar det igjen', async () => {
  const { time, state, poller } = setup();
  poller.wake();
  await time.advance(POLL_MS * 2);
  assert.equal(state.runs.length, 2);

  // Nettet retter klokka en time tilbake. Sist hentet ser nå ut til å være om en time.
  time.setClock(-60 * 60_000);
  poller.wake();
  await time.advance(0);
  assert.equal(state.runs.length, 3, 'det som var «i framtida», regnes som ukjent: hent nå');
  await time.advance(POLL_MS - 1);
  assert.equal(state.runs.length, 3);
  await time.advance(1);
  await time.advance(POLL_MS);
  assert.equal(state.runs.length, 5, 'og så hvert minutt som før');

  // Fram i tid er ufarlig: det er bare lenge siden sist.
  time.setClock(60 * 60_000);
  poller.wake();
  await time.advance(0);
  assert.equal(state.runs.length, 6);
});

test('klokka stilles tilbake mens nettet svikter: ett forsøk i minuttet, ikke i ett kjør', async () => {
  let attempts = 0;
  let failing = false;
  const { time, state, poller } = setup({
    run: async (current, clock) => {
      attempts += 1;
      if (failing) throw new Error('Ingen forbindelse');
      current.freshAt = clock.now();
    },
  });
  poller.wake();
  await time.advance(POLL_MS);
  assert.equal(attempts, 1);

  failing = true;
  time.setClock(-60 * 60_000);
  poller.wake();
  await time.advance(0);
  assert.equal(attempts, 2);
  // Lista er fortsatt merket som hentet «i framtida», men forsøket som feilet, teller.
  await time.advance(POLL_MS - 1);
  assert.equal(attempts, 2);
  await time.advance(1);
  assert.equal(attempts, 3);
  assert.ok(state.freshAt > time.now());
});
