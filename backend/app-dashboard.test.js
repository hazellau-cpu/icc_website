const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const pathways = require('../local-pathways');
const robokitExtraComponents = require('../robokit-extra-components');

function dashboard({ remote = false, fetch: fetchImpl } = {}) {
  const nodes = new Map();
  function node(selector) {
    if (!nodes.has(selector)) nodes.set(selector, {
      innerHTML: '', textContent: '', hidden: false, dataset: {}, listeners: {},
      addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
      querySelector: () => null, querySelectorAll: () => [],
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    });
    return nodes.get(selector);
  }
  const storage = () => {
    const data = new Map();
    return { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: (key) => data.delete(key) };
  };
  const window = {
    location: remote ? { hostname: 'dashboard.example.test', origin: 'https://dashboard.example.test' } : { hostname: 'localhost', origin: 'http://localhost' },
    addEventListener() {}, setTimeout() {}, innerWidth: 1200, ICCLocalPathways: pathways,
    ICCRobokitExtraComponents: robokitExtraComponents,
    ...(remote ? { ICC_AUTH_MODE: 'iap', ICC_API_BASE_URL: '/api', ICC_LIVE_SHEETS: true } : {}),
  };
  const document = { querySelector: node, querySelectorAll: () => [], addEventListener() {} };
  const context = vm.createContext({ window, document, localStorage: storage(), sessionStorage: storage(), crypto: webcrypto, console, URL, URLSearchParams, Intl, Date, AbortController, FormData: class { constructor(form) { return form.entries; } }, fetch: fetchImpl, clearTimeout() {}, setTimeout() {} });
  const source = fs.readFileSync(require.resolve('../app.js'), 'utf8').split('const workspaceData =')[0];
  vm.runInContext(source, context);
  return { run: (code) => vm.runInContext(code, context), content: node('#content'), node };
}

test('student matching uses course and IDs and refuses ambiguous legacy names', () => {
  const app = dashboard();
  app.run(`
    state.robotStudents = [{name:'Sam',studentId:'R1'}, {name:'Sam',studentId:'R2'}, {name:'Legacy'}];
    state.codingStudents = [{name:'Sam',studentId:'R1'}];
  `);
  assert.equal(app.run(`resolveStudentRecord({studentId:'r2', name:'Sam'}, 'Robot').studentId`), 'R2');
  assert.equal(app.run(`resolveStudentRecord({name:'Sam'}, 'Robot')`), null);
  assert.equal(app.run(`resolveStudentRecord({studentId:'missing',name:'Sam'}, 'Robot')`), null);
  assert.equal(app.run(`resolveStudentRecord({name:'Legacy'}, 'Robot').name`), 'Legacy');
  assert.equal(app.run(`studentRecordMatches({studentId:'R1',courseType:'Coding'},state.robotStudents[0])`), false);
  assert.equal(app.run(`studentRecordMatches({studentId:'R1',courseType:'Coding'},state.codingStudents[0])`), true);
  app.run(`state.robotStudents.push({name:'Other',studentId:'R2'})`);
  assert.equal(app.run(`resolveStudentRecord({studentId:'R2'}, 'Robot')`), null);
});

test('ROBOKIT borrowing offers the full catalog while other kits keep checklist filtering', () => {
  const app = dashboard();
  app.run(`
    state.robotStudents = [
      {name:'Robo student',studentId:'R1',program:'ROBOKIT Lv1'},
      {name:'AIKIRO student',studentId:'A1',program:'AIKIRO Lv1'}
    ];
    state.inventory = window.ICCRobokitExtraComponents.addToInventory([]);
    state.componentItems = [
      {studentId:'R1',student:'Robo student',item:'Checklist part'},
      {studentId:'A1',student:'AIKIRO student',item:'AIKIRO checklist part'}
    ];
    window.robokitChoices = borrowingComponentsFor(state.robotStudents[0]).map((row) => row.Component);
    window.aikiroChoices = borrowingComponentsFor(state.robotStudents[1]).map((row) => row.item);
  `);
  assert.equal(app.run('window.robokitChoices.length'), 27);
  assert.ok(app.run(`window.robokitChoices.includes('Support 40mm')`));
  assert.deepEqual(Array.from(app.run('window.aikiroChoices')), ['AIKIRO checklist part']);
});

