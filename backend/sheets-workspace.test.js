const test = require('node:test');
const assert = require('node:assert/strict');
const { buildWorkspace, createSheetsWorkspaceRouter } = require('./sheets-workspace');
const { WorkspaceConflictError } = require('./sheets-workspace-store');
const { createJamesRouter } = require('./james-router');

const libraries = {
  robotPrograms: [{ programme_id: 'AIK1', programme_name: 'AIKIRO Lv1', Program: 'AIKIRO Lv1' }],
  curriculum: [{ Item: 'Lesson', Level: 1 }],
  robots: [{ 'Programme Name': 'AIKIRO Lv1', 'Programme ID': 'AIK1', 'Robot name': 'Robot Dancer', Sequence: 1, Level: 1 }],
  componentLibrary: [{ Component: 'Wheel', Kit: 'AIKIRO' }],
  inventory: [{ 'Component ID': 'C1', Component: 'Wheel', Kit: 'AIKIRO', 'Lv1 total': 2 }],
};
const sheetData = {
  students: [
    { values: { 'Student ID': 'A', Name: 'Student A', 'Course type': 'AIKIRO', 'Paid Status': 'Payment Due' } },
    { values: { 'Student ID': 'B', Name: 'Student B', 'Course type': 'Math', 'Paid Status': 'Inactive' } },
  ],
  progressLogs: [
    { sheet_name: 'Robot Progress Log', rows: [{ values: { 'Student ID': 'A', Date: '2026-01-02', 'Robot Name': 'Dancerbot', 'Progress Status': 'Finished' } }] },
    { sheet_name: 'Coding Progress Log', rows: [] },
    { sheet_name: 'Math Progress Log', rows: [] },
  ],
};
const path = { courseType: 'Robot', studentId: 'A', programme: 'AIKIRO Lv1', startedOn: null, history: [] };

function fixture(source = sheetData) {
  let edits = { 'student-pathways': { value: [path], version: 1 } };
  const store = {
    async read() { return { libraries, edits: structuredClone(edits) }; },
    async update(key, value, version) {
      if ((edits[key]?.version || 0) !== version) throw new WorkspaceConflictError();
      edits[key] = { value: structuredClone(value), version: version + 1 };
      return { key, version: version + 1 };
    },
  };
  const router = createSheetsWorkspaceRouter({ store, readSpreadsheet: async () => source });
  async function call(method, route, body) {
    let response;
    const handled = await router.handle(
      { method, authenticatedUser: { email: 'editor@example.test' } }, {},
      new URL(route, 'http://example.test'), async () => body,
      (_, status, value) => { response = { status, value }; },
    );
    return { handled, ...response };
  }
  return { router, call };
}

test('builds a Sheet-backed workspace with libraries, pathway and live progress', () => {
  const result = buildWorkspace(libraries, { 'student-pathways': { value: [path], version: 1 } }, sheetData);
  assert.equal(result.robotStudents.length, 1);
  assert.equal(result.mathStudents.length, 0);
  assert.equal(result.robotStudents[0].program, 'AIKIRO Lv1');
  assert.equal(result.robotProgress[0].Status, 'Done');
  assert.equal(result.componentItems[0].requiredQty, '2');
  assert.equal(result.inventory[0]['Total center qty'], '');
});

test('adds unspecified ROBOKIT borrowing parts without assigning level requirements', () => {
  const result = buildWorkspace(libraries, {}, sheetData);
  const added = result.inventory.filter((item) => item['Component ID'].startsWith('RBK-EXTRA-'));
  assert.equal(added.length, 27);
  assert.deepEqual(added.map((item) => item.Component), [
    'Cap nut', 'S nut', 'Support 5mm', 'Support 7mm', 'Support 10mm', 'Support 15mm',
    'Support 20mm', 'Support 25mm', 'Support 35mm', 'Support 40mm', 'CPU guide', 'Pin head',
    'Frame 3 hole', 'Frame 4 hole', 'Frame 5 hole', 'Frame 8 hole', 'Option frame',
    'Frame with battle weapon G', 'Frame with battle weapon I', 'Frame with battle weapon J',
    'Frame with battle weapon T', 'Nut', 'Bolt', 'Special bolt', 'Support 30mm', 'L6x6', 'S hook',
  ]);
  assert.ok(added.every((item) => item.Kit === 'ROBOKIT'
    && Array.from({ length: 8 }, (_, index) => item[`Lv${index + 1} total`]).every((quantity) => quantity === '')));
  assert.ok(added.every((item) => !result.componentItems.some((row) => row.componentId === item['Component ID'])));
  assert.ok(result.componentLibrary.some((item) => item.Component === 'Cap nut' && item.Kit === 'ROBOKIT'));
});

test('completes partially existing catalog entries without duplicating or changing their IDs', () => {
  const lib = structuredClone(libraries);
  lib.inventory.push({ 'Component ID': 'CAP-1', Component: 'Cap nut', Kit: 'ROBOKIT' });
  lib.componentLibrary.push({ 'Component ID': 'SNUT-1', Component: 'S nut', Kit: 'ROBOKIT' });
  const result = buildWorkspace(lib, {}, sheetData);
  assert.equal(result.inventory.filter((item) => item.Component === 'Cap nut').length, 1);
  assert.equal(result.inventory.find((item) => item.Component === 'Cap nut')['Component ID'], 'CAP-1');
  assert.equal(result.componentLibrary.find((item) => item.Component === 'Cap nut')['Component ID'], 'CAP-1');
  assert.equal(result.inventory.find((item) => item.Component === 'S nut')['Component ID'], 'SNUT-1');
});

