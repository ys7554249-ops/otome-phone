const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
function section(start, end) {
  const from = html.indexOf(start), to = html.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, start);
  return html.slice(from, to);
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function environment(overrides = {}) {
  const data = new Map(), elements = new Map(), timers = new Map(), renders = [];
  let cleanup, id = 0;
  const node = () => ({
    style: {}, children: [], isConnected: true, value: '', textContent: '',
    appendChild(child) { this.children.push(child); if (child.id) elements.set('#' + child.id, child); },
    querySelector(selector) { return this.controls.get(selector) || this.controls.set(selector, node()).get(selector); },
    controls: new Map(), querySelectorAll: () => [], addEventListener() {}
  });
  const persona = { name: 'Player' }, character = { id: 'c', name: 'Role' };
  const context = vm.createContext({
    store: { _realKey: key => 'default::' + key,
      get: (key, fallback) => data.has(key) ? data.get(key) : fallback,
      set: (key, value) => data.set(key, structuredClone(value)) },
    $: key => elements.get(key) || elements.set(key, node()).get(key), ce: node,
    app: node(), pages: {}, P: () => persona, activePersonaId: 'p', personaList: [persona],
    charList: [character], getMyChars: () => [character], uid: () => String(++id),
    Math: Object.assign(Object.create(Math), { random: () => 0 }),
    isN: () => false, escHtml: String, confirm: () => true,
    getApi: () => ({ key: 'test' }), _curPage: '',
    _setPageTeardown(fn) { const previous = cleanup; cleanup = () => { previous?.(); fn(); }; },
    render(page) { cleanup?.(); cleanup = null; elements.clear(); renders.push(page); context._curPage = page; },
    setTimeout(fn, ms) { const timer = ++id; timers.set(timer, { fn: () => { timers.delete(timer); return fn(); }, ms }); return timer; },
    clearTimeout: timer => timers.delete(timer), setInterval: () => ++id, clearInterval() {},
    ...overrides
  });
  context.window = context;
  return { context, data, renders, timers, character, node, run: source => vm.runInContext(source, context) };
}

test('live back preserves the room; ending hides only that room and drops pending goods', async () => {
  const goods = deferred(), pool = ['a', 'b'].map(id => ({ id, type: 'npc', name: id, viewers: 80 }));
  const env = environment({
    genStreamerPool: () => pool, getUserLiveLevel: () => ({ level: 1 }), getLiveFanData: () => ({}),
    saveLiveFanData() {}, getLiveMemory: () => ({}), saveLiveMemory() {}, getLiveCoins: () => 0,
    getLvPriv: () => ({}), userLvTitles: [], avatarEl: () => '', isFollowed: () => false,
    I: { back: () => '' }, lI: new Proxy({}, { get: () => () => '' }),
    ttsApi: null, genNpcViewerNames: async () => [], askAIJson: () => goods.promise,
    stopOwnedTts() {}, eraHint: ''
  });
  const { context, data, renders, timers } = env;
  const css = { disabled: true };
  context.document = { getElementById: id => id === '_customCSS' ? css : context.$('#' + id) };
  env.run(section('function isLiveRoomEnded(', '\nfunction checkCharAutoLive('));
  env.run(section('const liveGuardDays=', 'const badgeColors='));
  env.run(section('function appendLivePM(', 'window.openLiveInbox ='));
  env.run(section('pages.liveroom=()=>{', '\n// ── 下单购买带货商品'));
  data.set('charLiveNow', { charId: 'b' });
  context.pages.liveroom();
  const headerStack = context.$('#_lrheaderstack');
  assert.match(headerStack.children[0].innerHTML, /id="_lrend"/);
  assert.equal(headerStack.children[1].id, '_lrlevelbar');
  assert.doesNotMatch(headerStack.children[1].style.cssText, /position:absolute|top:/);
  const delayed = [...timers.values()].find(timer => timer.ms === 20000);
  assert.ok(delayed);
  delayed.fn();
  context.$('#_lrback').onclick();
  assert.equal(renders.at(-1), 'live');
  assert.equal(context.isLiveRoomEnded('a'), false);
  assert.equal(css.disabled, true);
  assert.equal(timers.size, 0);
  context.pages.liveroom();
  goods.resolve({ items: [{ name: 'late goods' }] });
  await goods.promise;
  assert.deepEqual(data.get('liveRoomCache_a').goodsList, []);
  context.confirm = () => false;
  context.$('#_lrend').onclick();
  assert.equal(context.isLiveRoomEnded('a'), false);
  context.confirm = () => true;
  context.$('#_lrend').onclick();
  assert.equal(context.isLiveRoomEnded('a'), true);
  assert.equal(context.isLiveRoomEnded('b'), false);
  assert.equal(data.get('charLiveNow').charId, 'b');
  context.pages.liveroom();
  assert.equal(renders.at(-1), 'live');
});