test('borrowing search filters components and requires a fresh selection for each student', async () => {
  const app = dashboard();
  app.run(`
    state.robotStudents = [
      {name:'Robo student',studentId:'R1',program:'ROBOKIT Lv1'},
      {name:'Other student',studentId:'R2',program:'ROBOKIT Lv1'}
    ];
    state.inventory = window.ICCRobokitExtraComponents.addToInventory([]);
  `);
  const student = app.node('#borrowStudent');
  const search = app.node('#borrowSearch');
  const list = app.node('#borrowComponentList');
  student.value = JSON.stringify({ studentId: 'R1' });
  search.value = '';
  app.run(`openBorrowingForm('')`);
  assert.match(list.innerHTML, /type="radio" name="component"/);
  assert.doesNotMatch(list.innerHTML, / checked/);
  search.value = 'SUPPORT 40';
  search.oninput();
  assert.match(list.innerHTML, /Support 40mm/);
  assert.doesNotMatch(list.innerHTML, /Support 35mm/);
  list.onchange({ target: { name: 'component', value: 'Support 40mm' } });
  search.oninput();
  assert.match(list.innerHTML, /value="Support 40mm" required checked/);
  search.value = 'no such part';
  search.oninput();
  assert.match(list.innerHTML, /No matching components/);
  const notice = { hidden: true, textContent: '' };
  await app.node('#recordForm').onsubmit({ preventDefault() {}, target: {
    entries: [['component', ''], ['quantity', '1']],
    querySelector: () => notice,
  } });
  assert.match(notice.textContent, /Select a valid student and component/);
  student.value = JSON.stringify({ studentId: 'R2' });
  student.onchange();
  assert.equal(search.value, '');
  assert.doesNotMatch(list.innerHTML, / checked/);
  list.onchange({ target: { name: 'component', value: 'Support 40mm' } });
  app.run(`
    services = { BorrowingService: {
      async createBorrowingLog(record) { window.borrowingSaved = record; },
      getBorrowingLogs() { return [window.borrowingSaved]; }
    } };
    showOperation = () => {};
  `);
  const submitButton = { disabled: false };
  await app.node('#recordForm').onsubmit({ preventDefault() {}, target: {
    entries: [['component', 'Support 40mm'], ['quantity', '2']],
    querySelector: (selector) => selector === 'button[type="submit"]' ? submitButton : notice,
  } });
  assert.equal(app.run('window.borrowingSaved.studentId'), 'R2');
  assert.equal(app.run('window.borrowingSaved.item'), 'Support 40mm');
  assert.equal(app.run(`window.borrowingSaved.sourceRow.Quantity`), '2');
});