test('exposes extra ROBOKIT inventory in the API and preserves recorded stock', async () => {
  const { call, router } = fixture();
  const inventory = await call('GET', '/centre-inventory');
  const part = inventory.value.items.find((item) => item.Component === 'Support 30mm');
  assert.ok(part);
  assert.equal((await call('PATCH', `/centre-inventory/${part.inventory_id}`, { 'Total center qty': 4 })).status, 200);
  assert.equal((await call('GET', '/centre-inventory')).value.items.find((item) => item.Component === 'Support 30mm')['Total center qty'], 4);
  assert.equal((await router.bootstrap()).inventory.find((item) => item.Component === 'Support 30mm')['Total center qty'], 4);
  assert.ok((await call('GET', '/components')).value.components.some((item) => item.Component === 'Support 30mm'));
});

test('accepts a ROBOKIT borrowing for a newly catalogued component', async () => {
  const source = structuredClone(sheetData);
  source.students.push({ values: { 'Student ID': 'C', Name: 'Student C', 'Course type': 'ROBOKIT Lv1', 'Paid Status': 'Paid' } });
  const { call } = fixture(source);
  const response = await call('POST', '/borrowings', {
    borrower: 'Student C', studentId: 'C', item: 'Cap nut',
    sourceRow: { Kit: 'ROBOKIT', Quantity: '1', 'Borrowed on': '2026-01-02' },
  });
  assert.equal(response.status, 201);
  assert.equal(response.value.componentId, 'RBK-EXTRA-0001');
  const hook = await call('POST', '/borrowings', {
    borrower: 'Student C', studentId: 'C', item: 'S hook',
    sourceRow: { Kit: 'ROBOKIT', Quantity: '1', 'Borrowed on': '2027-01-02' },
  });
  assert.equal(hook.status, 201);
  assert.equal(hook.value.item, 'S hook');
});

test('identifies which spreadsheet read failed during bootstrap', async () => {
  const failure = () => Promise.reject(new Error('connection timed out'));
  const store = { read: async () => ({ libraries, edits: {} }) };
  for (const [label, overrides] of [
    ['Dashboard', { store: { read: failure } }],
    ['Automation', { readSpreadsheet: failure }],
    ['Starter', { readStarter: failure }],
  ]) {
    const router = createSheetsWorkspaceRouter({ store, readSpreadsheet: async () => sheetData, ...overrides });
    await assert.rejects(router.bootstrap(), new RegExp(`${label} spreadsheet read failed: connection timed out`));
  }
});

test('includes AIRobo students without assigning an unrecorded programme', () => {
  const source = structuredClone(sheetData);
  source.students.push({ values: { 'Student ID': 'C', Name: 'Student C', 'Course type': 'AIRobo', 'Paid Status': 'Paid' } });
  const result = buildWorkspace(libraries, {}, source, { demographics: [], robotHistory: [] });
  const student = result.robotStudents.find((item) => item.studentId === 'C');
  assert.equal(student.program, 'Not assigned');
  assert.equal(student.sourceRow['Course type'], 'AIRobo');
  assert.equal(result.robotProgress.some((row) => row.studentId === 'C'), false);
});

test('keeps earlier lessons out of a newly changed pathway', () => {
  const changed = { ...path, startedOn: '2026-01-03' };
  const result = buildWorkspace(libraries, { 'student-pathways': { value: [changed], version: 1 } }, sheetData);
  assert.equal(result.robotProgress[0].Status, 'Not started');
  assert.equal(result.robotLessons.length, 1);
});

test('carries identifiable earlier robot lessons into automatic upgrades with latest status', () => {
  const lib = structuredClone(libraries);
  lib.robots = [
    { 'Programme Name': 'AIKIRO Lv1 additional', 'Robot name': 'Battle Bot' },
    ...['Robot Hand', 'Scale Protector', 'Shooting Bot', 'Jeep Bot', 'Battle Bot']
      .map((name) => ({ 'Programme Name': 'AIKIRO Lv2 original', 'Robot name': name })),
  ];
  const changed = { ...path, programme: 'AIKIRO Lv2 original', startedOn: '2026-01-03',
    startedAfter: '10:00', autoPromoted: true,
    history: [{ programme: 'AIKIRO Lv1 additional', endedOn: '2026-01-03', completedRobots: [{ robot: 'Battle Bot', status: 'Done' }] }] };
  const source = structuredClone(sheetData);
  source.progressLogs[0].rows = [
    { values: { 'Student ID': 'A', Date: '2026-01-01', 'Start Time': '09:00', 'Robot Name': 'Robot Hand', 'Progress Status': 'Finished' } },
    { values: { 'Student ID': 'A', Date: '2026-01-02', 'Start Time': '09:00', 'Robot Name': 'Scale Protector', 'Progress Status': 'Finished' } },
    { values: { 'Student ID': 'A', Date: '2026-01-01', 'Start Time': '09:00', 'Robot Name': 'Shooting Bot', 'Progress Status': 'Finished' } },
    { values: { 'Student ID': 'A', Date: '2026-01-02', 'Start Time': '09:00', 'Robot Name': 'Shooting Bot', 'Progress Status': 'In progress' } },
    { values: { 'Student ID': 'A', Date: '2026-01-03', 'Start Time': '09:59', 'Robot Name': 'Jeep Bot', 'Progress Status': 'Finished' } },
    { values: { 'Student ID': 'A', Date: '2026-01-02', 'Start Time': '09:00', 'Robot Name': 'Battle Bot', 'Progress Status': 'Finished' } },
  ];
  const starter = { demographics: [], robotHistory: [] };
  const edits = { 'student-pathways': { value: [changed], version: 1 } };
  const result = buildWorkspace(lib, edits, source, starter);
  assert.deepEqual(result.robotProgress.map((row) => [row.Robot, row.Status]), [
    ['Robot Hand', 'Done'], ['Scale Protector', 'Done'], ['Shooting Bot', 'In progress'],
    ['Jeep Bot', 'Done'], ['Battle Bot', 'Not started'],
  ]);
  assert.equal(result.robotLessons.length, 6);
  source.progressLogs[0].rows.push({ values: { 'Student ID': 'A', Date: '2026-01-03', 'Start Time': '10:01', 'Robot Name': 'Shooting Bot', 'Progress Status': 'Finished' } });
  assert.equal(buildWorkspace(lib, edits, source, starter).robotProgress[2].Status, 'Done');
});