test('support milestones send care and rival messages with separate cooldowns', () => {
  const { context, data, run } = environment({ now: () => new Date(), ftime: () => '12:00' });
  run(section('function isLiveRoomEnded(', '\nfunction checkCharAutoLive('));
  run(section('const liveGuardDays=', 'const badgeColors='));
  run(section('function appendLivePM(', 'window.openLiveInbox ='));
  const host = { id: 'host', name: 'Host', type: 'npc' };
  const rival = { id: 'rival', name: 'Rival' };
  const pool = [host, rival];
  const day = 86400000, start = Date.now();
  const trigger = (fan, elapsed = 0) => context.triggerLiveSupport(host, fan, pool, start + elapsed);
  trigger({ totalGift: 519, level: 2 });
  assert.equal(data.has('live_pms'), false);
  assert.equal(trigger({ level: 3 }), true);
  assert.equal(trigger({ level: 3 }, 1), false);
  assert.equal(data.get('live_pms').host.length, 1);
  assert.equal(trigger({ level: 5, anonymous: true }, 2), true);
  assert.equal(data.get('live_pms').rival, undefined);
  assert.equal(trigger({ level: 5 }, 3), true);
  assert.equal(data.get('live_pms').rival[0].kind, 'poach');
  assert.equal(trigger({ level: 5 }, day + 4), true);
  assert.equal(data.get('live_pms').rival.length, 1);
  trigger({ totalGift: 5200 }, day + 5);
  assert.match(data.get('live_pms').host.at(-1).text, /微聊/);
  trigger({ level: 5 }, 7 * day + 4);
  assert.equal(data.get('live_pms').rival.length, 2);
  assert.equal(context.liveSupportTier({ guardType: 3, guardExpire: start + 1 }, start), 2);
  assert.equal(context.liveSupportTier({ guardType: 3, guardExpire: start }, start), 0);
});

test('live fan group private replies open from the notice and remain in the inbox outside the streamer pool', () => {
  const badge = { hidden: true };
  const modals = [];
  const friend = { id: 'fan', name: '马星星', isHidden: true };
  const { context, data, node, run } = environment({
    _curPage: 'groupchat', now: () => new Date(), ftime: () => '12:00',
    isLLMError: text => text === '[API error]', avatarEl: () => '', _chatPreview: String,
    getMsgs() { return []; }, saveMsgs(id, messages) { data.set('chat_' + id, messages); },
    showModal(title, build) {
      const body = node();
      modals.push({ title, body });
      build(body, () => { body.isConnected = false; });
    }
  });
  context.app.querySelectorAll = () => [badge];
  run(section('function isLiveRoomEnded(', '\nfunction checkCharAutoLive('));
  run(section('function appendLivePM(', 'window.openLiveGroupList ='));
  const group = { id: 'club', isLiveGroup: true };
  data.set('activeGroupId', 'club');
  context.deliverGroupPrivateReaction(group, friend, '[API error]');
  assert.equal(modals.length, 0);
  context.deliverGroupPrivateReaction(group, friend, 'Can we talk?');
  assert.equal(data.get('live_pms').fan[0].kind, 'fan-group');
  assert.equal(data.has('chat_fan'), false);
  assert.equal(badge.hidden, false);
  modals.at(-1).body.querySelector('#_viewFanPM').onclick();
  assert.equal(modals.at(-1).title, '与 马星星 的私信');
  assert.match(modals.at(-1).body.innerHTML, /Can we talk\?/);
  assert.doesNotMatch(modals.at(-1).body.innerHTML, /_lpm_visit/);
  assert.equal(badge.hidden, true);

  context._curPage = 'live';
  context.deliverGroupPrivateReaction(group, friend, 'Still there?');
  assert.equal(modals.length, 2);
  data.get('live_pms').legacy = [{ from: 'anchor', text: 'Previously hidden' }];
  context.openLiveInbox();
  assert.match(modals.at(-1).body.innerHTML, /马星星/);
  assert.match(modals.at(-1).body.innerHTML, /Previously hidden/);
  context.openLivePM('legacy');
  assert.match(modals.at(-1).body.innerHTML, /Previously hidden/);
  assert.doesNotMatch(modals.at(-1).body.innerHTML, /_lpm_send/);
  context.deliverGroupPrivateReaction({ id: 'ordinary' }, friend, 'Ordinary chat');
  assert.equal(data.get('chat_fan')[0].text, 'Ordinary chat');
  assert.equal(data.get('live_pms').fan.length, 2);
});

