// Innloggingen i nettleseren (web/js/store.js): hva et 401 fra tjeneren gjør med fanen.
// Et 401 kan være gammelt – forespørselen gikk med en innlogging som er avsluttet, mens
// brukeren har logget inn på nytt i en annen fane – og da skal ingenting logges ut.
// Her med en liksom-tjener som svarer slik api.js gjør: onUnauthorized først, så feilen.

import assert from 'node:assert/strict';
import test from 'node:test';
import { createSession, createStore, INITIAL_STATE } from '../web/js/store.js';

const KARI = { id: 'u1', email: 'kari@example.no', name: 'Kari' };
const FAMILY = { id: 'f1', name: 'Familien Berg', role: 'owner' };

/**
 * En tjener der `answers.me` og `answers.family` er lister med svar i tur og orden:
 * 401 (gammel eller utløpt innlogging) eller 'ok'. Tom liste: 'ok'.
 */
function fakeApi(answers) {
  const calls = [];
  let hooks = {};
  const reply = async (name, ok) => {
    calls.push(name);
    await new Promise((resolve) => setImmediate(resolve));
    if ((answers[name]?.shift() ?? 'ok') === 401) {
      hooks.onUnauthorized?.();
      throw Object.assign(new Error('Du må logge inn.'), { status: 401, code: 'unauthorized' });
    }
    return ok;
  };
  return {
    calls,
    configure: (next) => (hooks = { ...hooks, ...next }),
    me: () => reply('me', { user: KARI, families: [FAMILY], invites: [], canCreateFamily: true, dev: false }),
    family: () => reply('family', { family: FAMILY, role: 'owner', members: [], invites: [], children: [] }),
    clearCache: async () => calls.push('clear-cache'),
    /** Et hvilket som helst annet kall, f.eks. fra utboksen. */
    other: () => reply('other', {}),
  };
}

/** Fanen åpnes med det som ble lagret sist (Kari var innlogget). */
function openTab(api) {
  const saved = new Map([['session', { v: 1, user: KARI, families: [FAMILY], familyId: FAMILY.id, family: null, role: 'owner', children: [], canCreateFamily: true, dev: false }]]);
  const prefs = { get: (key, fallback = null) => (saved.has(key) ? saved.get(key) : fallback), set: (key, value) => saved.set(key, value) };
  const store = createStore(INITIAL_STATE);
  const session = createSession({ store, api, prefs });
  session.restoreSnapshot();
  return { store, session };
}

const settle = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

test('et gammelt 401 på oppstartens eget /api/me logger ikke ut – det bekreftes, og fanen fortsetter', async () => {
  const api = fakeApi({ me: [401] });
  const { store, session } = openTab(api);
  await session.loadSession();
  await settle();
  const state = store.get();
  assert.equal(state.status, 'ready');
  assert.equal(state.user?.id, KARI.id);
  assert.ok(!api.calls.includes('clear-cache'), 'mellomlageret tømmes ikke');
  assert.equal(state.sessionConfirmed, 1, 'det som stoppet opp ved 401-et, får beskjed');
  assert.equal(state.family?.id, FAMILY.id, 'og familien er hentet');
});

test('et gammelt 401 på henting av familien logger heller ikke ut', async () => {
  const api = fakeApi({ family: [401] });
  const { store, session } = openTab(api);
  await session.loadSession();
  await settle();
  assert.equal(store.get().user?.id, KARI.id);
  assert.equal(store.get().sessionConfirmed, 1);
  assert.ok(!api.calls.includes('clear-cache'));
});

test('et gammelt 401 på et annet kall: fanen fortsetter, og bekreftelsen telles opp', async () => {
  const api = fakeApi({ other: [401] });
  const { store, session } = openTab(api);
  await session.loadSession();
  const before = store.get().sessionConfirmed;
  await api.other().catch(() => {});
  await settle();
  assert.equal(store.get().user?.id, KARI.id);
  assert.equal(store.get().sessionConfirmed, before + 1);
});

test('en innlogging som virkelig er avsluttet, logger ut – uansett hvilket kall som fikk 401', async () => {
  for (const [label, answers, first] of [
    ['oppstartens /api/me', { me: [401, 401] }, null],
    ['familien', { family: [401], me: ['ok', 401] }, null],
    ['et annet kall', { other: [401], me: ['ok', 401] }, 'other'],
  ]) {
    const api = fakeApi(answers);
    const { store, session } = openTab(api);
    await session.loadSession();
    if (first) await api[first]().catch(() => {});
    await settle();
    assert.equal(store.get().status, 'anon', label);
    assert.equal(store.get().user, null, label);
    assert.equal(store.get().sessionConfirmed, 0, label);
    assert.ok(api.calls.includes('clear-cache'), `mellomlageret tømmes (${label})`);
  }
});

test('blir innloggingen avsluttet mellom sjekken og hentingen etterpå, logges fanen ut likevel', async () => {
  // Sjekken får ja, men hentingen rett etter får 401: det svaret er ferskt, og gjelder.
  const api = fakeApi({ other: [401], me: ['ok', 'ok', 401] });
  const { store, session } = openTab(api);
  await session.loadSession();
  await api.other().catch(() => {});
  await settle();
  assert.equal(store.get().status, 'anon');
  assert.ok(api.calls.includes('clear-cache'));
});