test('today rows, links and edits preserve student and course identities', () => {
  const app = dashboard();
  app.run(`
    state.robotStudents = [{name:'Sam',studentId:'R1',program:'AIKIRO Lv1',sourceRow:{}}, {name:'Sam',studentId:'R2',program:'AIKIRO Lv1',sourceRow:{}}];
    state.codingStudents = [{name:'Sam',studentId:'C1',course:'CS1',sourceRow:{}}];
    state.mathStudents = [{name:'Sam',studentId:'M1',course:'Math',sourceRow:{}}];
    state.robotLessons = [
      {'Lesson time':today(),'Student name':'Sam',sourceRow:{'Student ID':'R1'}},
      {'Lesson time':today(),'Student name':'Sam',sourceRow:{'Student ID':'R2'}},
      {'Lesson time':today(),'Student name':'Sam',sourceRow:{}}
    ];
    state.codingLessons = [{'Lesson time':today(),'Student (Coding)':'Sam',sourceRow:{'Student ID':'C1'}}];
    state.mathLessons = [{'Lesson time':today(),'Student (Math)':'Sam',sourceRow:{'Student ID':'M1'}}];
    renderTodaysStudents();
  `);
  assert.equal(app.run('renderedTodayRows.length'), 4);
  assert.match(app.content.innerHTML, /1 scheduled lesson omitted/);
  assert.match(app.content.innerHTML, /data-student-course="Math" data-student-id="M1"/);
  app.run(`
    renderStudentProfile = () => { window.opened = selectedRobotStudent()?.studentId; };
    renderCodingProfile = (student) => { window.opened = student.studentId; };
    renderMathProfile = (student) => { window.opened = student.studentId; };
  `);
  const click = app.content.listeners.click[0];
  click({ target: { closest: () => ({ dataset: { studentId: 'R2', studentCourse: 'Robot' } }) } });
  assert.equal(app.run('window.opened'), 'R2');
  click({ target: { closest: () => ({ dataset: { studentId: 'M1', studentCourse: 'Math' } }) } });
  assert.equal(app.run('window.opened'), 'M1');
  const change = app.content.listeners.change[0];
  change({ target: { dataset: { todayRow: '3', studentId: 'M1', studentCourse: 'Math' }, value: 'Math note',
    matches: (selector) => selector === '[data-lesson-notes]' } });
  assert.equal(app.run('state.mathLessons[0].Remarks'), 'Math note');
  assert.equal(app.run('state.codingLessons[0].Remarks'), undefined);
  assert.equal(app.run('state.dailyLessonDrafts[0].studentId'), 'M1');
});

test('robot regeneration preserves records belonging to another same-named student', () => {
  const app = dashboard();
  app.run(`
    state.robotStudents = [{name:'Sam',studentId:'R1',program:'AIKIRO Lv1',sourceRow:{}}, {name:'Sam',studentId:'R2',program:'AIKIRO Lv1',sourceRow:{}}];
    state.robotProgress = [{Student:'Sam',studentId:'R1',Robot:'One'}, {Student:'Sam',studentId:'R2',Robot:'Two'}, {Student:'Sam',Robot:'Legacy'}];
    state.componentItems = [{student:'Sam',studentId:'R1',item:'One'}, {student:'Sam',studentId:'R2',item:'Two'}];
    replaceStudentProgramme(state.robotStudents[0], 'AIKIRO Lv1');
  `);
  assert.equal(app.run(`state.robotProgress.some((row) => row.Robot === 'Two')`), true);
  assert.equal(app.run(`state.robotProgress.some((row) => row.Robot === 'Legacy')`), true);
  assert.equal(app.run(`state.componentItems.some((row) => row.studentId === 'R2')`), true);
});

test('legacy drafts migrate only when the name is unambiguous in the course', () => {
  const app = dashboard();
  app.run(`
    state.robotStudents = [{name:'Alex',studentId:'R1',sourceRow:{}}];
    const row = {type:'Robot',name:'Alex',student:state.robotStudents[0]};
    state.dailyLessonDrafts = [{key:today()+'|Robot|Alex',courseType:'Robot',studentName:'Alex',quickNotes:'Legacy'}];
    window.before = findDailyLessonRecord(state.dailyLessonDrafts, row)?.quickNotes;
    saveDailyLessonDraft(row, {carryStatus:'Take Robot Home'});
    window.migrated = state.dailyLessonDrafts;
  `);
  assert.equal(app.run('window.before'), 'Legacy');
  assert.equal(app.run('window.migrated.length'), 1);
  assert.equal(app.run('window.migrated[0].quickNotes'), 'Legacy');
  assert.equal(app.run('window.migrated[0].studentId'), 'R1');
  app.run(`
    state.robotStudents.push({name:'Alex',studentId:'R2'});
    state.dailyLessonDrafts = [{key:today()+'|Robot|Alex',courseType:'Robot',studentName:'Alex',quickNotes:'Ambiguous'}];
  `);
  assert.equal(app.run(`findDailyLessonRecord(state.dailyLessonDrafts, {type:'Robot',name:'Alex',student:state.robotStudents[0]})`), null);
});