test('user admin can invite new fans; leaving preserves history and discards pending invites', async () => {
  const pending = deferred(), requests = [], controls = new Map();
  const group = { id: 'fan', name: 'Fan club', isLiveGroup: true, charIds: [], adminIds: [] };
  let messages = [], modal;
  const env = environment({
    groups: [group], charList: [], worldBooks: [], styleBooks: [], alert: assert.fail,
    I: { mirror: () => '' }, avatarEl: () => '', genWcId: () => '', saveCharList() {},
    saveGroups() {}, getGroupMsgs: () => messages, saveGroupMsgs: (_, value) => { messages = value; },
    updateCharRel() {}, now: () => new Date(), ftime: () => '12:00',
    askAIJson: async (_, prompt) => {
      requests.push(prompt);
      return requests.length === 1 ? { name: 'New fan', firstMsg: 'Hello' } : pending.promise;
    },
    showModal(_, build) {
      controls.clear();
      const body = modal = { isConnected: true, innerHTML: '', querySelectorAll: () => [],
        querySelector(key) { return controls.get(key) || controls.set(key, { style: {} }).get(key); } };
      build(body, () => { body.isConnected = false; });
    }
  });
  env.run(section('// ── 群主判定 ──', '// ===== 角色游戏房间 ====='));
  env.run(section('function openGroupMenu(g)', '// ===== 群聊小游戏'));
  env.run(section('window.openLiveGroupList =', 'pages.live=()=>'));
  env.context.openGroupMenu(group);
  await controls.get('#_gcpullnpc').onclick();
  assert.match(requests[0], /邀请一位新粉丝/);
  assert.equal(group.charIds.length, 1);
  assert.deepEqual(group.adminIds, ['u']);
  assert.equal(messages.at(-1).text, 'Hello');

  env.context.openGroupMenu(group);
  const invite = controls.get('#_gcpullnpc').onclick();
  assert.match(requests[1], /邀请一位新粉丝/);
  controls.get('#_gmleave').onclick();
  assert.equal(group.liveGroupLeft, true);
  assert.equal(env.renders.at(-1), 'live');
  assert.equal(env.data.get('activeGroupId'), '');
  pending.resolve({ name: 'Late guest' });
  await invite;
  assert.equal(group.charIds.length, 1);
  assert.equal(messages.length, 2);
  env.context.openLiveGroupList();
  assert.doesNotMatch(modal.innerHTML, /Fan club/);
});

test('leaving a live session stops its voice and preserves unrelated queued audio', () => {
  const played = [], paused = [], revoked = [];
  const env = environment({
    Audio: class { constructor(url) { this.url = url; } play() { played.push(this.url); return Promise.resolve(); } pause() { paused.push(this.url); } },
    URL: { revokeObjectURL: url => revoked.push(url) }
  });
  env.run(section('window.audioQueue = [];', '\n// ===== 主题 ====='));
  const owner = {};
  env.context.playTtsUrl('live-1', owner);
  env.context.playTtsUrl('live-2', owner);
  env.context.playTtsUrl('chat');
  env.context.stopOwnedTts(owner);
  assert.deepEqual(paused, ['live-1']);
  assert.deepEqual(revoked, ['live-2', 'live-1']);
  assert.deepEqual(played, ['live-1', 'chat']);
});

for (const type of ['gomoku', 'flight-chess', 'monopoly']) {
  test(`ending ${type} discards pending moves and failed chat replies`, async () => {
    const move = deferred(), chat = deferred();
    let calls = 0;
    const env = environment({ callLLM: () => (++calls === 1 ? move.promise : chat.promise) });
    const { context, character } = env;
    env.run(section('const GAME_ROOM_KEY=', '\npages.games=()=>{'));
    const room = context.createCharacterGameRoom(type, [character]).room;
    room.currentTurn = 1;
    // Make the first die roll offer a legal move or purchase.
    if (type === 'flight-chess') room.state.tokens[1][0] = 0;
    context.persistCharacterGameRoom(room);
    const turn = context.runCharacterGameTurns(structuredClone(room));
    const reply = context.appendCharacterGameChatReply(structuredClone(room), 'hello');
    assert.equal(calls, 2);
    assert.equal(context.endCharacterGameRoom(room), true);
    assert.equal(context.endCharacterGameRoom(room), false);
    const ended = context.loadCharacterGameRooms()[0];
    assert.equal(ended.endReason, 'manual');
    assert.equal(ended.status, 'completed');
    assert.equal(ended.winner, null);
    assert.deepEqual(ended.state, structuredClone(room.state));
    move.resolve({ ok: true, text: '{"action":{"row":0,"col":0,"tokenIndex":0,"buy":true},"dialogue":"late"}' });
    chat.reject(new Error('late failure'));
    await Promise.all([turn, reply]);
    assert.deepEqual(context.loadCharacterGameRooms()[0], ended);
  });
}

test('ending after a Flight Chess roll freezes the board with no legal moves', () => {
  const { context, character, run } = environment();
  run(section('const GAME_ROOM_KEY=', '\npages.games=()=>{'));
  const room = context.createCharacterGameRoom('flight-chess', [character]).room;
  room.state.die = 6;
  assert.equal(context.validFlightMoves(room, 0).length, 2);
  context.persistCharacterGameRoom(room);
  assert.equal(context.endCharacterGameRoom(room), true);
  const ended = context.loadCharacterGameRooms()[0];
  assert.equal(context.validFlightMoves(ended, 0).length, 0);
  assert.equal(context.resolveFlightMove(ended, 0, 0).ok, false);
});

