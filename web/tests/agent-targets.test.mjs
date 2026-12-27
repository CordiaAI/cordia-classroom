import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_TARGETS, AGENT_TARGET_PATTERNS, FORBIDDEN_WORDS, WAIT_TARGETS, WAIT_TARGET_PATTERNS, agentAction, agentAttrs, allTargetIds, allWaitIds, canClick, isAgentTarget, isWaitTarget } from '../lib/agentTargets.mjs';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = file => readFileSync(join(WEB, file), 'utf8');

test('agent targets: every id is unique', () => {
  const ids = allTargetIds();
  assert.equal(new Set(ids).size, ids.length, 'duplicate ids: ' + ids.filter((id, i) => ids.indexOf(id) !== i).join(', '));
  const patterns = AGENT_TARGET_PATTERNS.map(item => item.pattern);
  assert.equal(new Set(patterns).size, patterns.length);
});

test('agent targets: each static id is written in its file as a data-agent-target', () => {
  for (const { id, file } of AGENT_TARGETS) {
    const source = read(file);
    assert.ok(source.includes(`data-agent-target="${id}"`) || source.includes(`target="${id}"`) || source.includes(`'${id}'`), `${id} is not in ${file}`);
  }
  for (const { pattern, file, source } of AGENT_TARGET_PATTERNS) {
    assert.ok(read(file).includes(source), `${pattern}: ${source} is not in ${file}`);
  }
});

test('agent targets: nothing the student must press themselves is registered', () => {
  for (const id of allTargetIds().concat(AGENT_TARGET_PATTERNS.map(item => item.pattern))) {
    const words = id.toLowerCase().split(/[.:<>-]+/);
    for (const word of FORBIDDEN_WORDS) assert.ok(!words.includes(word) && !id.toLowerCase().includes(word + '.'), `${id} names a control the cursor must never click`);
  }
});

// Every data-agent-target in the app is in the registry, so the cursor's list is complete.
function files(dir) {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (name === 'node_modules' || name.startsWith('.')) return [];
    return statSync(path).isDirectory() ? files(path) : /\.(js|jsx|mjs)$/.test(name) ? [path] : [];
  });
}
test('agent targets: every literal data-agent-target in the app is registered', () => {
  const found = [];
  for (const path of [...files(join(WEB, 'components')), ...files(join(WEB, 'pages'))]) {
    for (const match of readFileSync(path, 'utf8').matchAll(/data-agent-target="([^"]+)"/g)) found.push(match[1]);
  }
  assert.ok(found.length > 10);
  for (const id of found) assert.ok(isAgentTarget(id), `${id} is not in lib/agentTargets.mjs`);
});

test('agent targets: the recording consent, delete confirms and sign out carry no id', () => {
  const recorder = read('components/LectureRecorder.js');
  const consent = recorder.slice(recorder.indexOf("if (phase === 'consent')"), recorder.indexOf("if (phase === 'consent')") + 1500);
  assert.ok(!consent.includes('data-agent-target'));
  for (const file of ['ConfirmDialog', 'DeleteDialog']) assert.ok(!read(`components/${file}.js`).includes('data-agent-target'));
  assert.ok(!read('components/AccountMenu.js').includes('data-agent-target'));
  assert.ok(!read('components/UpgradeModal.js').includes('data-agent-target'));
});

// Settings › Plan & billing: the tab itself (settings.tab.plan) only opens the tab. Nothing inside it that starts a
// payment or changes the plan (Choose, Start free trial, Switch to, Manage) carries an id, nor do the upgrade modal,
// the billing page or a locked Pro quiz type.
test('agent targets: nothing in Plan & billing or any upgrade path carries an id', () => {
  const settings = read('pages/settings.js');
  const from = settings.indexOf("activeSection === 'plan'");
  const to = settings.indexOf("activeSection === 'connectors'");
  assert.ok(from > 0 && to > from, 'the Plan & billing panel is found');
  const plan = settings.slice(from, to);
  assert.ok(/handleUpgrade|openUpgrade|handleManageBilling|handleSwitch/.test(plan), 'the panel holds the plan buttons');
  assert.ok(!plan.includes('data-agent-target') && !/\btarget=/.test(plan), 'a control in Plan & billing has an id');
  for (const file of ['components/UpgradeModal.js', 'pages/billing.js', 'pages/pricing.js']) assert.ok(!read(file).includes('data-agent-target'), file);
  assert.ok(read('pages/quiz/[guideId].js').includes("agentAttrs('quiz.type:' + type, locked ? 'wait.upgrade.locked:' + type : '')"), 'a locked Pro type has no clickable id');
  assert.ok(read('components/LectureRecorder.js').includes("agentAttrs('record.start', outOfMinutes ? 'wait.upgrade.record' : phase === 'asking' ? 'wait.record.mic' : '')"), 'Record has no clickable id while it upgrades or asks for the microphone');
});

