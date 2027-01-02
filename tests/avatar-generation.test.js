const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
function extract(start, end) {
  const from = html.indexOf(start);
  const to = html.indexOf(end, from);
  assert.ok(from >= 0 && to > from, 'source boundaries exist');
  return html.slice(from, to);
}
const source = extract('function buildAvatarPrompt(', 'const AVATAR_DECORATIONS=');

function setup({ provider = 'openai', key = 'test-only-placeholder', genImage, saveImage } = {}) {
  const toasts = [], calls = { generate: [], save: [], revoked: [] };
  const ctx = vm.createContext({
    imgApi: { provider, key },
    URL: { revokeObjectURL: url => calls.revoked.push(url) },
    showToast: message => toasts.push(message),
    genImage: async (prompt, opts) => {
      calls.generate.push({ prompt, opts });
      if (genImage) return genImage(prompt, opts);
      return 'https://images.invalid/avatar.png';
    },
    saveImage: async url => {
      calls.save.push(url);
      if (saveImage) return saveImage(url);
      return 'img_saved';
    },
  });
  vm.runInContext(source, ctx);
  return { ctx, toasts, calls };
}

test('character and persona avatar prompts carry only relevant profile fields', () => {
  const { ctx } = setup();
  const character = {
    name: 'Lin', gender: '女', personality: '慢热但细心', relation: '青梅竹马',
    mood: '紧张', status: '站在窗边', identity: '不该出现的马甲身份',
  };
  const characterPrompt = ctx.buildAvatarPrompt(character, 'character');
  assert.match(characterPrompt, /单人头像|单人角色头像/);
  assert.match(characterPrompt, /Lin/);
  assert.match(characterPrompt, /慢热但细心/);
  assert.match(characterPrompt, /青梅竹马/);
  assert.match(characterPrompt, /站在窗边/);
  assert.doesNotMatch(characterPrompt, /不该出现的马甲身份/);

  const persona = { name: '小号', gender: '男', identity: '画师', personality: '话少', relation: '不该出现的关系' };
  const personaPrompt = ctx.buildAvatarPrompt(persona, 'persona');
  assert.match(personaPrompt, /小号/);
  assert.match(personaPrompt, /画师/);
  assert.match(personaPrompt, /话少/);
  assert.doesNotMatch(personaPrompt, /不该出现的关系/);
});

test('novelai avatar prompts add gender tags and only mention references when present', () => {
  const { ctx } = setup({ provider: 'novelai' });
  const female = ctx.buildAvatarPrompt({ name: 'Lin', gender: '女性', personality: '温柔' }, 'character', { ref: 'img_ref' });
  assert.match(female, /\b1girl\b/);
  assert.match(female, /keep reference character identity and outfit/);
  assert.match(female, /portrait/);

  const male = ctx.buildAvatarPrompt({ name: 'Kai', gender: '男性' }, 'character');
  assert.match(male, /\b1boy\b/);
  assert.doesNotMatch(male, /reference character identity/);

  const unknown = ctx.buildAvatarPrompt({ name: 'Ai' }, 'persona');
  assert.doesNotMatch(unknown, /\b(?:1girl|1boy)\b/);
});

test('avatar generation saves the image, forwards reference options and invokes onSaved', async () => {
  const { ctx, toasts, calls } = setup();
  const target = { name: 'Lin', avatar: 'img_old', refImg: 'img_ref', refStrength: 0.55 };
  let savedId = '';
  const ok = await ctx.generateAiAvatar(target, 'avatar', {
    prompt: '  portrait prompt  ',
    ref: 'img_ref',
    strength: 0.55,
    onSaved: id => { savedId = id; },
  });
  assert.equal(ok, true);
  assert.equal(target.avatar, 'img_saved');
  assert.equal(savedId, 'img_saved');
  assert.deepEqual(toasts, []);
  assert.deepEqual(JSON.parse(JSON.stringify(calls.generate)), [{
    prompt: 'portrait prompt',
    opts: { ref: 'img_ref', strength: 0.55, throwOnError: true },
  }]);
  assert.deepEqual(calls.save, ['https://images.invalid/avatar.png']);
  assert.equal(target.refImg, 'img_ref');
});