test('dungeon back goes to the list then home without reopening saved play', () => {
  const { context, run } = environment();
  let popstate;
  const shown = [];
  const entries = [];
  context.__modalLayers = [];
  Object.assign(context, {
    activeCharId:'c', _memKey:id=>id, _memoryViewScope:'', _memoryScopeEpoch:0, _chatRequestOwners:new Map(),
    addEventListener(type, callback) { if (type === 'popstate') popstate = callback; },
    history: {
      get state() { return entries.at(-1); },
      pushState(state) { entries.push(state); },
      replaceState(state) { entries[entries.length - 1] = state; },
    },
    document: {
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll(selector) { return selector === '.modal-mask' ? context.__modalLayers : []; },
    },
    requestAnimationFrame() {}, _pgCleanup() {},
  });
  context.app.classList = { add() {}, remove() {} };
  for (const page of ['home', 'dungeons', 'dungeonplay']) context.pages[page] = () => shown.push(page);
  run(section('let _isPopState = false;', '// ===== 左滑返回上一级手势'));
  run(section('function render(page){', '// ===== 首页 ====='));
  context.render('home');
  context.render('dungeons');
  context.render('dungeonplay');
  context.goBack();
  context.goBack();
  assert.deepEqual(shown, ['home', 'dungeons', 'dungeonplay', 'dungeons', 'home']);
  assert.deepEqual(entries.map(state => state.page), ['home', 'dungeons', 'home']);

  context.render('dungeons');
  popstate({ state: { page: 'dungeonplay' } });
  assert.equal(shown.at(-1), 'home');
  assert.equal(context.history.state.page, 'home');

  context.render('dungeonplay');
  popstate({ state: { page: 'dungeonplay' } });
  assert.equal(shown.at(-1), 'dungeons', 'old duplicate history must leave the play page');
  popstate({ state: { page: 'dungeons' } });
  assert.equal(shown.at(-1), 'home', 'old duplicate list history must leave the dungeon app');
  context.render('dungeonplay');
  popstate({ state: null });
  assert.equal(shown.at(-1), 'dungeons', 'a missing browser state still returns to the list');

  context.render('home');
  assert.equal(context.otomeNativeBack(), false, 'home without overlays lets Android exit');
  const modal = { remove() { context.__modalLayers = context.__modalLayers.filter(layer => layer !== modal); } };
  context.__modalLayers = [modal];
  assert.equal(context.otomeNativeBack(), true, 'back closes the top modal');
  assert.equal(context.__modalLayers.length, 0);
});

function dungeonEnv() {
  const requests = [], prompts = [], modals = [], stats = ['strength', 'intelligence', 'charm', 'luck'];
  const env = environment({
    askAIJson(...args) { const result = deferred(); prompts.push(args); requests.push(result); return result.promise; },
    buildDungeonTeam: () => [{ id: '__NONE__', name: 'Role', stats: {}, bonus: {} }],
    teamAssistBonus: () => 0, STATS4: stats, SN4: {}, imgApi: null,
    mkStoryCard: () => ({}), _aiShowErr: () => {}, addDungeonFatigue() {},
    itemIcons: new Proxy({}, { get: () => () => '' }), rarityColors: { common: {}, uncommon: {} },
    inventory: [], saveInventory() {}, showToast() {}
  });
  const { context, node, run } = env;
  context.showModal = (title, build) => {
    const modal = node(); modals.push(modal); build(modal, () => { modal.isConnected = false; });
  };
  run(section("let activeDungeon = store.get(", '\nfunction saveDungeonTemplates'));
  run(section('function saveActiveDungeon()', '\nfunction saveInventory()'));
  run(section('async function doDungeonAdvance(', '\n// 副本队伍属性面板'));
  const template = { id: 't', name: 'Dungeon', targetRole: 'Role', difficulty: 'easy' };
  const start = (id, status = 'ongoing') => {
    context.dungeon = { id, status, currentRound: status === 'ongoing' ? 0 : 1, maxRounds: 5, story: [], oocCount: 0, npcAffection: {} };
    context.render('dungeonplay');
    run('activeDungeon=dungeon;saveActiveDungeon()');
    return context.dungeon;
  };
  return { ...env, requests, prompts, modals, template, start };
}

test('returning cancels an uncommitted round and a retry owns its own result', async () => {
  const { context, data, requests, template, character, start } = dungeonEnv();
  const dungeon = start('first');
  const old = context.doDungeonAdvance(template, character, null, 'old narration');
  assert.equal(dungeon.currentRound, 0);
  assert.deepEqual(dungeon.story, []);
  await context.doDungeonAdvance(template, character, null, 'double click');
  assert.equal(requests.length, 1);
  context.render('dungeons');
  context.render('dungeonplay');
  const retry = context.doDungeonAdvance(template, character, null, 'new narration');
  requests[0].resolve({ story: 'late' });
  await old;
  assert.equal(dungeon.currentRound, 0);
  requests[1].resolve({ story: 'accepted' });
  await retry;
  assert.equal(data.get('activeDungeon').currentRound, 1);
  assert.deepEqual(data.get('activeDungeon').story.map(event => event.text), ['new narration', 'accepted']);
});

test('late final-round response cannot reopen a dungeon after returning home', async () => {
  const { context, data, requests, renders, template, character, start } = dungeonEnv();
  const dungeon = start('last-round');
  dungeon.currentRound = 4;
  dungeon.story.push({ type: 'narration', text: 'saved progress', round: 4 });
  context.saveActiveDungeon();
  const pending = context.doDungeonAdvance(template, character, null, 'finish');
  context.render('dungeons');
  context.render('home');
  requests[0].resolve({ story: 'late ending' });
  await pending;
  assert.equal(renders.at(-1), 'home');
  assert.equal(data.get('activeDungeon').currentRound, 4);
  assert.equal(data.get('activeDungeon').story.length, 1);
  assert.equal(data.get('activeDungeon').status, 'ongoing');
});