test('a later robot in the next pathway completes the current pathway and carries forward after upgrade', () => {
  const lib = structuredClone(libraries);
  lib.robots.push({ 'Programme Name': 'AIKIRO Lv1 additional', 'Robot name': 'Robot Bird' });
  const source = structuredClone(sheetData);
  source.progressLogs[0].rows = [
    { values: { 'Student ID': 'A', Date: '2026-01-01', 'Robot Name': 'Robot Dancer', 'Progress Status': 'In progress' } },
    { values: { 'Student ID': 'A', Date: '2026-01-02', 'Robot Name': 'Robot Bird', 'Progress Status': 'In progress' } },
  ];
  const starter = { demographics: [], robotHistory: [{ studentId: 'A', programme: 'AIKIRO Lv1', robot: 'Robot Dancer', status: 'Unfinished' }] };
  const { planUpgrades, applyUpgrades } = require('./pathway-auto-upgrade');
  const before = buildWorkspace(lib, {}, source, starter);
  assert.equal(before.robotProgress[0].Status, 'Done');
  assert.equal(before.warnings.unmatchedRobots, 0);
  assert.equal(before.warningDetails.futureRobots[0].programme, 'AIKIRO Lv1 additional');
  assert.equal(before.warningDetails.futureRobots[0].robot, 'Robot Bird');
  const upgrades = planUpgrades(before, lib, [], new Date('2026-01-03T02:05:00Z'));
  assert.equal(upgrades.length, 1);
  const records = applyUpgrades([], upgrades);
  const after = buildWorkspace(lib, { 'student-pathways': { value: records, version: 1 } }, source, starter);
  assert.equal(after.robotStudents[0].program, 'AIKIRO Lv1 additional');
  assert.equal(after.robotProgress[0].Status, 'In progress');
});

test('keeps unknown, ambiguous, and different-kit robots as warnings', () => {
  const lib = structuredClone(libraries);
  lib.robots.push(
    { 'Programme Name': 'AIKIRO Lv1 additional', 'Robot name': 'Robot Bird' },
    { 'Programme Name': 'AIKIRO Lv1 additional', 'Robot name': 'Bird Bot' },
  );
  const source = structuredClone(sheetData);
  source.progressLogs[0].rows = [
    { values: { 'Student ID': 'A', Date: '2026-01-02', 'Course Type': 'AIKIRO', 'Robot Name': 'Robot Bird', 'Progress Status': 'Finished' } },
    { values: { 'Student ID': 'A', Date: '2026-01-03', 'Course Type': 'ROBOKIT', 'Robot Name': 'Robot Bird', 'Progress Status': 'Finished' } },
    { values: { 'Student ID': 'A', Date: '2026-01-04', 'Course Type': 'AIKIRO', 'Robot Name': 'Unknown', 'Progress Status': 'Finished' } },
  ];
  const starter = { demographics: [], robotHistory: [{ studentId: 'A', programme: 'AIKIRO Lv1', robot: 'Robot Dancer', status: 'Unfinished' }] };
  let result = buildWorkspace(lib, {}, source, starter);
  assert.equal(result.warnings.unmatchedRobots, 3);
  assert.equal(result.warningDetails.futureRobots.length, 0);
  lib.robots.pop();
  result = buildWorkspace(lib, {}, source, starter);
  assert.equal(result.warnings.unmatchedRobots, 2);
  assert.equal(result.warningDetails.futureRobots.length, 1);
});

