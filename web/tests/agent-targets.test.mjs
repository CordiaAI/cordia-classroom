import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_TARGETS, AGENT_TARGET_PATTERNS, FORBIDDEN_WORDS, allTargetIds, isAgentTarget } from '../lib/agentTargets.mjs';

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
  assert.ok(!read('components/ConfirmDialog.js').includes('data-agent-target'));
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
  assert.ok(read('pages/quiz/[guideId].js').includes("locked ? undefined : 'quiz.type:' + type"), 'a locked Pro type has no id');
  assert.ok(read('components/LectureRecorder.js').includes("outOfMinutes || phase === 'asking' ? undefined : 'record.start'"), 'Record has no id while it upgrades or asks for the microphone');
});

// Settings › Connectors: Connect and Get extension start an OAuth consent or leave the app; they carry no id.
test('agent targets: Connectors\' Connect buttons and Get extension carry no id', () => {
  assert.ok(!read('components/ConnectorsSettings.js').includes('data-agent-target'));
  const settings = read('pages/settings.js');
  const panel = settings.slice(settings.indexOf("activeSection === 'connectors'"), settings.indexOf("activeSection === 'connectors'") + 2500);
  assert.ok(panel.includes('Get extension') && !panel.includes('data-agent-target'));
});