test('discarding a settling dungeon cannot reward or modify its replacement', async () => {
  const { context, data, requests, modals, template, character, start } = dungeonEnv();
  let rewards = 0;
  context.walletReceive = () => rewards++;
  const old = start('old', 'finished');
  const settlement = context.doDungeonComplete(template, character);
  assert.equal(requests.length, 1);
  assert.equal(context.leaveDungeon(old), true);
  assert.equal(data.get('activeDungeon'), null);
  start('replacement');
  requests[0].resolve({ name: 'late reward' });
  await settlement;
  assert.equal(rewards, 0);
  assert.equal(context.inventory.length, 0);
  assert.equal(modals.length, 0);
  assert.equal(data.get('activeDungeon').id, 'replacement');
});

test('closed settlement reopens without duplicate rewards and finish exits before memory work', async () => {
  const { context, data, requests, prompts, modals, template, character, start } = dungeonEnv();
  const memory = deferred();
  let rewards = 0;
  context.Math.random = () => 0.99;
  context.walletReceive = () => rewards++;
  context.saveCharList = context.addMemoryEvent = () => {};
  context.autoSummarizeMemory = () => memory.promise;
  context.autoUpdateMemoryTable = async () => {};
  const dungeon = start('first', 'finished');
  dungeon.npcProfiles = { '楚瑶': { role: '师妹', relation: '因共同经历而互相信任' } };
  dungeon.npcAffection = { '楚瑶': 83 };
  const pending = context.doDungeonComplete(template, character);
  await context.doDungeonComplete(template, character);
  assert.equal(requests.length, 1);
  assert.match(prompts[0][1], /楚瑶：师妹：因共同经历而互相信任/);
  context.render('dungeons');
  requests[0].resolve({ memoir: 'memoir', legacies: [] });
  await pending;
  assert.equal(rewards, 1);
  assert.equal(modals.length, 0);
  context.render('dungeonplay');
  await context.doDungeonComplete(template, character);
  modals[0].children.at(-1).onclick();
  assert.ok(data.get('activeDungeon')._settleData);
  await context.doDungeonComplete(template, character);
  assert.match(modals[1].innerHTML, /因共同经历而互相信任/);
  modals[1].querySelector('#_dgfin').onclick();
  assert.equal(context._curPage, 'dungeons');
  assert.equal(data.get('activeDungeon'), null);
  assert.equal(rewards, 1);
  assert.equal(character.dungeonHistory[0].npcProfiles['楚瑶'].relation, '因共同经历而互相信任');
  assert.equal(character.dungeonHistory[0].npcAffection['楚瑶'], 83);
  start('replacement');
  memory.resolve();
  await memory.promise;
  assert.equal(data.get('activeDungeon').id, 'replacement');
});

test('dungeon progression preserves local scores and narrative profiles', async () => {
  const { context, data, requests, prompts, run, template, character, start } = dungeonEnv();
  const dungeon = start('legacy');
  dungeon.npcAffection = { '楚瑶': 73 };
  dungeon.npcProfiles = { '楚瑶': { role: '师妹', personality: '敏锐', firstMet: 1 } };
  dungeon.story.push({ type: 'npc_change', text: '楚瑶 好感↑5（同心解谜）→ 73', round: 1 });
  dungeon.currentRound = 1;
  const pending = context.doDungeonAdvance(template, character, null, '');
  assert.match(prompts[0][0], /楚瑶：师妹：敏锐/);
  assert.match(prompts[0][0], /73/);
  assert.match(prompts[0][0], /严格遵循剧本规则的分值、增减和阈值/);
  requests[0].resolve({
    story: '楚瑶决定留下。',
    npcChanges: [{ name: '师妹·楚瑶', delta: 10, reason: '留下' }, { name: '旧字段', delta: 5 }],
    npcProfiles: [{ name: '师妹·楚瑶', relation: '愿意一起找出真相', delta: 10 }, { name: '老苏', relation: 80 }]
  });
  await pending;
  const saved = data.get('activeDungeon');
  assert.deepEqual(saved.npcAffection, { '楚瑶': 83 });
  assert.deepEqual(saved.npcProfiles, {
    '楚瑶': { role: '师妹', personality: '敏锐', firstMet: 1, relation: '愿意一起找出真相' },
    '老苏': { firstMet: 2 }
  });
  assert.deepEqual(saved.story.map(entry => entry.type), ['npc_change', 'npc_change', 'narration']);
  run(section('function mkStoryCard(', '\n// 推进剧情核心'));
  const oldCard = context.mkStoryCard(saved.story[0], false);
  assert.match(oldCard.innerHTML, /同心解谜/);
  assert.match(oldCard.innerHTML, /73/);
});

test('dungeon template upgrade changes only original NPC relationship sections', () => {
  const { context, run, data } = environment({ dungeonTemplates: [], saveDungeonTemplates() {} });
  run(section('function updateBuiltinDungeonRelations(', '\n// 副本列表页'));
  assert.equal(context.dungeonTemplates.length, 5);
  for (const template of context.dungeonTemplates) {
    assert.match(template.scenario, /NPC·初始好感/);
  }
  const custom = { id: 'builtin_escape', scenario: '【关键NPC·初始好感】\n自定义关系与剧情' };
  data.set('builtinDungeonsV3', true);
  context.dungeonTemplates = [custom];
  assert.equal(context.updateBuiltinDungeonRelations(custom), false);
  assert.deepEqual(custom, { id: 'builtin_escape', scenario: '【关键NPC·初始好感】\n自定义关系与剧情' });
  const saved = context.dungeonTemplates[0] || run('structuredClone(builtinDungeons[0])');
  saved.scenario = saved.scenario.replace(/【关键NPC·初始好感】[\s\S]+?(?=\n\n|$)/, '【关键NPC·叙事关系】\n自定义');
  saved.scenario += '\n\n用户追加的剧情';
  assert.equal(context.updateBuiltinDungeonRelations(saved), false);
  assert.match(saved.scenario, /NPC·叙事关系/);
  assert.match(saved.scenario, /用户追加的剧情$/);
  assert.equal(context.updateBuiltinDungeonRelations(saved), false);
});