test('confirms shared Robot pathways and carries forward only identifiable lessons', async () => {
  const lib = structuredClone(libraries);
  lib.robots.push(
    { 'Programme Name': 'AIKIRO Lv1 additional', 'Robot name': 'Robot Bird' },
    { 'Programme Name': 'ROBOKIT Lv1', 'Robot name': 'RabbitBot' },
    { 'Programme Name': 'ROBOKIT Lv3', 'Robot name': 'TornadoBot' },
  );
  const data = structuredClone(sheetData);
  data.students.push(
    { values: { 'Student ID': 'C', Name: 'Student C', 'Course type': 'ROBOKIT', 'Paid Status': 'Paid' } },
    { values: { 'Student ID': 'D', Name: 'Student D', 'Course type': 'ROBOKIT', 'Paid Status': 'Paid' } },
  );
  data.progressLogs[0].rows.push(
    { values: { 'Student ID': 'A', Date: '2026-01-02', 'Robot Name': 'Robot Bird', 'Progress Status': 'Finished' } },
    { values: { 'Student ID': 'C', Date: '2026-01-02', 'Robot Name': 'TornadoBot', 'Progress Status': 'Finished' } },
    { values: { 'Student ID': 'D', Date: '2026-01-02', 'Robot Name': 'Rabbit Bot', 'Progress Status': 'Finished' } },
  );
  const starter = { demographics: [], robotHistory: [{ studentId: 'A', programme: 'AIKIRO Lv1', robot: 'Robot Dancer', status: 'Unfinished' }] };
  let edits = {};
  const store = {
    async read() { return { libraries: lib, edits: structuredClone(edits) }; },
    async update(key, value, version) {
      if ((edits[key]?.version || 0) !== version) throw new WorkspaceConflictError();
      edits[key] = { value: structuredClone(value), version: version + 1 };
      return { key, version: version + 1 };
    },
  };
  const router = createSheetsWorkspaceRouter({ store, readSpreadsheet: async () => data, readStarter: async () => starter,
    now: () => new Date('2026-01-03T02:05:00Z') });
  async function confirm(studentId, programme, version) {
    let response;
    await router.handle({ method: 'POST', authenticatedUser: { email: 'editor@example.test' } }, {},
      new URL('/workspace/robot-pathway', 'http://example.test'),
      async () => ({ studentId, programme, expected_version: version }),
      (_, status, value) => { response = { status, value }; });
    return response;
  }
  await assert.rejects(confirm('A', 'ROBOKIT Lv1', 0), /does not match/);
  await assert.rejects(confirm('missing', 'ROBOKIT Lv1', 0), /active Robot student/);
  assert.equal((await confirm('A', 'AIKIRO Lv1', 0)).value.version, 0);
  assert.equal((await router.bootstrap()).robotProgress.find((row) => row.studentId === 'A').Status, 'Done');
  assert.equal((await confirm('A', 'AIKIRO Lv1 additional', 0)).value.version, 1);
  await assert.rejects(confirm('C', 'ROBOKIT Lv3', 0), WorkspaceConflictError);
  assert.equal((await confirm('C', 'ROBOKIT Lv3', 1)).value.version, 2);
  assert.equal((await confirm('D', 'ROBOKIT Lv1', 2)).value.version, 3);
  const result = await router.bootstrap();
  for (const [id, programme, robot] of [
    ['A', 'AIKIRO Lv1 additional', 'Robot Bird'], ['C', 'ROBOKIT Lv3', 'TornadoBot'], ['D', 'ROBOKIT Lv1', 'RabbitBot'],
  ]) {
    assert.equal(result.robotStudents.find((student) => student.studentId === id).program, programme);
    assert.equal(result.robotProgress.find((row) => row.studentId === id && row.Robot === robot).Status, 'Done');
  }
  const record = edits['student-pathways'].value.find((row) => row.studentId === 'A');
  assert.equal(record.trackerOverride, true);
  assert.deepEqual(record.history, [{ programme: 'AIKIRO Lv1', endedOn: '2026-01-03' }]);
  assert.equal(record.startedAfter, '10:05');
  assert.equal((await confirm('A', 'AIKIRO Lv1 additional', 3)).value.version, 3);
});

test('automatic coding advancement uses identifiable earlier lessons but not generic course labels', () => {
  const lib = structuredClone(libraries);
  lib.curriculum = [
    { 'Program name': 'CS1', Level: 1 }, { 'Program name': 'CS2', Level: 2 },
    { 'Program name': 'CS3', Level: 1 },
  ];
  const data = structuredClone(sheetData);
  data.students.push({ values: { 'Student ID': 'C', Name: 'Student C', 'Course type': 'CodeCombat', 'Paid Status': 'Paid' } });
  data.progressLogs[1].rows.push({ values: { 'Student ID': 'C', Date: '2026-01-02', 'Course Type': 'CodeCombat', 'Ending Level': 2 } });
  const record = { courseType: 'Coding', studentId: 'C', programme: 'CS2', startedOn: '2026-01-03',
    startedAfter: '10:00', autoPromoted: true, history: [{ programme: 'CS1', endedOn: '2026-01-03' }] };
  const edits = { 'student-pathways': { value: [record], version: 1 } };
  const { planUpgrades } = require('./pathway-auto-upgrade');
  assert.deepEqual(planUpgrades(buildWorkspace(lib, edits, data), lib, [record]), []);
  data.progressLogs[1].rows[0].values['Course Type'] = 'CodeCombat Lv2';
  const upgrades = planUpgrades(buildWorkspace(lib, edits, data), lib, [record]);
  assert.equal(upgrades.length, 1);
  assert.equal(upgrades[0].programme, 'CS3');
});

test('marks progress unknown when no Sheet lesson confirms it', () => {
  const noLessons = structuredClone(sheetData);
  noLessons.progressLogs[0].rows = [];
  const result = buildWorkspace(libraries, { 'student-pathways': { value: [path], version: 1 } }, noLessons);
  assert.equal(result.robotProgress[0].Status, 'Unknown');
});

test('starter tabs provide current programme and robots; lesson logs override starter status', () => {
  const starter = { demographics: [], robotHistory: [
    { studentId: 'A', programme: 'AIKIRO Lv1', robot: 'Robot Dancer', status: 'Unfinished' },
    { studentId: 'A', programme: 'AIKIRO Lv1', robot: 'Extra Robot', status: 'Finished' },
    { studentId: 'A', programme: 'AIKIRO Lv1', robot: 'Unknown Robot', status: 'Unexpected' },
  ] };
  const result = buildWorkspace(libraries, {}, sheetData, starter);
  assert.equal(result.robotStudents[0].program, 'AIKIRO Lv1');
  assert.deepEqual(result.robotProgress.map((row) => [row.Robot, row.Status]), [
    ['Robot Dancer', 'Done'], ['Extra Robot', 'Done'], ['Unknown Robot', 'Unknown'],
  ]);
  assert.match(result.robotProgress[2].starterStatusIssue, /Unrecognized/);
  assert.equal(result.starterProgressSource, true);
});