test('duplicate daily lesson keys do not share drafts or accept edits', () => {
  const app = dashboard();
  app.run(`
    state.mathStudents = [{name:'Alex',studentId:'M1',course:'Math',sourceRow:{}}];
    state.mathLessons = [
      {'Lesson time':today(),'Student (Math)':'Alex',Remarks:'First',studentId:'M1'},
      {'Lesson time':today(),'Student (Math)':'Alex',Remarks:'Second',studentId:'M1'}
    ];
    state.dailyLessonDrafts = [{key:today()+'|Math|M1',courseType:'Math',studentId:'M1',quickNotes:'Old draft'}];
    renderTodaysStudents();
  `);
  assert.match(app.content.innerHTML, /edits and finalization are disabled/);
  assert.equal(app.run('renderedTodayRows[0].notes'), 'First');
  assert.equal(app.run('renderedTodayRows[1].notes'), 'Second');
  assert.equal(app.run(`todayRowFromDataset({todayRow:'0',studentId:'M1',studentCourse:'Math'})`), null);
});

test('Save note adds multiple history entries for the selected student and lesson', async () => {
  const app = dashboard();
  app.run(`
    state.robotStudents = [{name:'Sam',studentId:'R1',program:'AIKIRO Lv1',sourceRow:{}}];
    state.codingStudents = [{name:'Sam',studentId:'C1',course:'CS1',sourceRow:{}}];
    state.mathStudents = [{name:'Sam',studentId:'M1',course:'Math',sourceRow:{}}];
    state.robotLessons = [{'Lesson time':today(),'Student name':'Sam',studentId:'R1'}];
    state.codingLessons = [{'Lesson time':today(),'Student (Coding)':'Sam',studentId:'C1'}];
    state.mathLessons = [{'Lesson time':today(),'Student (Math)':'Sam',studentId:'M1'}];
    renderTodaysStudents();
  `);
  assert.equal((app.content.innerHTML.match(/data-record-note/g) || []).length, 3);
  const dataset = { todayRow: '1', studentId: 'C1', studentCourse: 'Coding' };
  const input = { dataset, value: 'Practised loops' };
  await app.content.listeners.click[0]({ target: {
    dataset, matches: (selector) => selector === '[data-record-note]',
    closest: (selector) => selector === 'td' ? { querySelector: () => input } : null,
  } });
  assert.equal(app.run('state.codingLessons[0].Remarks'), 'Practised loops');
  assert.equal(app.run('state.robotLessons[0].Remarks'), undefined);
  assert.equal(app.run(`JSON.parse(localStorage.getItem('icc-daily-lesson-drafts'))[0].quickNotes`), 'Practised loops');
  assert.equal(app.run(`JSON.parse(localStorage.getItem('icc-daily-lesson-drafts'))[0].studentId`), 'C1');
  assert.match(app.run(`document.querySelector('#workspaceSaveStatus').textContent`), /Note recorded/);
  input.value = 'Practised functions';
  await app.content.listeners.click[0]({ target: {
    dataset, matches: (selector) => selector === '[data-record-note]',
    closest: (selector) => selector === 'td' ? { querySelector: () => input } : null,
  } });
  app.run(`state.dailyLessonDrafts = JSON.parse(localStorage.getItem('icc-daily-lesson-drafts'))`);
  assert.equal(app.run(`state.dailyLessonDrafts.filter((r) => r.kind === 'quick-note-entry').length`), 2);
  const history = app.run(`quickNoteHistoryMarkup(state.codingStudents[0], 'Coding')`);
  assert.match(history, /Practised loops/);
  assert.match(history, /Practised functions/);
  assert.doesNotMatch(app.run(`quickNoteHistoryMarkup(state.robotStudents[0], 'Robot')`), /Practised loops|Practised functions/);
  app.run(`
    state.dailyLessonFinalizations = [{key:dailyLessonKey(renderedTodayRows[1]), date:today(), studentId:'C1',
      studentName:'Sam', courseType:'Coding', quickNotes:'Practised functions', finalizedAt:new Date(Date.now() + 1000).toISOString()}];
  `);
  assert.equal((app.run(`quickNoteHistoryMarkup(state.codingStudents[0], 'Coding')`).match(/Practised functions/g) || []).length, 1);
  app.run(`state.dailyLessonFinalizations[0].finalizedAt = '2000-01-01T00:00:00.000Z'`);
  assert.equal((app.run(`quickNoteHistoryMarkup(state.codingStudents[0], 'Coding')`).match(/Practised functions/g) || []).length, 2);
  app.run(`renderCodingProfile(state.codingStudents[0])`);
  assert.match(app.content.innerHTML, /Practised loops/);
  assert.match(app.content.innerHTML, /Practised functions/);
});