test('NPC scan saves text profiles and drops results after leaving the dungeon', async () => {
  const { context, data, requests, prompts, modals, run, template, start } = dungeonEnv();
  context.dungeonTemplates = [template];
  context.I = { back: () => '' };
  context.updateBuiltinDungeonRelations = () => false;
  template.scenario = '药师老苏记得主角救人的恩情，初始好感为45。';
  run(section('pages.dungeonplay=()=>{', '\nfunction mkStoryCard('));
  const openNpcPanel = () => {
    context.pages.dungeonplay();
    context.$('#_dgnpc').onclick();
    return modals.at(-1);
  };

  const old = start('old');
  old.templateId = template.id;
  old.charId = 'c';
  const scan = openNpcPanel().querySelector('#_scanNpc').onclick();
  assert.match(prompts[0][1], /"relation"/);
  assert.equal(context.leaveDungeon(old), true);
  const next = start('next');
  next.templateId = template.id;
  next.charId = 'c';
  requests[0].resolve({ npcs: [{ name: '上个副本的NPC' }] });
  await scan;
  assert.equal(data.get('activeDungeon').npcProfiles, undefined);

  const modal = openNpcPanel();
  const currentScan = modal.querySelector('#_scanNpc').onclick();
  requests[1].resolve({ npcs: [{ name: '老苏', role: '药师', personality: '温厚', relation: '记得主角的帮助', initialAffection: 45 }] });
  await currentScan;
  assert.deepEqual(data.get('activeDungeon').npcProfiles['老苏'], { role: '药师', personality: '温厚', relation: '记得主角的帮助' });
  assert.match(modal.innerHTML, /身份：药师[\s\S]*性格：温厚[\s\S]*关系：记得主角的帮助/);
  assert.deepEqual(data.get('activeDungeon').npcAffection, { '老苏': 45 });
  assert.match(prompts[1][1], /初始好感为45/);
  assert.match(prompts[1][1], /initialAffection.*有限数字/);
  assert.match(prompts[1][1], /未知或未明确给出时省略该字段，禁止猜测/);
  assert.match(modal.innerHTML, /副本攻略值：45/);
  const page = context.app.children.at(-1);
  assert.equal(page.children[1].textContent, '剧本设定与规则');
  assert.equal(page.children[0].children.includes(page.children[1]), false);
});

test('scan initial scores accept zero, reject invalid values and preserve existing aliases', () => {
  const { context, data, start } = dungeonEnv();
  const dungeon = start('scan-initial');
  dungeon.npcProfiles = { '师妹·楚瑶': { relation: '相识' } };
  dungeon.npcAffection = { '老苏': 78, '零': 0 };
  context.mergeDungeonNpcProfiles(dungeon, [
    { name: '楚瑶', initialAffection: 0 },
    { name: '师妹·楚瑶', initialAffection: 60 },
    { name: '药师·老苏', initialAffection: 45 },
    { name: '零·AI残魂', initialAffection: 55 },
    ...[NaN, Infinity, -Infinity, '45', null, false, {}, undefined].map((value, i) => ({ name: 'invalid' + i, initialAffection: value }))
  ], undefined, true);
  context.saveActiveDungeon();
  assert.deepEqual(data.get('activeDungeon').npcAffection, { '老苏': 78, '零': 0, '师妹·楚瑶': 0 });
  assert.equal(dungeon.npcProfiles['师妹·楚瑶'].relation, '相识');
  context.mergeDungeonNpcProfiles(dungeon, [{ name: '推进注入', initialAffection: 20 }], 1);
  assert.equal(Object.hasOwn(dungeon.npcAffection, '推进注入'), false);
});

test('ongoing scans never initialize lost scores or reset known progress', async () => {
  const { context, data, requests, prompts, modals, run, template, start } = dungeonEnv();
  context.dungeonTemplates = [template];
  context.I = { back: () => '' };
  context.updateBuiltinDungeonRelations = () => false;
  run(section('pages.dungeonplay=()=>{', '\nfunction mkStoryCard('));
  const dungeon = start('ongoing-scan');
  Object.assign(dungeon, { currentRound: 3, templateId: template.id, charId: 'c', npcAffection: { '老苏': 78 } });
  context.pages.dungeonplay();
  context.$('#_dgnpc').onclick();
  const scan = modals.at(-1).querySelector('#_scanNpc').onclick();
  assert.match(prompts[0][1], /省略 initialAffection，禁止以初始值重置或填补丢失进度/);
  requests[0].resolve({ npcs: [{ name: '楚瑶', initialAffection: 60 }, { name: '药师·老苏', initialAffection: 45 }] });
  await scan;
  assert.deepEqual(data.get('activeDungeon').npcAffection, { '老苏': 78 });
  assert.match(modals.at(-1).innerHTML, /副本攻略值：未知/);
  const legacy = { currentRound: 2 };
  context.mergeDungeonNpcProfiles(legacy, [{ name: '楚瑶', initialAffection: 60 }], undefined, true);
  assert.equal(legacy.npcAffection, undefined);
});