test('students with no or multiple starter programmes remain unassigned', () => {
  const starter = { demographics: [], robotHistory: [
    { studentId: 'A', programme: 'AIKIRO Lv1', robot: 'Robot Dancer', status: 'Finished' },
    { studentId: 'A', programme: 'AIKIRO Lv2', robot: 'Other Robot', status: 'Finished' },
  ] };
  const multi = buildWorkspace(libraries, { 'student-pathways': { value: [path], version: 1 } }, sheetData, starter);
  assert.equal(multi.robotStudents[0].program, 'Not assigned');
  assert.match(multi.robotStudents[0].starterProgrammeIssue, /Multiple/);
  assert.equal(multi.robotProgress.length, 0);
  const empty = buildWorkspace(libraries, { 'student-pathways': { value: [path], version: 1 } }, sheetData, { ...starter, robotHistory: [] });
  assert.equal(empty.robotStudents[0].program, 'Not assigned');
  assert.equal(empty.robotProgress.length, 0);
});

test('duplicate starter robot names are flagged and do not receive ambiguous lesson updates', () => {
  const starter = { demographics: [], robotHistory: [
    { studentId: 'A', programme: 'AIKIRO Lv1', robot: 'Robot Dancer', status: 'Unfinished' },
    { studentId: 'A', programme: 'AIKIRO Lv1', robot: 'Dancer Bot', status: 'Unfinished' },
  ] };
  const result = buildWorkspace(libraries, {}, sheetData, starter);
  assert.deepEqual(result.robotProgress.map((row) => row.Status), ['Not started', 'Not started']);
  assert.ok(result.robotProgress.every((row) => /Multiple starter robots/.test(row.starterStatusIssue)));
  assert.equal(result.warnings.unmatchedRobots, 1);
});

test('automatically advances completed Robot and Coding pathways without losing history', async () => {
  const lib = structuredClone(libraries);
  lib.robots.push({ 'Programme Name': 'AIKIRO Lv1 additional', 'Programme ID': 'AIK1A', 'Robot name': 'Robot Bird', Sequence: 1, Level: 1 });
  lib.robots.push({ 'Programme Name': 'AIKIRO Lv2 original', 'Programme ID': 'AIK2', 'Robot name': 'Robot Cat', Sequence: 1, Level: 2 });
  lib.curriculum = [
    { 'Program name': 'CS1', Level: 1 }, { 'Program name': 'CS1', Level: 2 },
    { 'Program name': 'CS2', Level: 1 }, { 'Program name': 'CS3', Level: 1 },
  ];
  const data = structuredClone(sheetData);
  data.students.push({ values: { 'Student ID': 'C', Name: 'Student C', 'Course type': 'CodeCombat Lv1', 'Paid Status': 'Paid' } });
  data.progressLogs[1].rows.push({ values: { 'Student ID': 'C', Date: '2026-01-02', 'Start Time': '10:00', 'Ending Level': 2 } });
  const starter = { demographics: [], robotHistory: [{ studentId: 'A', programme: 'AIKIRO Lv1', robot: 'Robot Dancer', status: 'Finished' }] };
  let edits = {};
  const store = {
    async read() { return { libraries: lib, edits: structuredClone(edits) }; },
    async update(key, value, version) {
      if ((edits[key]?.version || 0) !== version) throw new WorkspaceConflictError();
      edits[key] = { value: structuredClone(value), version: version + 1 };
      return { key, version: version + 1 };
    },
  };
  let clock = new Date('2026-01-03T02:05:00Z');
  const router = createSheetsWorkspaceRouter({
    store, readSpreadsheet: async () => data, readStarter: async () => starter,
    now: () => clock,
  });
  assert.equal((await router.bootstrap()).pendingAutoUpgrades, 2);
  let response;
  await router.handle({ method: 'POST', authenticatedUser: { email: 'editor@example.test' } }, {},
    new URL('/workspace/auto-upgrade', 'http://example.test'), async () => ({}),
    (_, status, value) => { response = { status, value }; });
  assert.deepEqual(response, { status: 200, value: { upgraded: 2 } });
  let workspace = await router.bootstrap();
  assert.equal(workspace.pendingAutoUpgrades, 0);
  assert.equal(workspace.robotStudents[0].program, 'AIKIRO Lv1 additional');
  assert.equal(workspace.robotProgress[0].Status, 'Not started');
  assert.equal(workspace.codingStudents[0].course, 'CS2');
  const records = edits['student-pathways'].value;
  assert.deepEqual(records.find((item) => item.courseType === 'Robot').history[0].completedRobots,
    [{ robot: 'Robot Dancer', status: 'Done' }]);
  assert.equal(records.find((item) => item.courseType === 'Coding').history[0].completedLevel, 2);
  await router.handle({ method: 'POST', authenticatedUser: { email: 'editor@example.test' } }, {},
    new URL('/workspace/auto-upgrade', 'http://example.test'), async () => ({}),
    (_, status, value) => { response = { status, value }; });
  assert.deepEqual(response, { status: 200, value: { upgraded: 0 } });
  assert.equal(edits['student-pathways'].version, 1);
  data.progressLogs[0].rows.push({ values: { 'Student ID': 'A', Date: '2026-01-03', 'Start Time': '10:30', 'Robot Name': 'Robot Bird', 'Progress Status': 'Finished' } });
  data.progressLogs[1].rows.push({ values: { 'Student ID': 'C', Date: '2026-01-03', 'Start Time': '10:30', 'Ending Level': 1 } });
  workspace = await router.bootstrap();
  assert.equal(workspace.robotProgress[0].Status, 'Done');
  assert.equal(workspace.codingStudents[0].sourceRow["Today's Finished Level"], 1);
  assert.equal(workspace.pendingAutoUpgrades, 2);
  clock = new Date('2026-01-03T03:00:00Z');
  await router.handle({ method: 'POST', authenticatedUser: { email: 'editor@example.test' } }, {},
    new URL('/workspace/auto-upgrade', 'http://example.test'), async () => ({}),
    (_, status, value) => { response = { status, value }; });
  assert.equal(response.value.upgraded, 2);
  workspace = await router.bootstrap();
  assert.equal(workspace.robotStudents[0].program, 'AIKIRO Lv2 original');
  assert.equal(workspace.codingStudents[0].course, 'CS3');
  assert.equal(workspace.pendingAutoUpgrades, 0);
  assert.deepEqual(edits['student-pathways'].value.find((item) => item.courseType === 'Robot').history.map((item) => item.programme),
    ['AIKIRO Lv1', 'AIKIRO Lv1 additional']);
});