test('Save note rejects a field belonging to a different student', async () => {
  const app = dashboard();
  app.run(`
    state.mathStudents = [{name:'Sam',studentId:'M1',course:'Math',sourceRow:{}}, {name:'Sam',studentId:'M2',course:'Math',sourceRow:{}}];
    state.mathLessons = [{'Lesson time':today(),'Student (Math)':'Sam',studentId:'M1'}, {'Lesson time':today(),'Student (Math)':'Sam',studentId:'M2'}];
    renderTodaysStudents();
  `);
  const button = { todayRow:'0',studentId:'M1',studentCourse:'Math' };
  const input = { dataset: { todayRow:'1',studentId:'M2',studentCourse:'Math' }, value:'Wrong student' };
  await app.content.listeners.click[0]({ target: {
    dataset: button, matches: (selector) => selector === '[data-record-note]',
    closest: () => ({ querySelector: () => input }),
  } });
  assert.equal(app.run('state.dailyLessonDrafts.length'), 0);
  assert.match(app.run(`document.querySelector('#workspaceSaveStatus').textContent`), /Could not save the note/);
});

test('Save note reports storage failures without adding a history entry', async () => {
  const app = dashboard();
  app.run(`
    state.mathStudents = [{name:'Sam',studentId:'M1',course:'Math',sourceRow:{}}];
    state.mathLessons = [{'Lesson time':today(),'Student (Math)':'Sam',studentId:'M1'}];
    renderTodaysStudents();
    localStorage.setItem = () => { throw new Error('Storage unavailable'); };
  `);
  assert.equal(await app.run(`recordTodayQuickNote(renderedTodayRows[0], 'Note')`), false);
  assert.equal(app.run(`state.dailyLessonDrafts.filter((r) => r.kind === 'quick-note-entry').length`), 0);
  assert.match(app.run(`document.querySelector('#workspaceSaveStatus').textContent`), /Could not record the note: Storage unavailable/);
});

test('concurrent note entries survive reloads while shared writes are pending', async () => {
  const requests = [];
  let releaseFirst;
  const firstRequest = new Promise((resolve) => { releaseFirst = resolve; });
  const app = dashboard({ remote: true, fetch: async (_url, options) => {
    requests.push(JSON.parse(options.body));
    if (requests.length === 1) await firstRequest;
    return { status: 200, ok: true, headers: { get: () => 'application/json' },
      json: async () => ({ version: requests.length }) };
  } });
  app.run(`
    sheetsWorkspaceMode = true;
    state.mathStudents = [{name:'Sam',studentId:'M1',course:'Math',sourceRow:{}}];
    state.mathLessons = [{'Lesson time':today(),'Student (Math)':'Sam',studentId:'M1'}];
    renderTodaysStudents();
  `);
  const first = app.run(`recordTodayQuickNote(renderedTodayRows[0], 'First')`);
  await Promise.resolve();
  app.run('refreshDailyLessonRecords()');
  assert.equal(app.run(`state.dailyLessonDrafts.filter((r) => r.kind === 'quick-note-entry').length`), 1);
  assert.doesNotMatch(app.run(`quickNoteHistoryMarkup(state.mathStudents[0], 'Math')`), /First/);
  const second = app.run(`recordTodayQuickNote(renderedTodayRows[0], 'Second')`);
  const history = {};
  app.content.querySelector = (selector) => selector === '[data-quick-note-history]' ? history : null;
  app.run(`selectStudent(state.mathStudents[0], 'Math')`);
  releaseFirst();
  assert.equal(await first, true);
  assert.equal(await second, true);
  assert.match(history.outerHTML, /First/);
  assert.match(history.outerHTML, /Second/);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].expected_version, 1);
  assert.equal(requests[1].value.filter((r) => r.kind === 'quick-note-entry').length, 2);
});