test('local score initialization, finite validation and ambiguous aliases preserve unknowns', () => {
  const { context, data, start } = dungeonEnv();
  const dungeon = start('scores');
  context.initDungeonAffection(dungeon, { scenario: '1.师妹·楚瑶(好感60)：说明\n2.零·AI残魂(好感-20)：说明\n3.影子(好感?)：未知' });
  context.mergeDungeonNpcProfiles(dungeon, [{ name: '楚瑶', relation: '信任' }, { name: '零', role: 'AI' }]);
  context.applyDungeonAffection(dungeon, [
    { name: '楚瑶', delta: 100 }, { name: '师妹·楚瑶', delta: 1 },
    { name: '零', delta: -5 }, { name: '影子', delta: 10 },
    { name: '楚瑶', delta: Infinity }, { name: '零', delta: '5' }, null
  ]);
  dungeon.npcAffection.bad = NaN;
  context.saveActiveDungeon();
  assert.deepEqual(data.get('activeDungeon').npcAffection, { '师妹·楚瑶': 160, '零·AI残魂': -25 });
  assert.equal(dungeon.npcProfiles['师妹·楚瑶'].relation, '信任');
  dungeon.npcAffection['姐姐·同名'] = 2;
  dungeon.npcAffection['妹妹·同名'] = 3;
  assert.equal(context.dungeonNpcKey(dungeon, '同名'), '同名');
  assert.deepEqual(Array.from(context.applyDungeonAffection(dungeon, {})), []);
  const lost = { npcProfiles: { '楚瑶': { relation: '熟识' } } };
  context.applyDungeonAffection(lost, [{ name: '楚瑶', delta: 8, initialAffection: 60 }]);
  assert.equal(lost.npcAffection, undefined);
});

test('exact migrated builtins restore original values once and protect custom text', () => {
  const { context, run } = environment({ dungeonTemplates: [], saveDungeonTemplates() {} });
  run(section('function updateBuiltinDungeonRelations(', '\n// 副本列表页'));
  const migrated = [...html.matchAll(/builtin_\w+:\[-?\d+,`([\s\S]*?)`\]/g)].map(match => match[1]);
  assert.equal(migrated.length, 5);
  context.dungeonTemplates.forEach((template, i) => {
    const original = template.scenario;
    template.scenario = original.replace(/【(?:关键|团队)NPC·初始好感】[\s\S]+?(?=\n\n|$)/, migrated[i]) + '\n\n自定义尾注';
    assert.equal(context.updateBuiltinDungeonRelations(template), true);
    assert.equal(template.scenario, original + '\n\n自定义尾注');
    assert.equal(context.updateBuiltinDungeonRelations(template), false);
    template.scenario = migrated[i] + '\n自定义NPC';
    assert.equal(context.updateBuiltinDungeonRelations(template), false);
  });
});

test('rules viewer escapes full script and opens independently of AI', () => {
  const { context, modals, requests } = dungeonEnv();
  context.escHtml = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
  const scenario = '<script>\n' + '完整剧本'.repeat(1000) + '\n末尾规则';
  const template = { name: '<title>', scenario, rules: '好感>150\n下一行', targetRole: '"角色"' };
  context.openDungeonRules(template);
  const body = modals.at(-1).innerHTML;
  assert.match(body, /&lt;script&gt;\n/);
  assert.match(body, /末尾规则/);
  assert.match(body, /好感&gt;150\n下一行/);
  assert.match(body, /white-space:pre-wrap/);
  assert.doesNotMatch(body, /<script>|<textarea|<input/);
  assert.equal(requests.length, 0);
  assert.equal(template.scenario, scenario);
});

test('active dungeon stays alongside library and protects its template while allowing new games', () => {
  const alerts = [];
  const { context, run, start, node, template } = dungeonEnv();
  context.alert = message => alerts.push(message);
  context.dungeonTemplates = [template];
  context.saveDungeonTemplates = () => assert.fail('protected template was saved');
  context.updateBuiltinDungeonRelations = () => false;
  context.bgNow = () => '';
  context.topBar = node;
  context.I = new Proxy({}, { get: () => () => '' });
  context.initCharStats = () => {};
  context.avatarEl = () => '';
  run(section('pages.dungeons=()=>{', '\n// AI生成副本'));
  run(section('function openDungeonStart(', '\n// 副本游玩页'));
  const dungeon = start('active');
  dungeon.templateId = template.id;
  dungeon.charId = 'c';
  context.pages.dungeons();
  const body = context.app.children.at(-1).children[1];
  assert.match(body.innerHTML, /进行中/);
  assert.match(body.children[1].innerHTML, /_dgstart/);
  assert.match(body.children[1].innerHTML, /_adddg/);
  context.openDungeonStart(template.id);
  context.openDungeonEditor(template.id);
  assert.equal(alerts.length, 1);
  assert.equal(dungeon.id, 'active');
});