test('does not upgrade incomplete or ambiguous robot pathways', () => {
  const lib = structuredClone(libraries);
  lib.robots.push({ 'Programme Name': 'AIKIRO Lv1 additional', 'Robot name': 'Robot Bird' });
  const { planUpgrades } = require('./pathway-auto-upgrade');
  const starter = { demographics: [], robotHistory: [{ studentId: 'A', programme: 'AIKIRO Lv1', robot: 'Robot Dancer', status: 'Unfinished' }] };
  const source = structuredClone(sheetData);
  source.progressLogs[0].rows = [];
  assert.deepEqual(planUpgrades(buildWorkspace(lib, {}, source, starter), lib, []), []);
  starter.robotHistory.push({ studentId: 'A', programme: 'AIKIRO Lv2', robot: 'Other', status: 'Finished' });
  assert.deepEqual(planUpgrades(buildWorkspace(lib, {}, source, starter), lib, []), []);
});

test('ROBOKIT exams are reminded and gate level-ups until the matching lesson comment', async () => {
  const lib = structuredClone(libraries);
  lib.robots = [
    { 'Programme Name': 'ROBOKIT Lv1', 'Robot name': 'RabbitBot' },
    { 'Programme Name': 'ROBOKIT Lv2', 'Robot name': 'BirdBot' },
  ];
  const data = structuredClone(sheetData);
  data.students[0].values['Course type'] = 'ROBOKIT';
  data.progressLogs[0].rows = [];
  const starter = { demographics: [], robotHistory: [{ studentId: 'A', programme: 'ROBOKIT Lv1', robot: 'RabbitBot', status: 'Finished' }] };
  let edits = {};
  const store = {
    async read() { return { libraries: lib, edits: structuredClone(edits) }; },
    async update(key, value, version) {
      if ((edits[key]?.version || 0) !== version) throw new WorkspaceConflictError();
      edits[key] = { value: structuredClone(value), version: version + 1 };
      return { key, version: version + 1 };
    },
  };
  const router = createSheetsWorkspaceRouter({ store, readSpreadsheet: async () => data, readStarter: async () => starter,
    now: () => new Date('2026-01-03T02:05:00Z') });
  async function changePathway(programme) {
    let response;
    await router.handle({ method: 'POST', authenticatedUser: { email: 'editor@example.test' } }, {},
      new URL('/workspace/robot-pathway', 'http://example.test'),
      async () => ({ studentId: 'A', programme, expected_version: edits['student-pathways']?.version || 0 }),
      (_, status, value) => { response = { status, value }; });
    return response;
  }
  let workspace = await router.bootstrap();
  assert.deepEqual(workspace.robotExamReminders, [{ studentId: 'A', name: 'Student A', programme: 'ROBOKIT Lv1', level: 1 }]);
  assert.equal(workspace.pendingAutoUpgrades, 0);
  await assert.rejects(changePathway('ROBOKIT Lv2'), /record.*完成 level 1 考試/);

  const exam = { 'Student ID': 'A', Date: '2026-01-02', 'Course Type': 'ROBOKIT', Comment: '' };
  data.progressLogs[0].rows.push({ values: exam });
  for (const comment of ['完成 level 2 考試', '未完成 level 1 考試', '下週完成 level 1 考試', '完成 level 1 考試，但不合格']) {
    exam.Comment = comment;
    workspace = await router.bootstrap();
    assert.equal(workspace.robotExamReminders.length, 1, comment);
    assert.equal(workspace.pendingAutoUpgrades, 0, comment);
  }
  exam.Comment = '今天表現不錯，完成 level 1 考試';
  exam.Date = '2026-01-04';
  assert.equal((await router.bootstrap()).pendingAutoUpgrades, 0);
  exam.Date = '2026-01-02';
  exam['Course Type'] = 'AIKIRO';
  assert.equal((await router.bootstrap()).pendingAutoUpgrades, 0);
  exam['Course Type'] = 'ROBOKIT';
  exam.Date = '2026-01-03';
  exam['Start Time'] = '11:00';
  assert.equal((await router.bootstrap()).pendingAutoUpgrades, 0);
  exam.Date = '2026-01-02';
  workspace = await router.bootstrap();
  assert.deepEqual(workspace.robotExamReminders, []);
  assert.equal(workspace.pendingAutoUpgrades, 1);

  starter.robotHistory[0].status = 'Unfinished';
  assert.equal((await router.bootstrap()).pendingAutoUpgrades, 0);
  await assert.rejects(changePathway('ROBOKIT Lv2'), /Finish all robots/);
  starter.robotHistory[0].status = 'Finished';
  let response;
  await router.handle({ method: 'POST', authenticatedUser: { email: 'editor@example.test' } }, {},
    new URL('/workspace/auto-upgrade', 'http://example.test'), async () => ({}),
    (_, status, value) => { response = { status, value }; });
  assert.deepEqual(response, { status: 200, value: { upgraded: 1 } });
  assert.equal((await router.bootstrap()).robotStudents[0].program, 'ROBOKIT Lv2');
});

