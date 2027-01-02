const crypto = require('node:crypto');
const { merge: mergeLiveSheets } = require('../local-live-sheets');
const pathways = require('../local-pathways');
const { sheetsForWorkspace } = require('./google-sheets');
const { STATE_KEYS, WorkspaceConflictError } = require('./sheets-workspace-store');
const { planUpgrades, applyUpgrades, hongKongTime, robokitExamStatus } = require('./pathway-auto-upgrade');
const { robotProgramme, nextRobotProgramme, sameRobotProgramme } = require('./pathway-upgrade-rules');
const robokitExtraComponents = require('../robokit-extra-components');

const normalize = (value) => String(value || '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
const studentId = (value) => String(value || '').trim().toUpperCase();
const usesTracker = (starter, pathway) => Boolean(starter && !pathway?.autoPromoted && !pathway?.trackerOverride);
const validDate = (value) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};
const arrayValue = (edits, key, fallback = []) => {
  const value = Object.hasOwn(edits, key) ? edits[key].value : fallback;
  if (!Array.isArray(value)) throw new Error(`Saved ${key} data must be an array`);
  return value;
};
const inventoryFor = (libraries, edits) => {
  const catalog = robokitExtraComponents.augmentCatalog(libraries.inventory, libraries.componentLibrary);
  const existing = arrayValue(edits, 'inventory', catalog.inventory.map((component) => ({
    ...component, inventory_id: `INV-${component['Component ID']}`, 'Total center qty': '', 'Last counted': '', Notes: '',
  })));
  return robokitExtraComponents.addToInventory(existing, catalog.componentLibrary);
};