test('failed or stale scans and advances cannot overwrite scores', async () => {
  const { context, requests, start, template, character, run, modals } = dungeonEnv();
  context._aiShowErr = () => {};
  const dungeon = start('failure');
  dungeon.npcAffection = { '楚瑶': 78 };
  const advance = context.doDungeonAdvance(template, character, null, '');
  requests[0].reject(new Error('offline'));
  await advance;
  assert.equal(dungeon.currentRound, 0);
  assert.equal(dungeon.npcAffection['楚瑶'], 78);
  context.dungeonTemplates = [template];
  context.I = { back: () => '' };
  context.updateBuiltinDungeonRelations = () => false;
  dungeon.templateId = template.id;
  dungeon.charId = 'c';
  run(section('pages.dungeonplay=()=>{', '\nfunction mkStoryCard('));
  context.pages.dungeonplay();
  context.$('#_dgnpc').onclick();
  const scan = modals.at(-1).querySelector('#_scanNpc').onclick();
  dungeon.currentRound++;
  requests[1].resolve({ npcs: [{ name: '楚瑶', relation: '过时关系', initialAffection: 60 }] });
  await scan;
  assert.equal(dungeon.npcProfiles, undefined);
  assert.equal(dungeon.npcAffection['楚瑶'], 78);
});

test('dungeon keeps early events and durable state across many rounds and reloads', async () => {
  const { context, data, requests, prompts, template, character, start, run } = dungeonEnv();
  const dungeon = start('continuity');
  dungeon.maxRounds = 30;
  dungeon.story = Array.from({ length: 12 }, (_, i) => ({ type: 'narration', round: i + 1, text: i ? '继续调查' : '穿着白色祭服，已找到地下室钥匙。' }));
  dungeon.currentRound = 12;
  const pending = context.doDungeonAdvance(template, character, null, '核对钥匙');
  assert.match(prompts[0][0], /穿着白色祭服，已找到地下室钥匙/);
  requests[0].resolve({ story: '仍穿白色祭服，用钥匙打开地下室。', stateUpdates: { outfit: '白色祭服', clues: ['已找到地下室钥匙'], facts: ['地下室已打开'], goals: ['调查地下室'] } });
  await pending;
  context.dungeon = structuredClone(data.get('activeDungeon'));
  run('activeDungeon=dungeon');
  const next = context.doDungeonAdvance(template, character, null, '');
  assert.match(prompts[1][0], /服装：白色祭服/);
  assert.match(prompts[1][0], /已发现线索：已找到地下室钥匙/);
  requests[1].resolve({ story: '继续调查。', stateUpdates: { outfit: '红裙', clues: ['已找到地下室钥匙'], goals: [] } });
  await next;
  assert.equal(data.get('activeDungeon').dungeonMemory.outfit, '白色祭服');
  assert.deepEqual(data.get('activeDungeon').dungeonMemory.clues, ['已找到地下室钥匙']);
  assert.deepEqual(data.get('activeDungeon').dungeonMemory.goals, []);
});

test('memory updates validate values and preserve clues with evidenced outfit changes', () => {
  const { context, start } = dungeonEnv();
  const dungeon = start('memory');
  context.mergeDungeonMemory(dungeon, { outfit: '白袍', facts: ['事实', '事实', null], clues: ['钥匙'], goals: ['找钥匙'] });
  context.mergeDungeonMemory(dungeon, { outfit: 3, clues: [false, {}], facts: null });
  context.mergeDungeonMemory(dungeon, { outfit: '黑袍', evidence: '换上黑袍', goals: [] }, '她换上黑袍。');
  assert.equal(dungeon.dungeonMemory.outfit, '黑袍');
  assert.deepEqual(Array.from(dungeon.dungeonMemory.facts), ['事实']);
  assert.deepEqual(Array.from(dungeon.dungeonMemory.clues), ['钥匙']);
  assert.equal(dungeon.dungeonMemory.goals.length, 0);
});

test('fresh first round initializes explicit AI extracted scores before applying changes', async () => {
  const { context, data, requests, template, character, start } = dungeonEnv();
  const dungeon = start('first');
  dungeon.npcAffection = { '罗恩': 50 };
  const pending = context.doDungeonAdvance(template, character, null, '');
  requests[0].resolve({ story: '祭司现身。', npcProfiles: [{ name: '神秘祭司', initialAffection: 0 }, { name: '罗恩', initialAffection: 20 }], npcChanges: [{ name: '神秘祭司', delta: 5, currentAffection: 99 }, { name: '罗恩', delta: 2 }] });
  await pending;
  assert.deepEqual(data.get('activeDungeon').npcAffection, { '罗恩': 52, '神秘祭司': 5 });
});

test('initial scores parse common explicit formats without treating thresholds as values', () => {
  const { context, start } = dungeonEnv();
  const dungeon = start('formats');
  context.initDungeonAffection(dungeon, { scenario: '罗恩(好感50)\n艾德温亲王（初始好感度：20）\n祭司：初始好感为0\n老苏初始好感为45\n好感>80解锁剧情' });
  assert.deepEqual(JSON.parse(JSON.stringify(dungeon.npcAffection)), { '罗恩': 50, '艾德温亲王': 20, '祭司': 0, '老苏': 45 });
});