test('ROBOKIT exam reminders work at the final level and ignore exams from an earlier attempt', async () => {
  const lib = structuredClone(libraries);
  lib.robots = [{ 'Programme Name': 'ROBOKIT Lv1', 'Robot name': 'RabbitBot' }];
  const data = structuredClone(sheetData);
  data.students[0].values['Course type'] = 'ROBOKIT';
  data.progressLogs[0].rows = [
    { values: { 'Student ID': 'A', Date: '2026-01-01', Comment: '完成 level 1 考試' } },
    { values: { 'Student ID': 'A', Date: '2026-01-03', 'Start Time': '11:00', 'Robot Name': 'RabbitBot', 'Progress Status': 'Finished' } },
  ];
  const record = { courseType: 'Robot', studentId: 'A', programme: 'ROBOKIT Lv1', startedOn: '2026-01-02',
    startedAfter: '10:00', trackerOverride: true, history: [{ programme: 'ROBOKIT Lv1', endedOn: '2026-01-02' }] };
  const edits = { 'student-pathways': { value: [record], version: 1 } };
  const store = { async read() { return { libraries: lib, edits }; } };
  const router = createSheetsWorkspaceRouter({ store, readSpreadsheet: async () => data,
    readStarter: async () => ({ demographics: [], robotHistory: [] }), now: () => new Date('2026-01-04T02:00:00Z') });
  assert.equal((await router.bootstrap()).robotExamReminders.length, 1);
  data.progressLogs[0].rows.push({ values: { 'Student ID': 'A', Date: '2026-01-03', Comment: '完成 level 1 考試' } });
  assert.equal((await router.bootstrap()).robotExamReminders.length, 0);
});

test('shared pathway edits cannot advance ROBOKIT before its exam', async () => {
  const lib = structuredClone(libraries);
  lib.robots = [
    { 'Programme Name': 'ROBOKIT Lv1', 'Robot name': 'RabbitBot' },
    { 'Programme Name': 'ROBOKIT Lv2', 'Robot name': 'BirdBot' },
  ];
  const data = structuredClone(sheetData);
  data.students[0].values['Course type'] = 'ROBOKIT';
  data.progressLogs[0].rows = [{ values: { 'Student ID': 'A', Date: '2026-01-02', 'Robot Name': 'RabbitBot', 'Progress Status': 'Finished' } }];
  const current = { ...path, programme: 'ROBOKIT Lv1' };
  let edits = { 'student-pathways': { value: [current], version: 1 } };
  const store = {
    async read() { return { libraries: lib, edits: structuredClone(edits) }; },
    async update(key, value, version) {
      if (edits[key].version !== version) throw new WorkspaceConflictError();
      edits[key] = { value, version: version + 1 };
      return { key, version: version + 1 };
    },
  };
  const router = createSheetsWorkspaceRouter({ store, readSpreadsheet: async () => data, now: () => new Date('2026-01-03T02:05:00Z') });
  const next = { ...current, programme: 'ROBOKIT Lv2', startedOn: '2026-01-03',
    history: [{ programme: 'ROBOKIT Lv1', endedOn: '2026-01-03' }] };
  async function save() {
    let response;
    await router.handle({ method: 'PUT', authenticatedUser: { email: 'editor@example.test' } }, {},
      new URL('/workspace/edits/student-pathways', 'http://example.test'),
      async () => ({ value: [next], expected_version: 1 }), (_, status, value) => { response = { status, value }; });
    return response;
  }
  await assert.rejects(save(), /完成 level 1 考試/);
  data.progressLogs[0].rows[0].values.Comment = '完成 level 1 考試';
  assert.equal((await save()).status, 200);
});

test('does not upgrade to an invalid robot pathway', () => {
  const lib = structuredClone(libraries);
  lib.robots.push({ 'Programme Name': 'AIKIRO Lv1 additional', 'Robot name': '' });
  const { planUpgrades } = require('./pathway-auto-upgrade');
  const starter = { demographics: [], robotHistory: [{ studentId: 'A', programme: 'AIKIRO Lv1', robot: 'Robot Dancer', status: 'Finished' }] };
  assert.deepEqual(planUpgrades(buildWorkspace(lib, {}, sheetData, starter), lib, []), []);
});