function buildWorkspace(libraries, edits, sheetData, starter = null) {
  const catalog = robokitExtraComponents.augmentCatalog(libraries.inventory, libraries.componentLibrary);
  const workspaceLibraries = {
    ...libraries,
    componentLibrary: catalog.componentLibrary,
    inventory: catalog.inventory,
  };
  const savedPathways = Object.hasOwn(edits, 'student-pathways') ? edits['student-pathways'].value : [];
  const validatedPathways = pathways.read({ getItem: () => JSON.stringify(savedPathways) });
  const empty = { robotStudents: [], codingStudents: [], mathStudents: [], robotProgress: [] };
  const sheets = sheetsForWorkspace(sheetData);
  const roster = mergeLiveSheets(empty, sheets);
  for (const [type, key] of [['Robot', 'robotStudents'], ['Coding', 'codingStudents'], ['Math', 'mathStudents']]) {
    roster[key] = roster[key].map((student) => {
      const pathway = pathways.find(validatedPathways, type, student.studentId);
      if (type === 'Robot' && usesTracker(starter, pathway)) {
        const records = starter.robotHistory.filter((row) => studentId(row.studentId) === studentId(student.studentId));
        const programmes = [...new Set(records.map((row) => row.programme))];
        return { ...student, program: programmes.length === 1 ? programmes[0] : 'Not assigned',
          starterProgrammeIssue: programmes.length > 1 ? 'Multiple starter programme tabs; review the starter Sheet.' : '' };
      }
      return pathway ? { ...student, ...(type === 'Robot' ? { program: pathway.programme, autoPromoted: Boolean(pathway.autoPromoted), trackerOverride: Boolean(pathway.trackerOverride) } : { course: pathway.programme }) } : student;
    });
  }
  const inventory = inventoryFor(workspaceLibraries, edits);
  const robotProgress = [];
  const componentItems = [];
  for (const student of roster.robotStudents) {
    const programme = student.program;
    const pathway = pathways.find(validatedPathways, 'Robot', student.studentId);
    const usesStarter = usesTracker(starter, pathway);
    const starterRows = usesStarter ? starter.robotHistory.filter((row) => studentId(row.studentId) === studentId(student.studentId)
      && normalize(row.programme) === normalize(programme)) : [];
    const template = usesStarter
      ? starterRows.map((row, index) => ({
        'Robot name': row.robot, Sequence: index + 1,
        Level: programme.match(/\bLv(\d+)/i)?.[1] || '', status: row.status,
      }))
      : libraries.robots.filter((row) => normalize(row['Programme Name']) === normalize(programme));
    for (const row of template) {
      const status = String(row.status || '').trim().toLowerCase();
      const starterStatus = /^(finished|done|completed)$/.test(status) ? 'Done'
        : /^(in progress|ongoing)$/.test(status) ? 'In progress'
          : /^(unfinished|not started)$/.test(status) ? 'Not started' : 'Unknown';
      const duplicate = usesStarter && template.filter((item) =>
        pathways.robotNameKey(item['Robot name'], programme) === pathways.robotNameKey(row['Robot name'], programme)).length > 1;
      const starterIssues = [
        ...(usesStarter && starterStatus === 'Unknown' ? [`Unrecognized starter status: ${row.status}`] : []),
        ...(duplicate ? ['Multiple starter robots have matching names; lesson updates require review'] : []),
      ];
      robotProgress.push({
        studentId: student.studentId, Student: student.name, Robot: row['Robot name'],
        Sequence: row.Sequence, Level: row.Level, Status: usesStarter ? starterStatus : pathway?.startedOn ? 'Not started' : 'Unknown',
        ...(starterIssues.length ? { starterStatusIssue: starterIssues.join('; ') } : {}),
        sourceRow: { 'Student ID': student.studentId, 'Programme ID': row['Programme ID'] },
      });
    }
    const match = String(programme || '').match(/^(AIKIRO|UARO|ROBOKIT)\s+Lv(\d+)/i);
    if (!match) continue;
    const kit = match[1].toUpperCase();
    const level = Number(match[2]);
    for (const component of workspaceLibraries.inventory) {
      const componentKit = String(component.Kit || '').toUpperCase().replace(/^URAO$/, 'UARO');
      const required = Number(component[`Lv${level} total`]);
      if (componentKit !== kit || !Number.isFinite(required) || required <= 0) continue;
      componentItems.push({
        studentId: student.studentId, student: student.name, item: component.Component,
        componentId: component['Component ID'], kit, tier: component.Tier || '', level: `Lv${level}`,
        requiredQty: String(required), studentQty: '', quantityStatus: 'Missing',
        sourceRow: { 'Student ID': student.studentId, 'Component ID': component['Component ID'], Notes: '' },
      });
    }
  }
  const base = { ...empty, ...roster, robotProgress };
  const programmes = [...new Set(libraries.robots.map((row) => row['Programme Name']).filter(Boolean))];
  const live = mergeLiveSheets(base, sheets, {
    includeRobotProgressUpdate: (student, row) => {
      const pathway = pathways.find(validatedPathways, 'Robot', student.studentId);
      return usesTracker(starter, pathway) || !pathway?.startedOn
        || pathways.afterPathwayChange(row.Date, pathway, row['Start Time'])
        || pathways.historicalRobotLessonMatches(row, pathway, libraries.robots);
    },
    nextProgrammeForRobot: (student, row) => {
      if (student.starterProgrammeIssue) return '';
      const currentKit = String(student.program || '').trim().match(/^(AIKIRO|ROBOKIT|UARO)\b/i)?.[1]?.toUpperCase();
      const lessonKit = String(row['Course Type'] || '').trim().match(/^(AIKIRO|ROBOKIT|UARO|AIROBO)\b/i)?.[1]?.toUpperCase();
      if (currentKit && lessonKit && currentKit !== lessonKit) return '';
      const next = nextRobotProgramme(student.program, programmes);
      if (!next) return '';
      const key = pathways.robotNameKey(row['Robot Name'], next);
      const matches = libraries.robots.filter((item) => sameRobotProgramme(item['Programme Name'], next)
        && pathways.robotNameKey(item['Robot name'], next) === key);
      return key && matches.length === 1 ? next : '';
    },
  });
  for (const [type, key] of [['Coding', 'codingStudents'], ['Math', 'mathStudents']]) {
    live[key] = live[key].map((student) => {
      const pathway = pathways.find(validatedPathways, type, student.studentId);
      return pathway ? { ...student, course: pathway.programme } : student;
    });
  }
  const acceptedReviews = arrayValue(edits, 'robot-progress-reviews');
  if (acceptedReviews.some((review) => !review || typeof review.studentId !== 'string' || typeof review.programme !== 'string'
    || typeof review.robot !== 'string' || !['Done', 'In progress'].includes(review.status)
    || !validDate(review.reviewedOn) || !Number.isFinite(Date.parse(review.acceptedAt)))) {
    throw new Error('Saved robot progress reviews are invalid');
  }
  const currentReviews = [];
  for (const student of live.robotStudents) {
    const pathway = pathways.find(validatedPathways, 'Robot', student.studentId);
    if (usesTracker(starter, pathway)) continue;
    const latest = new Map();
    for (const review of acceptedReviews.filter((item) => studentId(item.studentId) === studentId(student.studentId)
      && normalize(item.programme) === normalize(student.program)
      && (!pathway?.startedOn || item.reviewedOn > pathway.startedOn))) {
      const key = pathways.robotNameKey(review.robot, review.programme);
      if (!latest.has(key) || String(review.acceptedAt) > String(latest.get(key).acceptedAt)) latest.set(key, review);
    }
    if (!latest.size) continue;
    currentReviews.push(...latest.values());
    const lessons = live.robotLessons.filter((lesson) => studentId(lesson.studentId) === studentId(student.studentId))
      .map((lesson) => ({
        date: lesson.sourceRow.Date, time: lesson.sourceRow['Start Time'], robot: lesson.sourceRow['Robot Name'],
        status: /^(finished|done|completed)$/i.test(String(lesson.sourceRow['Progress Status'])) ? 'Done'
          : /^(in progress|ongoing)$/i.test(String(lesson.sourceRow['Progress Status'])) ? 'In progress'
            : /^(not started|unfinished)$/i.test(String(lesson.sourceRow['Progress Status'])) ? 'Not started' : '',
      }));
    const rows = live.robotProgress.filter((row) => studentId(row.studentId) === studentId(student.studentId));
    const updated = pathways.applyRobotReviews(rows, [...latest.values()], student.program, lessons);
    let index = 0;
    live.robotProgress = live.robotProgress.map((row) => studentId(row.studentId) === studentId(student.studentId) ? updated[index++] : row);
  }
  return {
    ...live,
    storageMode: 'sheets',
    ...(starter ? { starterProgressSource: true, starterRobotHistory: starter.robotHistory } : {}),
    robotPrograms: libraries.robotPrograms,
    curriculum: libraries.curriculum,
    robots: libraries.robots,
    componentLibrary: workspaceLibraries.componentLibrary,
    robotProgressReviews: currentReviews,
    inventory, centerInventory: inventory,
    componentItems,
    borrowings: arrayValue(edits, 'borrowings'),
    codingProgress: [], files: [], reminders: [],
    dailyLessonDrafts: [], dailyLessonFinalizations: [],
    sharedEdits: edits,
  };
}

