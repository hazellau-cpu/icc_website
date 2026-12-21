const test = require('node:test');
const assert = require('node:assert/strict');
const { nextRobotProgramme, sameRobotProgramme, isRobotComplete, nextCodingProgramme } = require('./pathway-upgrade-rules');

test('robot pathways use available variants in order and return their actual names', () => {
  const programmes = ['AIKIRO Lv1 original', 'AIKIRO Lv1 additional', 'AIKIRO Lv2 original',
    'ROBOKIT Lv3', 'ROBOKIT Lv4', 'UARO Lv1_original', 'UARO Lv2'];
  assert.equal(nextRobotProgramme('aikiro lv1_original', programmes), 'AIKIRO Lv1 additional');
  assert.equal(nextRobotProgramme('AIKIRO Lv1 additional', programmes), 'AIKIRO Lv2 original');
  assert.equal(nextRobotProgramme('ROBOKIT Lv3', programmes), 'ROBOKIT Lv4');
  assert.equal(nextRobotProgramme('UARO Lv1 original', programmes), 'UARO Lv2');
  assert.equal(nextRobotProgramme('AIKIRO Lv2 original', programmes), null);
  assert.equal(sameRobotProgramme('AIKIRO Lv1', 'AIKIRO Lv1_original'), true);
  assert.equal(sameRobotProgramme('AIKIRO Lv1', 'AIKIRO Lv1 additional'), false);
});

test('robot pathways never jump gaps, infer AIRobo, or select ambiguous programmes', () => {
  assert.equal(nextRobotProgramme('AIKIRO Lv1 original', ['AIKIRO Lv1 original', 'AIKIRO Lv3 original']), null);
  assert.equal(nextRobotProgramme('AIKIRO Lv1 original', ['AIKIRO Lv2 original']), null);
  assert.equal(nextRobotProgramme('AIRobo Lv1', ['AIRobo Lv1', 'AIRobo Lv2']), null);
  assert.equal(nextRobotProgramme('AIKIRO Lv1', ['AIKIRO Lv1', 'AIKIRO Lv1 original', 'AIKIRO Lv2']), null);
  assert.equal(nextRobotProgramme('AIKIRO Lv1', ['AIKIRO Lv1', 'AIKIRO Lv1 additional', 'AIKIRO Lv1_additional', 'AIKIRO Lv2']), null);
  assert.equal(nextRobotProgramme('AIKIRO Lv1', ['AIKIRO Lv1', 'AIKIRO Lv2', 'AIKIRO Lv2 original']), null);
  assert.equal(nextRobotProgramme('ROBOKIT Lv3', null), null);
});

test('robot completion requires unique done progress for each unique template robot', () => {
  const programme = 'ROBOKIT Lv3';
  const template = [{ 'Robot name': 'GunBot' }, { 'Robot name': 'FrogBot' }];
  const progress = [{ Robot: 'CannoBot', Status: 'Done' }, { Robot: 'Robot Frog', Status: 'Done' }];
  assert.equal(isRobotComplete(programme, template, progress), true);
  assert.equal(isRobotComplete(programme, template, [...progress, { Robot: 'RetiredBot', Status: 'Not started' }]), true);
  assert.equal(isRobotComplete(programme, template, progress.slice(0, 1)), false);
  assert.equal(isRobotComplete(programme, template, [progress[0], { ...progress[1], Status: 'In progress' }]), false);
  assert.equal(isRobotComplete(programme, template, [...progress, { Robot: 'GunBot', Status: 'Done' }]), false);
  assert.equal(isRobotComplete(programme, [...template, { 'Robot name': 'CannoBot' }], progress), false);
  assert.equal(isRobotComplete(programme, [], progress), false);
  assert.equal(isRobotComplete(programme, template, []), false);
  assert.equal(isRobotComplete(programme, [{ 'Robot name': '' }], [{ Robot: '', Status: 'Done' }]), false);
  assert.equal(isRobotComplete(programme, [null], progress), false);
  assert.equal(isRobotComplete('', template, progress), false);
  assert.equal(isRobotComplete('AIKIRO Lv1 additional', [{ 'Robot name': 'Wrestler' }], [{ Robot: 'Fighter Bot', Status: 'Done' }]), true);
  assert.equal(isRobotComplete('AIKIRO Lv1 original', [{ 'Robot name': 'Wrestler' }], [{ Robot: 'Fighter Bot', Status: 'Done' }]), false);
});

test('CodeCombat upgrades only completed curricula with an existing next curriculum', () => {
  const curriculum = [
    { 'Program name': 'CS1', Level: '1' }, { 'Program name': 'CS1', Level: '10' },
    { 'Program name': 'CodeCombat Lv2', Level: 1 }, { 'Program name': 'CS3', Level: 2 },
    { 'Program name': 'CS5', Level: 3 },
  ];
  assert.equal(nextCodingProgramme('Code Combat Level 1', curriculum, 9), null);
  assert.equal(nextCodingProgramme('CodeCombat Lv1', curriculum, '10'), 'CS2');
  assert.equal(nextCodingProgramme('cs2', curriculum, 3), 'CS3');
  assert.equal(nextCodingProgramme('CS3', curriculum, 2), null);
  assert.equal(nextCodingProgramme('CS5', curriculum, 99), null);
  assert.equal(nextCodingProgramme('CodeCombat', curriculum, 99), null);
  assert.equal(nextCodingProgramme('CS1', curriculum, ''), null);
  assert.equal(nextCodingProgramme('CS1', curriculum, Infinity), null);
  assert.equal(nextCodingProgramme('CS1', [], 10), null);
  assert.equal(nextCodingProgramme('CS1', [{ 'Program name': 'CS1', Level: 'unknown' }, { 'Program name': 'CS2', Level: 1 }], 100), null);
  assert.equal(nextCodingProgramme('CS1', [{ 'Program name': 'CS1', Level: 1 }, { 'Program name': 'CS2', Level: '' }], 1), null);
  assert.equal(nextCodingProgramme('CS1', [{ 'Program name': 'CS1', Level: 1 }, { 'Program name': 'CS2', Level: 1 }, { 'Program name': 'CS2', Level: 'invalid' }], 1), null);
});

test('CodeMonkey partitions the shared curriculum at level 88', () => {
  const curriculum = [{ 'Program name': 'CodeMonkey', Level: 1 }, { 'Program name': 'CodeMonkey', Level: 87 },
    { 'Program name': 'CodeMonkey', Level: '88' }, { 'Program name': 'CodeMonkey', Level: 120 }];
  assert.equal(nextCodingProgramme('CodeMonkey P1', curriculum, 86), null);
  assert.equal(nextCodingProgramme('CodeMonkey P1', curriculum, 87), 'CodeMonkey P2');
  assert.equal(nextCodingProgramme('CodeMonkey P2', curriculum, 120), null);
  assert.equal(nextCodingProgramme('CodeMonkey P1', curriculum.slice(0, 2), 87), null);
  assert.equal(nextCodingProgramme('CodeMonkey P1', curriculum.slice(2), 120), null);
  assert.equal(nextCodingProgramme('CodeMonkey', curriculum, 120), null);
  assert.equal(nextCodingProgramme('CodeMonkey P1', [...curriculum, { 'Program name': 'CodeMonkey', Level: 'unknown' }], 87), null);
  assert.equal(nextCodingProgramme('CodeMonkey P1', [{ 'Program name': 'CodeMonkey P1', Level: 5 }, { 'Program name': 'CodeMonkey P2', Level: 88 }], 5), 'CodeMonkey P2');
});