// Settings › Connectors: Connect and Get extension start an OAuth consent or leave the app; they carry no id.
test('agent targets: Connectors\' Connect buttons and Get extension carry no id', () => {
  const connectors = read('components/ConnectorsSettings.js');
  for (const tag of openingTags(connectors)) if (/connect\(connector\)|subscribe\(connector\)|setCanvasConnecting\(true\)/.test(tag.attrs)) assert.ok(!tag.attrs.includes('data-agent-target'), tag.attrs.slice(0, 80));
  const settings = read('pages/settings.js');
  const panel = settings.slice(settings.indexOf("activeSection === 'connectors'"), settings.indexOf("activeSection === 'connectors'") + 2500);
  assert.ok(panel.includes('Get extension') && !panel.includes('data-agent-target'));
});

// ---------- Point-only targets (data-agent-wait) ----------
const SOURCES = () => [...files(join(WEB, 'components')), ...files(join(WEB, 'pages'))].map(path => ({ path, text: readFileSync(path, 'utf8') }));
// Every JSX opening tag in a file, with its attributes (good enough for this code base: no '>' inside attribute values
// except arrow functions, which are skipped by balancing braces).
function openingTags(text) {
  const tags = [];
  const re = /<([A-Za-z][\w.]*)(?=[\s>/])/g;
  let match;
  while ((match = re.exec(text))) {
    let i = match.index + match[0].length, depth = 0, quote = '';
    for (; i < text.length; i++) {
      const c = text[i];
      if (quote) { if (c === quote && text[i - 1] !== '\\') quote = ''; continue; }
      if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0 && text[i - 1] !== '=') break;
    }
    tags.push({ name: match[1], attrs: text.slice(match.index, i + 1), start: match.index });
  }
  return tags;
}