test('avatar generation without an API key fails before calling the image API', async () => {
  const { ctx, toasts, calls } = setup({ key: '' });
  const target = { avatar: 'img_old' };
  const ok = await ctx.generateAiAvatar(target, 'avatar', { prompt: 'portrait' });
  assert.equal(ok, false);
  assert.equal(target.avatar, 'img_old');
  assert.equal(calls.generate.length, 0);
  assert.equal(calls.save.length, 0);
  assert.match(toasts[0], /生图 API Key/);
});

test('avatar generation failures keep the previous avatar and explain the failure', async () => {
  for (const scenario of [
    {
      genImage: async () => { throw new Error('quota exceeded'); },
      saveImage: async () => 'img_saved',
      saves: 0,
      expected: /头像生成失败：quota exceeded/,
    },
    {
      genImage: async () => 'https://images.invalid/empty.png',
      saveImage: async () => 'img_saved',
      saves: 0,
      expected: /头像生成失败：未返回图片/,
      transform: async () => '',
    },
    {
      genImage: async () => 'https://images.invalid/avatar.png',
      saveImage: async () => '',
      saves: 1,
      expected: /头像保存失败/,
    },
    {
      genImage: async () => 'blob:avatar',
      saveImage: async () => { throw new Error('indexeddb unavailable'); },
      saves: 1,
      expected: /头像保存失败/,
    },
  ]) {
    const { ctx, toasts, calls } = setup(scenario);
    if (scenario.transform) {
      ctx.genImage = scenario.transform;
    }
    const target = { avatar: 'img_old' };
    let saved = false;
    const ok = await ctx.generateAiAvatar(target, 'avatar', {
      prompt: 'portrait',
      onSaved: () => { saved = true; },
    });
    assert.equal(ok, false);
    assert.equal(target.avatar, 'img_old');
    assert.equal(saved, false);
    assert.equal(calls.save.length, scenario.saves);
    assert.match(toasts[0], scenario.expected);
    if (scenario.genImage.toString().includes('blob:avatar')) {
      assert.deepEqual(calls.revoked, ['blob:avatar']);
    }
  }
});

test('avatar generation rolls back when persisting through onSaved fails', async () => {
  const { ctx, toasts } = setup();
  const target = { avatar: 'img_old' };
  const ok = await ctx.generateAiAvatar(target, 'avatar', {
    prompt: 'portrait',
    onSaved: () => { throw new Error('storage full'); },
  });
  assert.equal(ok, false);
  assert.equal(target.avatar, 'img_old');
  assert.match(toasts[0], /头像保存失败/);
});

test('character and persona editors expose AI avatar actions that persist and refresh', () => {
  const charEdit = extract("body.querySelector('#_cavatar').onclick=", '// 生图参考图');
  assert.match(html, /id="_cavatarai">AI生成头像<\/button>/);
  assert.match(charEdit, /generateAiAvatar\(c,'avatar'/);
  assert.match(charEdit, /buildAvatarPrompt\(draft,'character'/);
  assert.match(charEdit, /saveCharList\(\)/);
  assert.match(charEdit, /avatarEl\(c,80\)/);

  const personaEdit = extract("body.querySelector('#_pavatarai').onclick=", 'const refThumb=body.querySelector');
  assert.match(html, /id="_pavatarai">AI生成头像<\/button>/);
  assert.match(personaEdit, /generateAiAvatar\(q,'avatar'/);
  assert.match(personaEdit, /buildAvatarPrompt\(draft,'persona'/);
  assert.match(personaEdit, /savePersonaList\(\)/);
  assert.match(personaEdit, /#_pavatar_preview/);
  assert.match(personaEdit, /#_pavatarurl/);
});