test('does not use a different coding programme to complete a pathway', () => {
  const lib = structuredClone(libraries);
  lib.curriculum = [{ 'Program name': 'CS1', Level: 2 }, { 'Program name': 'CS2', Level: 1 }];
  const data = structuredClone(sheetData);
  data.students.push({ values: { 'Student ID': 'C', Name: 'Student C', 'Course type': 'CodeCombat Lv1', 'Paid Status': 'Paid' } });
  data.progressLogs[1].rows.push({ values: { 'Student ID': 'C', Date: '2026-01-02', 'Course Type': 'CodeMonkey P1', 'Ending Level': 100 } });
  const { planUpgrades } = require('./pathway-auto-upgrade');
  assert.deepEqual(planUpgrades(buildWorkspace(lib, {}, data), lib, []), []);
});

test('persists shared edits, inventory and borrowing returns', async () => {
  const { call, router } = fixture();
  assert.equal((await call('PUT', '/workspace/edits/daily-lesson-drafts', { expected_version: 0, value: [{ note: 'test' }] })).status, 200);
  assert.equal((await call('PATCH', '/centre-inventory/INV-C1', { 'Total center qty': 3 })).value['Total center qty'], 3);
  const created = await call('POST', '/borrowings', {
    borrower: 'Student A', item: 'Wheel', sourceRow: { Kit: 'AIKIRO', Quantity: '1', 'Borrowed on': '2026-01-01' },
  });
  assert.equal(created.status, 201);
  const returned = await call('POST', `/borrowings/${created.value.borrowing_id}/return`, { returned_on: '2026-01-05' });
  assert.equal(returned.value.sourceRow['Returned on'], '2026-01-05');
  const workspace = await router.bootstrap();
  assert.equal(workspace.inventory[0]['Total center qty'], 3);
  assert.equal(workspace.borrowings[0].status, 'Returned');
  assert.equal(workspace.sharedEdits['daily-lesson-drafts'].value[0].note, 'test');
});

test('rejects invalid borrowing and stale workspace edits', async () => {
  const { call } = fixture();
  await assert.rejects(call('POST', '/borrowings', { borrower: 'Student A', item: 'Wheel', sourceRow: { Kit: 'AIKIRO', Quantity: '0' } }), /positive quantity/);
  await assert.rejects(call('PUT', '/workspace/edits/student-pathways', { expected_version: 0, value: [path] }), WorkspaceConflictError);
});

test('uses student IDs to disambiguate borrowers and rejects invalid identities', async () => {
  const source = structuredClone(sheetData);
  source.students.push({ values: { 'Student ID': 'C', Name: 'Student A', 'Course type': 'AIKIRO', 'Paid Status': 'Paid' } });
  const { call } = fixture(source);
  const borrowing = { borrower: 'Student A', item: 'Wheel', sourceRow: { Kit: 'AIKIRO', Quantity: '1', 'Borrowed on': '2026-01-01' } };
  const created = await call('POST', '/borrowings', { ...borrowing, studentId: ' c ' });
  assert.equal(created.value.studentId, 'C');
  await assert.rejects(call('POST', '/borrowings', borrowing), /Select one student/);
  await assert.rejects(call('POST', '/borrowings', { ...borrowing, studentId: 'missing' }), /Select one student/);
  await assert.rejects(call('POST', '/borrowings', { ...borrowing, studentId: '' }), /Select one student/);
});

test('preserves accepted robot reviews and lets later lessons take precedence', () => {
  const review = { studentId: 'A', programme: 'AIKIRO Lv1', robot: 'Robot Dancer', status: 'In progress',
    reviewedOn: '2026-01-03', acceptedAt: '2026-01-03T01:00:00Z' };
  const edits = { 'student-pathways': { value: [path], version: 1 }, 'robot-progress-reviews': { value: [review], version: 1 } };
  assert.equal(buildWorkspace(libraries, edits, sheetData).robotProgress[0].Status, 'In progress');
  const later = structuredClone(sheetData);
  later.progressLogs[0].rows[0].values.Date = '2026-01-04';
  assert.equal(buildWorkspace(libraries, edits, later).robotProgress[0].Status, 'Done');
});

test('does not apply an old review to a restarted pathway', () => {
  const review = { studentId: 'A', programme: 'AIKIRO Lv1', robot: 'Robot Dancer', status: 'Done',
    reviewedOn: '2026-01-03', acceptedAt: '2026-01-03T01:00:00Z' };
  const edits = { 'student-pathways': { value: [{ ...path, startedOn: '2026-01-04' }], version: 1 },
    'robot-progress-reviews': { value: [review], version: 1 } };
  const result = buildWorkspace(libraries, edits, sheetData);
  assert.equal(result.robotProgress[0].Status, 'Not started');
  assert.deepEqual(result.robotProgressReviews, []);
});

test('James review stores an accepted result in Sheets workspace', async () => {
  const { router } = fixture();
  const james = createJamesRouter({ storage: router.jamesStorage, jwtSecret: 'a'.repeat(32) });
  let response;
  const send = (_, status, value) => { response = { status, value }; };
  const request = { method: 'POST', headers: {}, authenticatedUser: { email: 'editor@example.test' } };
  await james.handle(request, {}, new URL('/robot-progress/preview', 'http://example.test'),
    async () => ({ student_id: 'A', robot_name: 'Robot Dancer', status: 'In progress' }), send);
  assert.equal(response.value.accepted, true);
  const token = response.value.approval_token;
  await james.handle(request, {}, new URL('/robot-progress/accept', 'http://example.test'),
    async () => ({ approval_token: token }), send);
  assert.equal(response.value.accepted, true);
  const workspace = await router.bootstrap();
  assert.equal(workspace.robotProgress[0].Status, 'In progress');
});