test('point-only: no element in the source carries both data-agent-target and data-agent-wait', () => {
  const both = [];
  for (const { path, text } of SOURCES()) {
    for (const tag of openingTags(text)) {
      const target = /data-agent-target|['"]data-agent-target['"]\s*:|\btarget=\{|\btarget="/.test(tag.attrs) && !/^(a|Link)$/.test(tag.name) ? /data-agent-target/.test(tag.attrs) || /\btarget=["{]/.test(tag.attrs) : /data-agent-target/.test(tag.attrs);
      const wait = /data-agent-wait/.test(tag.attrs);
      // agentAttrs(click, wait) gives exactly one of them, so it may stand alone on a tag, never beside either attribute.
      const helper = /agentAttrs\(/.test(tag.attrs);
      if ((target && wait) || (helper && (/data-agent-target|data-agent-wait/.test(tag.attrs)))) both.push(`${path.slice(WEB.length)}: <${tag.name} …>`);
    }
  }
  assert.deepEqual(both, []);
  // A component handed the optional `target` prop renders data-agent-target from it and never data-agent-wait.
  for (const file of ['components/Toggle.js', 'components/Menu.js', 'components/ViewToggle.js', 'components/FeedbackChoice.js', 'components/CardPhoto.js']) {
    const text = read(file);
    for (const tag of openingTags(text)) assert.ok(!(/\{target/.test(tag.attrs) && /data-agent-wait/.test(tag.attrs)), `${file}: a tag renders both`);
  }
  // The spread sidebar props carry the clickable id only.
  assert.ok(!/'data-agent-wait'/.test(read('components/Sidebar.js')));
});

test('point-only: every data-agent-wait id is in WAIT_TARGETS, every WAIT_TARGETS id is in the source, and no id is in both lists', () => {
  const found = [];
  for (const { text } of SOURCES()) {
    for (const match of text.matchAll(/data-agent-wait="([^"]+)"/g)) found.push(match[1]);
    for (const match of text.matchAll(/\bwait: '([^']+)'/g)) found.push(match[1]);
  }
  assert.ok(found.length >= 15);
  for (const id of found) assert.ok(isWaitTarget(id), `${id} is not in WAIT_TARGETS`);
  for (const { id, file } of WAIT_TARGETS) {
    const text = read(file);
    assert.ok(text.includes(`"${id}"`) || text.includes(`'${id}'`), `${id} is not in ${file}`);
  }
  for (const { pattern, file, source } of WAIT_TARGET_PATTERNS) assert.ok(read(file).includes(source), `${pattern}: ${source} is not in ${file}`);
  const waits = allWaitIds();
  assert.equal(new Set(waits).size, waits.length);
  for (const id of waits) assert.ok(!allTargetIds().includes(id) && !isAgentTarget(id), `${id} is in both lists`);
  for (const id of allTargetIds()) assert.ok(!isWaitTarget(id), `${id} is in both lists`);
});

test('point-only: agentAction, canClick and agentAttrs', () => {
  const el = attrs => ({ getAttribute: name => attrs[name] ?? null });
  assert.equal(agentAction(el({ 'data-agent-wait': 'wait.signout' })), 'point');
  assert.equal(canClick(el({ 'data-agent-wait': 'wait.signout' })), false);
  assert.equal(agentAction(el({ 'data-agent-target': 'sidebar.more' })), 'click');
  assert.equal(canClick(el({ 'data-agent-target': 'sidebar.more' })), true);
  assert.equal(agentAction(el({ 'data-agent-target': 'record.start', 'data-agent-wait': 'wait.record.mic' })), 'point');
  assert.equal(canClick(el({ 'data-agent-target': 'record.start', 'data-agent-wait': 'wait.record.mic' })), false);
  assert.equal(agentAction(el({})), null);
  assert.equal(canClick(el({})), false);
  assert.equal(agentAction(null), null);
  assert.deepEqual(agentAttrs('record.start', ''), { 'data-agent-target': 'record.start' });
  assert.deepEqual(agentAttrs('record.start', 'wait.record.mic'), { 'data-agent-wait': 'wait.record.mic' });
  assert.deepEqual(agentAttrs(undefined, undefined), {});
});

test('point-only: every never-click control carries data-agent-wait and no data-agent-target', () => {
  const has = (file, snippet, id) => {
    const text = read(file);
    const at = text.indexOf(snippet);
    assert.ok(at >= 0, `${file}: ${snippet}`);
    // The opening tag holding the snippet, or (for a snippet in its children) the last tag opened before it.
    const tags = openingTags(text).filter(item => item.start <= at);
    const tag = tags.find(item => item.start + item.attrs.length >= at) || tags.filter(item => !/^(span|svg|path|[A-Z][\w]*Icon)$/.test(item.name)).pop();
    const scope = tag ? tag.attrs : text.slice(at, at + 400);
    assert.ok(scope.includes(id), `${file}: ${snippet} lacks ${id}`);
    assert.ok(!/data-agent-target/.test(scope) || /agentAttrs\(/.test(scope), `${file}: ${snippet} also has data-agent-target`);
  };
  has('components/ConnectorsSettings.js', 'onClick={() => connect(connector)}', "'wait.connect:' + connector.id");
  has('components/ConnectorsSettings.js', 'onClick={() => subscribe(connector)}', "'wait.connect:' + connector.id");
  has('components/ConnectorsSettings.js', "feed ? 'Add access token' : 'Connect'}", 'wait.connect:canvas');
  has('pages/settings.js', 'Get extension</a>', 'wait.extension');
  has('pages/settings.js', 'onClick={handleManageBilling}', 'wait.plan.manage');
  has('pages/settings.js', 'onClick={() => handleSwitch(key)}', "'wait.plan.switch:' + key");
  has('pages/settings.js', "onClick={() => openUpgrade({ tier_choice: 'weapon' })}", 'wait.trial');
  has('pages/settings.js', 'onClick={() => handleUpgrade(key)}', "'wait.upgrade:' + key");
  has('pages/settings.js', "onClick={async () => { await signOutCarefully(); router.push('/'); }}", 'wait.signout');
  has('pages/settings.js', 'settings-danger', 'wait.account.delete');
  has('pages/settings.js', 'delete-confirm', 'wait.account.delete.confirm');
  has('components/UpgradeModal.js', 'onClick={checkout}', 'wait.upgrade');
  has('components/UpgradeModal.js', 'onClick={startTrial}', 'wait.trial');
  has('components/UpgradeModal.js', 'onClick={switchTier}', 'wait.plan.switch');
  has('pages/pricing.js', 'onClick={() => openUpgrade({ tier_choice: key })}', "'wait.upgrade:' + key");
  has('pages/quiz/[guideId].js', 'onClick={() => toggle(type)}', "'wait.upgrade.locked:' + type");
  has('components/ConfirmDialog.js', 'onClick={onConfirm}', 'wait.delete.confirm');
  has('components/DeleteDialog.js', 'className="hold-btn"', 'wait.delete.confirm');
  has('pages/create.js', 'aria-label={`Remove card ${index + 1}`}', 'wait.delete.card:${index}');
  has('components/LectureRecorder.js', 'onClick={() => { if (!consentChecked) return; saveConsent(); begin(true); }}', 'wait.record.consent');
  has('components/LectureRecorder.js', 'className="rec-start"', 'wait.record.mic');
  has('components/PublishSheet.js', "onClick={() => run(() => onPublish(named ? 'named' : 'anonymous'))}", 'wait.share.publish');
  for (const [file, label] of [['pages/guide/[id].js', "label: 'Delete'"], ['pages/library.js', "label: 'Delete'"], ['pages/library.js', "label: 'Delete note'"], ['pages/library.js', "label: 'Delete class'"]]) {
    const text = read(file); const at = text.indexOf(label); assert.ok(at > 0 && text.slice(at, at + 120).includes("wait: 'wait.delete'"), `${file}: ${label}`);
  }
  for (const key of ['public', 'link', 'classroom']) assert.ok(read('components/VisibilityChip.js').includes(`wait: 'wait.share.confirm:${key}'`), key);
  for (const file of ['components/Sidebar.js', 'components/LegacySidebar.js']) assert.ok(/key: 'signout'[^}]*wait: 'wait.signout'/.test(read(file)), file);
  assert.ok(read('components/Menu.js').includes('data-agent-wait={item.wait}') && read('components/AccountMenu.js').includes('data-agent-wait={item.wait}'));
});

// Round 3: the upgrade modal's plan choices are point-only (Not now and close carry neither attribute); Write cards'
// Remove photo only clears the form, so it is clickable; the Canvas sheet's final Connect is point-only.
test('point-only, round 3: plan choices, Remove photo, the Canvas sheet', () => {
  const modal = read('components/UpgradeModal.js');
  const tags = openingTags(modal);
  const tier = tags.find(tag => tag.attrs.includes('onClick={() => setTier(key)}'));
  assert.ok(tier && tier.attrs.includes("data-agent-wait={'wait.upgrade.tier:' + key}") && !tier.attrs.includes('data-agent-target'));
  for (const tag of tags.filter(item => /upgrade-later|upgrade-close/.test(item.attrs))) assert.ok(!/data-agent-(wait|target)/.test(tag.attrs), tag.attrs.slice(0, 80));
  const photo = openingTags(read('components/CardPhoto.js')).find(tag => tag.attrs.includes('className="c-icon-btn card-photo-remove" onClick={remove}'));
  assert.ok(photo && photo.attrs.includes('data-agent-target={removeTarget}') && !photo.attrs.includes('data-agent-wait'), 'Remove photo is clickable');
  assert.ok(read('pages/create.js').includes('removeTarget={`create.term-photo.clear:${index}`}') && read('pages/create.js').includes('removeTarget={`create.definition-photo.clear:${index}`}'));
  // Removing only changes the form: CardPhoto's remove() calls onChange(''), and create.js keeps it in state until Save.
  assert.ok(/function updatePair\(index, field, value\) \{\s*setManualPairs/.test(read('pages/create.js')));
  const canvas = openingTags(read('components/CanvasConnectSheet.js')).find(tag => tag.attrs.includes('type="submit"'));
  assert.ok(canvas && canvas.attrs.includes('data-agent-wait="wait.connect:canvas"') && !canvas.attrs.includes('data-agent-target'));
});