function createSheetsWorkspaceRouter({ store, readSpreadsheet, readStarter = null, applyDemographics = async (workspace) => workspace, now = () => new Date() }) {
  async function readSource(label, read) {
    try {
      return await read();
    } catch (error) {
      throw new Error(`${label}: ${error.message}`, { cause: error });
    }
  }
  async function readWorkspace() {
    const [{ libraries, edits }, sheets, starter] = await Promise.all([
      readSource('Dashboard spreadsheet read failed', () => store.read()),
      readSource('Automation spreadsheet read failed', readSpreadsheet),
      readStarter ? readSource('Starter spreadsheet read failed', readStarter) : null,
    ]);
    const workspace = await applyDemographics(buildWorkspace(libraries, edits, sheets, starter), starter);
    const records = pathways.read({ getItem: () => JSON.stringify(arrayValue(edits, 'student-pathways')) });
    const currentTime = now();
    workspace.robotExamReminders = workspace.robotStudents.flatMap((student) => {
      const exam = robokitExamStatus(workspace, libraries, records, student, currentTime);
      return exam?.completed && !exam.passed
        ? [{ studentId: student.studentId, name: student.name, programme: student.program, level: exam.level }] : [];
    });
    const upgrades = planUpgrades(workspace, libraries, records, currentTime);
    return { workspace, edits, records, upgrades };
  }
  async function bootstrap() {
    const { workspace, upgrades } = await readWorkspace();
    return { ...workspace, pendingAutoUpgrades: upgrades.length };
  }
  async function updateCollection(key, change, actor) {
    const { edits, libraries } = await store.read();
    const existing = key === 'inventory' ? inventoryFor(libraries, edits) : arrayValue(edits, key);
    const result = change(existing, libraries);
    await store.update(key, result.rows, edits[key]?.version || 0, actor);
    return result.value;
  }
  const fail = (status, detail) => { const error = new Error(detail); error.statusCode = status; throw error; };
  function checkRobotExam(workspace, records, student, destination) {
    const current = robotProgramme(student.program);
    const next = robotProgramme(destination);
    if (current?.kit !== 'ROBOKIT' || next?.kit !== 'ROBOKIT' || next.level <= current.level) return;
    const exam = robokitExamStatus(workspace, { robots: workspace.robots }, records, student, now());
    if (!exam.completed || !exam.passed) fail(409, `Finish all robots and record "完成 level ${current.level} 考試" in a lesson comment before advancing.`);
  }
  const jamesStorage = {
    async getStudent(id) {
      const workspace = await bootstrap();
      const matches = workspace.robotStudents.filter((student) => studentId(student.studentId) === studentId(id));
      if (matches.length !== 1) return null;
      const student = matches[0];
      const programme = workspace.robotPrograms.find((row) => normalize(row.programme_name || row.Program) === normalize(student.program));
      return { student_id: student.studentId, student_name: student.name, programme_id: programme?.programme_id || '', programme_name: student.program };
    },
    async getRobots(programmeId) {
      const { libraries } = await store.read();
      return libraries.robots.filter((row) => row['Programme ID'] === programmeId).map((row) => ({
        robot_id: row.item_id || `${programmeId}:${row.Sequence}`, programme_id: programmeId,
        robot_name: row['Robot name'], sequence_number: row.Sequence,
      }));
    },
    async recordReview(approval, checked, request, body) {
      if (readStarter) fail(409, 'Robot progress is managed by the starter Sheet and lesson logs.');
      const acceptedAt = new Date().toISOString();
      const reviewedOn = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Hong_Kong' }).format(new Date());
      const review = {
        studentId: approval.studentId, programme: checked.student.programme_name, robot: checked.canonicalRobot,
        status: approval.status === 'Finished' ? 'Done' : approval.status, notes: approval.notes,
        reviewedOn, acceptedAt, reviewedBy: request.authenticatedUser.email, source: String(body.source || 'james-api').slice(0, 100),
      };
      await updateCollection('robot-progress-reviews', (rows) => ({ rows: [...rows, review], value: review }), request.authenticatedUser.email);
    },
  };

  async function handle(request, response, url, readJson, send) {
    const method = request.method;
    const path = url.pathname;
    const actor = request.authenticatedUser.email;
    if (method === 'GET' && path === '/workspace/bootstrap') {
      send(response, 200, await bootstrap());
      return true;
    }
    if (method === 'POST' && path === '/workspace/auto-upgrade') {
      const { edits, records, upgrades } = await readWorkspace();
      if (upgrades.length) {
        await store.update('student-pathways', applyUpgrades(records, upgrades),
          edits['student-pathways']?.version || 0, actor);
      }
      send(response, 200, { upgraded: upgrades.length });
      return true;
    }
    if (method === 'POST' && path === '/workspace/robot-pathway') {
      if (!readStarter) fail(409, 'Robot pathway confirmation is available only with a starter Sheet.');
      const body = await readJson(request);
      if (!body || typeof body.studentId !== 'string' || !body.studentId.trim()
        || typeof body.programme !== 'string' || !body.programme.trim()
        || !Number.isSafeInteger(body.expected_version) || body.expected_version < 0) fail(400, 'Invalid Robot pathway confirmation.');
      const { workspace, edits, records } = await readWorkspace();
      const version = edits['student-pathways']?.version || 0;
      if (body.expected_version !== version) throw new WorkspaceConflictError();
      const students = workspace.robotStudents.filter((student) => studentId(student.studentId) === studentId(body.studentId));
      if (students.length !== 1) fail(400, 'An active Robot student is required.');
      const student = students[0];
      const options = [...new Set(workspace.robots.map((row) => row['Programme Name']).filter(Boolean))]
        .filter((name) => sameRobotProgramme(name, body.programme));
      if (options.length !== 1) fail(400, 'Choose one unambiguous Robot programme.');
      const programme = options[0];
      const sourceKit = String(student.jamesData?.['Course type'] || '').trim().match(/^(AIKIRO|ROBOKIT|UARO|AIROBO)\b/i)?.[1]?.toUpperCase();
      const selectedKit = programme.match(/^(AIKIRO|ROBOKIT|UARO)\b/i)?.[1]?.toUpperCase();
      if (sourceKit && sourceKit !== selectedKit) fail(400, 'The programme does not match the student’s Robot kit.');
      const existing = pathways.find(records, 'Robot', student.studentId);
      const previous = student.program === 'Not assigned' ? '' : student.program;
      if (previous && sameRobotProgramme(previous, programme)) {
        send(response, 200, { version });
        return true;
      }
      checkRobotExam(workspace, records, student, programme);
      const when = hongKongTime(now());
      const changed = Boolean(previous && !sameRobotProgramme(previous, programme));
      const history = [...(existing?.history || []), ...(changed ? [{ programme: previous, endedOn: when.date }] : [])];
      const updated = {
        courseType: 'Robot', studentId: student.studentId, programme,
        startedOn: changed ? when.date : null, history, trackerOverride: true,
        ...(changed ? { startedAfter: when.time } : {}),
      };
      const next = [...records.filter((record) => record !== existing), updated];
      pathways.read({ getItem: () => JSON.stringify(next) });
      send(response, 200, await store.update('student-pathways', next, version, actor));
      return true;
    }
    const edit = path.match(/^\/workspace\/edits\/([a-z0-9-]+)$/);
    if (method === 'PUT' && edit) {
      const key = edit[1];
      if (!STATE_KEYS.includes(key) || ['inventory', 'borrowings', 'robot-progress-reviews'].includes(key)) {
        send(response, 404, { detail: 'Shared workspace edit not found' });
        return true;
      }
      const body = await readJson(request);
      if (!body || typeof body !== 'object' || Array.isArray(body)
        || !Number.isSafeInteger(body.expected_version) || body.expected_version < 0 || !Object.hasOwn(body, 'value')
        || (key === 'progress-finish-dates' ? !body.value || typeof body.value !== 'object' || Array.isArray(body.value) : !Array.isArray(body.value))) {
        send(response, 400, { detail: 'Invalid shared workspace edit' });
        return true;
      }
      if (key === 'student-pathways') {
        try { pathways.read({ getItem: () => JSON.stringify(body.value) }); }
        catch { fail(400, 'Invalid student pathways'); }
        const { edits } = await store.read();
        const oldRobots = arrayValue(edits, key).filter((record) => record.courseType === 'Robot');
        const newRobots = body.value.filter((record) => record.courseType === 'Robot');
        if (JSON.stringify(oldRobots) !== JSON.stringify(newRobots)) {
          if (readStarter) fail(409, 'Robot programmes are managed by the starter Sheet.');
          const { workspace, records } = await readWorkspace();
          for (const record of newRobots) {
            const student = workspace.robotStudents.find((item) => studentId(item.studentId) === studentId(record.studentId));
            if (student) checkRobotExam(workspace, records, student, record.programme);
          }
        }
      }
      if (Buffer.byteLength(JSON.stringify(body.value)) > 512 * 1024) {
        send(response, 413, { detail: 'Shared workspace edit is too large' });
        return true;
      }
      send(response, 200, await store.update(key, body.value, body.expected_version, actor));
      return true;
    }
    const staticRoutes = {
      '/programmes': ['programmes', 'robotPrograms'],
      '/curriculum': ['curriculum', 'curriculum'],
      '/robots': ['robots', 'robots'],
      '/components': ['components', 'componentLibrary'],
    };
    if (method === 'GET' && staticRoutes[path]) {
      const { libraries } = await store.read();
      const [responseKey, dataKey] = staticRoutes[path];
      const rows = dataKey === 'componentLibrary'
        ? robokitExtraComponents.addToComponentLibrary(libraries.componentLibrary, libraries.inventory) : libraries[dataKey];
      send(response, 200, { [responseKey]: rows });
      return true;
    }
    if (method === 'GET' && ['/centre-inventory', '/borrowings'].includes(path)) {
      const { libraries, edits } = await store.read();
      send(response, 200, path === '/centre-inventory'
        ? { items: inventoryFor(libraries, edits) } : { borrowings: arrayValue(edits, 'borrowings') });
      return true;
    }
    const simple = {
      '/robot-lessons': ['lessons', 'robotLessons'],
      '/coding-lessons': ['lessons', 'codingLessons'],
    };
    if (method === 'GET' && simple[path]) {
      const workspace = await bootstrap();
      const [responseKey, dataKey] = simple[path];
      send(response, 200, { [responseKey]: workspace[dataKey] });
      return true;
    }
    if (method === 'GET' && path === '/students') {
      const workspace = await bootstrap();
      send(response, 200, { students: [...workspace.robotStudents, ...workspace.codingStudents, ...workspace.mathStudents].map((student) => student.sourceRow) });
      return true;
    }
    const inventoryMatch = path.match(/^\/centre-inventory\/([^/]+)$/);
    if (method === 'POST' && path === '/centre-inventory') {
      const body = await readJson(request);
      const componentId = body?.component_id || body?.['Component ID'];
      if (!componentId) fail(400, 'component_id is required');
      const created = await updateCollection('inventory', (rows, library) => {
        const component = library.inventory.find((item) => item['Component ID'] === componentId);
        if (!component) fail(400, 'Unknown component');
        if (rows.some((item) => item['Component ID'] === componentId)) fail(409, 'Inventory item already exists');
        const quantity = Number(body['Total center qty'] ?? body.centre_quantity ?? 0);
        if (!Number.isFinite(quantity) || quantity < 0) fail(400, 'Invalid inventory quantity');
        const value = { ...component, inventory_id: `INV-${crypto.randomUUID()}`, 'Total center qty': quantity, 'Last counted': '', Notes: '' };
        return { rows: [...rows, value], value };
      }, actor);
      send(response, 201, created);
      return true;
    }
    if (method === 'PATCH' && inventoryMatch) {
      const id = decodeURIComponent(inventoryMatch[1]);
      const body = await readJson(request);
      const allowed = ['Total center qty', 'Last counted', 'Notes'];
      if (!body || typeof body !== 'object' || Array.isArray(body) || !allowed.some((field) => Object.hasOwn(body, field))
        || Object.keys(body).some((field) => !allowed.includes(field))
        || (Object.hasOwn(body, 'Total center qty') && body['Total center qty'] !== ''
          && (!Number.isFinite(Number(body['Total center qty'])) || Number(body['Total center qty']) < 0))
        || (Object.hasOwn(body, 'Last counted') && body['Last counted'] !== '' && !validDate(body['Last counted']))
        || (Object.hasOwn(body, 'Notes') && typeof body.Notes !== 'string')) {
        fail(400, 'Invalid inventory update');
      }
      const item = await updateCollection('inventory', (rows) => {
        const index = rows.findIndex((row) => row.inventory_id === id);
        if (index < 0) fail(404, 'Inventory item not found');
        const updated = { ...rows[index], ...body };
        return { rows: rows.map((row, i) => i === index ? updated : row), value: updated };
      }, actor);
      send(response, 200, item);
      return true;
    }
    if (method === 'DELETE' && inventoryMatch) {
      const id = decodeURIComponent(inventoryMatch[1]);
      await updateCollection('inventory', (rows) => {
        if (!rows.some((item) => item.inventory_id === id)) fail(404, 'Inventory item not found');
        return { rows: rows.filter((item) => item.inventory_id !== id), value: null };
      }, actor);
      send(response, 204, {});
      return true;
    }
    if (method === 'POST' && path === '/borrowings') {
      const body = await readJson(request);
      const workspace = await bootstrap();
      const hasStudentId = body && Object.hasOwn(body, 'studentId');
      const requestedId = typeof body?.studentId === 'string' ? studentId(body.studentId) : '';
      const matches = hasStudentId
        ? workspace.robotStudents.filter((student) => requestedId && studentId(student.studentId) === requestedId)
        : workspace.robotStudents.filter((student) => student.name === body?.borrower);
      const components = workspace.inventory.filter((item) => item.Component === body?.item
        && normalize(item.Kit).replace(/^urao$/, 'uaro') === normalize(body?.sourceRow?.Kit).replace(/^urao$/, 'uaro'));
      const quantity = Number(body?.sourceRow?.Quantity ?? body?.quantity);
      if (matches.length !== 1 || components.length !== 1 || !Number.isSafeInteger(quantity) || quantity <= 0) {
        fail(400, 'Select one student, component and positive quantity');
      }
      const student = matches[0], component = components[0];
      const id = `BOR-${crypto.randomUUID()}`;
      const date = body.sourceRow?.['Borrowed on'];
      if (!validDate(date)) fail(400, 'A valid borrowing date is required');
      const row = {
        borrowing_id: id, studentId: student.studentId, componentId: component['Component ID'],
        borrower: student.name, item: component.Component, quantity, status: 'Still borrowing',
        sourceRow: { 'Student ID': student.studentId, Student: student.name, Component: component.Component,
          Quantity: quantity, Kit: component.Kit, Status: 'Still borrowing', 'Borrowed on': date, 'Returned on': '' },
      };
      await updateCollection('borrowings', (rows) => ({ rows: [...rows, row], value: row }), actor);
      send(response, 201, row);
      return true;
    }
    const returned = path.match(/^\/borrowings\/([^/]+)\/return$/);
    if (method === 'POST' && returned) {
      const id = decodeURIComponent(returned[1]);
      const body = await readJson(request);
      const date = body.returned_on || new Date().toISOString().slice(0, 10);
      if (!validDate(date)) fail(400, 'Invalid return date');
      const updated = await updateCollection('borrowings', (rows) => {
        const row = rows.find((item) => item.borrowing_id === id);
        if (!row) fail(404, 'Borrowing record not found');
        const value = { ...row, status: 'Returned', sourceRow: { ...row.sourceRow, Status: 'Returned', 'Returned on': date } };
        return { rows: rows.map((item) => item === row ? value : item), value };
      }, actor);
      send(response, 200, updated);
      return true;
    }
    const studentRoute = path.match(/^\/students\/([^/]+)\/(robot-progress|topic-progress|checklist|borrowings)$/);
    if (method === 'GET' && studentRoute) {
      const workspace = await bootstrap();
      const id = studentId(decodeURIComponent(studentRoute[1]));
      const [responseKey, dataKey] = {
        'robot-progress': ['progress', 'robotProgress'], 'topic-progress': ['progress', 'codingProgress'],
        checklist: ['checklist', 'componentItems'], borrowings: ['borrowings', 'borrowings'],
      }[studentRoute[2]];
      send(response, 200, { [responseKey]: workspace[dataKey].filter((row) => studentId(row.studentId) === id) });
      return true;
    }
    return false;
  }
  return { handle, bootstrap, jamesStorage };
}

module.exports = { buildWorkspace, createSheetsWorkspaceRouter, WorkspaceConflictError };