test('a failed shared note write blocks queued note snapshots until refresh', async () => {
  let requests = 0;
  const app = dashboard({ remote: true, fetch: async () => {
    requests += 1;
    return { status: 503, ok: false, headers: { get: () => 'application/json' },
      json: async () => ({ detail: 'Storage unavailable' }) };
  } });
  app.run(`
    sheetsWorkspaceMode = true;
    state.mathStudents = [{name:'Sam',studentId:'M1',course:'Math',sourceRow:{}}];
    state.mathLessons = [{'Lesson time':today(),'Student (Math)':'Sam',studentId:'M1'}];
    renderTodaysStudents();
  `);
  const first = app.run(`recordTodayQuickNote(renderedTodayRows[0], 'First')`);
  const second = app.run(`recordTodayQuickNote(renderedTodayRows[0], 'Second')`);
  assert.equal(await first, false);
  assert.equal(await second, false);
  assert.equal(requests, 1);
  assert.equal(app.run(`state.dailyLessonDrafts.filter((r) => r.kind === 'quick-note-entry').length`), 0);
  assert.match(app.run(`document.querySelector('#workspaceSaveStatus').textContent`), /Refresh before retrying/);
});

test('blank notes cannot create history entries', async () => {
  const app = dashboard();
  assert.equal(await app.run(`recordTodayQuickNote({}, '  ')`), false);
  assert.equal(app.run('state.dailyLessonDrafts.length'), 0);
});

test('exam reminders require a unique, nonempty ID', () => {
  const app = dashboard();
  app.run(`
    state.robotStudents = [{name:'Sam',studentId:'R1'}, {name:'Sam',studentId:'R2'}, {name:'Legacy'}];
    state.robotExamReminders = [{name:'Sam',studentId:'R2',programme:'P'}, {name:'Legacy',programme:'P'}];
    window.reminders = robotExamRemindersMarkup();
  `);
  assert.match(app.run('window.reminders'), /data-student-id="R2"/);
  assert.match(app.run('window.reminders'), /Legacy \(student ID needs review\)/);
});

test('robot profile distinguishes inferred completions from explicit completion', () => {
  const app = dashboard();
  app.run(`
    state.robotStudents = [{name:'Alex',studentId:'R1',program:'AIKIRO Lv1',sourceRow:{}}];
    state.robotProgress = [
      {Student:'Alex',studentId:'R1',Robot:'First',Status:'Done',inferredCompletion:{date:'2026-12-01',time:'10:00'}},
      {Student:'Alex',studentId:'R1',Robot:'Second',Status:'Done'}
    ];
    state.componentItems = [{student:'Alex',studentId:'R1',item:'Part'}];
    selectStudent(state.robotStudents[0], 'Robot');
    renderStudentProfile();
  `);
  assert.match(app.content.innerHTML, /Completed \(inferred from a later lesson on 2026-12-01 at 10:00; not explicitly recorded\)/);
  assert.match(app.content.innerHTML, /Second<\/strong><small>Completed<\/small>/);
});

test('carry status changes and unchanged confirmations are recorded for the correct student', async () => {
  const app = dashboard();
  app.run(`
    state.robotStudents = [{name:'Sam',studentId:'R1',program:'AIKIRO Lv1',sourceRow:{}}, {name:'Sam',studentId:'R2',program:'AIKIRO Lv1',sourceRow:{}}];
    state.robotLessons = [{'Lesson time':today(),'Student name':'Sam',studentId:'R2'}];
    renderTodaysStudents();
  `);
  assert.match(app.content.innerHTML, /Take Components Home \(No Robot\)/);
  const dataset = { todayRow: '0', studentId: 'R2', studentCourse: 'Robot' };
  await app.content.listeners.change[0]({ target: { dataset, value: 'Take Components Home (No Robot)',
    matches: (selector) => selector === '[data-carry-status-student]' } });
  await app.content.listeners.click[0]({ target: { dataset, matches: (selector) => selector === '[data-record-carry]' } });
  assert.equal(app.run('state.robotStudents[0].carryHistory'), undefined);
  assert.equal(app.run('state.robotStudents[1].carryHistory.length'), 2);
  assert.match(app.run('state.robotStudents[1].carryHistory[0].date'), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(app.run('state.robotStudents[1].carryHistory[0].recordedAt'), undefined);
  assert.equal(app.run('getCarryStatus(state.robotStudents[1])'), 'Take Components Home (No Robot)');
  assert.equal(app.run(`JSON.parse(localStorage.getItem('icc-robot-students'))[1].carryHistory.length`), 2);
  app.run(`
    window.merged = mergeSharedStudentEdits(
      [{name:'Sam',studentId:'R1'}, {name:'Sam',studentId:'R2'}], state.robotStudents);
  `);
  assert.equal(app.run('window.merged[1].carryHistory.length'), 2);
  assert.equal(app.run('getCarryStatus(window.merged[1])'), 'Take Components Home (No Robot)');
});

test('robot profiles show recorded carry choices and only the selected student’s borrowing history', async () => {
  const app = dashboard();
  app.run(`
    state.robotStudents = [{name:'Sam',studentId:'R1',program:'AIKIRO Lv1',sourceRow:{}}, {name:'Sam',studentId:'R2',program:'AIKIRO Lv1',sourceRow:{}}];
    state.componentItems = [{student:'Sam',studentId:'R1',item:'Part'}];
    state.robotProgress = [{Student:'Sam',studentId:'R1',Robot:'One',Status:'Done'}];
    state.borrowings = [
      {studentId:'R1',borrower:'Sam',item:'Wheel',quantity:2,status:'Returned',sourceRow:{'Borrowed on':'2026-12-31','Returned on':'2027-01-02'}},
      {studentId:'R2',borrower:'Sam',item:'Other student item',status:'Still borrowing'},
      {borrower:'Sam',item:'Ambiguous item',status:'Still borrowing'}
    ];
  `);
  await app.run(`recordCarryStatus(state.robotStudents[0], 'Take Components Home (No Robot)')`);
  app.run(`
    selectStudent(state.robotStudents[0], 'Robot');
    renderStudentProfile();
  `);
  assert.match(app.content.innerHTML, /Carry status history/);
  assert.match(app.content.innerHTML, /Take Components Home \(No Robot\)/);
  assert.match(app.content.innerHTML, /Borrowing history/);
  assert.match(app.content.innerHTML, /Wheel/);
  assert.match(app.content.innerHTML, /2027-01-02/);
  assert.doesNotMatch(app.content.innerHTML, /Other student item|Ambiguous item/);
  assert.match(app.content.innerHTML, /data-action="record-profile-carry"/);
  assert.doesNotMatch(app.content.innerHTML, /data-action="record-dated-carry"/);
  await app.run(`handleAction('record-profile-carry')`);
  assert.equal(app.run('state.robotStudents[0].carryHistory.length'), 2);
});

test('carry history displays visit dates only, including legacy timestamp records', () => {
  const app = dashboard();
  assert.equal(app.run(`carryRecordDate({visitDate:'2026-12-31',recordedAt:'2027-01-01T02:33:00.000Z'})`), '2026-12-31');
  assert.equal(app.run(`carryRecordDate({recordedAt:'2027-01-01T02:33:00.000Z'})`), '1 Jan 2027');
});

test('saving the active roster retains carry records for inactive and ambiguous students', () => {
  const app = dashboard();
  app.run(`
    const saved = [
      {name:'Active',studentId:'A',carryHistory:[{status:'Take Robot Home'}]},
      {name:'Inactive',studentId:'I',carryHistory:[{status:'Leave Kit At Centre'}]},
      {name:'Duplicate saved',studentId:'D',carryHistory:[{status:'Take Robot Home'}]},
      {name:'Duplicate saved',studentId:'D',carryHistory:[{status:'Take Whole Kit Home'}]},
      {name:'Legacy',carryHistory:[{status:'Leave Kit At Centre'}]}
    ];
    const current = [{name:'Active',studentId:'A',carryHistory:[{status:'Take Components Home (No Robot)'}]},
      {name:'Duplicate active',studentId:'D'}, {name:'Legacy'}];
    window.preserved = preserveSavedRobotStudents(current, saved);
  `);
  assert.equal(app.run('window.preserved.length'), 5);
  assert.equal(app.run(`window.preserved.find((s) => s.studentId === 'A').carryHistory[0].status`), 'Take Components Home (No Robot)');
  assert.equal(app.run(`window.preserved.find((s) => s.studentId === 'I').carryHistory[0].status`), 'Leave Kit At Centre');
  assert.equal(app.run(`window.preserved.filter((s) => s.studentId === 'D').length`), 2);
  assert.equal(app.run(`window.preserved.find((s) => s.name === 'Legacy').carryHistory.length`), 1);
});

test('carry history cannot be recorded without a unique student ID', async () => {
  const app = dashboard();
  app.run(`state.robotStudents = [{name:'Legacy',program:'AIKIRO Lv1',sourceRow:{}}]`);
  assert.equal(await app.run(`recordCarryStatus(state.robotStudents[0], 'Take Robot Home')`), false);
  assert.equal(app.run('state.robotStudents[0].carryHistory'), undefined);
  assert.match(app.run(`document.querySelector('#workspaceSaveStatus').textContent`), /student ID/);
});

test('a failed carry-status save is reported and does not appear in history', async () => {
  const app = dashboard();
  app.run(`
    state.robotStudents = [{name:'Sam',studentId:'R1',carryStatus:'Leave Kit At Centre'}];
    localStorage.setItem = () => { throw new Error('Storage unavailable'); };
  `);
  assert.equal(await app.run(`recordCarryStatus(state.robotStudents[0], 'Take Robot Home')`), false);
  assert.equal(app.run('state.robotStudents[0].carryStatus'), 'Leave Kit At Centre');
  assert.equal(app.run('state.robotStudents[0].carryHistory.length'), 0);
  assert.match(app.run(`document.querySelector('#workspaceSaveStatus').textContent`), /Could not record carry status/);
});

test('a later explicit robot lesson supersedes an inferred completion label', () => {
  const app = dashboard();
  app.run(`
    state.robotStudents = [{name:'Alex',studentId:'R1',program:'AIKIRO Lv1',sourceRow:{}}];
    state.robotProgressReviews = [{studentId:'R1',programme:'AIKIRO Lv1',robot:'First',status:'Done',reviewedOn:'2026-11-29'}];
    state.robotLessons = [{'Student name':'Alex',studentId:'R1',sourceRow:{Date:'2026-12-02','Start Time':'10:00','Robot Name':'First','Progress Status':'Done'}}];
    window.reviewed = reviewedProgrammeRobotProgress(state.robotStudents[0], [{Robot:'First',Status:'Done',inferredCompletion:{date:'2026-12-01',time:'10:00'}}]);
  `);
  assert.equal(app.run('window.reviewed[0].Status'), 'Done');
  assert.equal(app.run('window.reviewed[0].inferredCompletion'), undefined);
});
