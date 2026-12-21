const pathways = require('../local-pathways');
const { nextRobotProgramme, sameRobotProgramme, isRobotComplete, nextCodingProgramme } = require('./pathway-upgrade-rules');

const id = (value) => String(value || '').trim().toUpperCase();

function codingLessonMatches(lesson, programme) {
  const declared = String(lesson.sourceRow?.['Course Type'] || '').trim();
  const selected = pathways.codingCurriculumProgramme(programme).toUpperCase();
  const course = pathways.codingCurriculumProgramme(declared).toUpperCase();
  if (/^CS[1-5]$/.test(course)) return course === selected;
  if (/^CODE\s*COMBAT/i.test(declared)) return /^CS[1-5]$/.test(selected);
  if (/^CODEMONKEY/i.test(declared)) return /^CODEMONKEY/i.test(selected)
    && (!/P[12]/i.test(declared) || declared.toUpperCase().replace(/\s+/g, '') === selected.replace(/\s+/g, ''));
  return true;
}

function hongKongTime(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Hong_Kong', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type) => parts.find((part) => part.type === type).value;
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` };
}

function planUpgrades(workspace, libraries, records, now = new Date()) {
  const when = hongKongTime(now);
  const result = [];
  const programmes = [...new Set(libraries.robots.map((row) => row['Programme Name']).filter(Boolean))];
  for (const student of workspace.robotStudents) {
    const programme = student.program;
    const destination = nextRobotProgramme(programme, programmes);
    if (!destination || student.starterProgrammeIssue) continue;
    const template = libraries.robots.filter((row) => sameRobotProgramme(row['Programme Name'], programme));
    const nextTemplate = libraries.robots.filter((row) => sameRobotProgramme(row['Programme Name'], destination));
    const nextKeys = nextTemplate.map((row) => typeof row['Robot name'] === 'string'
      ? pathways.robotNameKey(row['Robot name'], destination) : '');
    if (!nextKeys.length || nextKeys.some((key) => !key) || new Set(nextKeys).size !== nextKeys.length) continue;
    const progress = workspace.robotProgress.filter((row) => id(row.studentId) === id(student.studentId));
    if (!progress.every((row) => typeof row.Robot === 'string' && row.Robot.trim()
      && row.Status === 'Done' && !row.conflict && !row.starterStatusIssue)
      || !isRobotComplete(programme, template, progress)) continue;
    result.push({ courseType: 'Robot', studentId: student.studentId, previousProgramme: programme,
      programme: destination, ...when,
      completedRobots: progress.map((row) => ({ robot: row.Robot, status: row.Status })) });
  }
  for (const student of workspace.codingStudents) {
    const programme = student.course;
    const current = pathways.find(records, 'Coding', student.studentId);
    const lessons = workspace.codingLessons.filter((lesson) => id(lesson.studentId) === id(student.studentId)
      && codingLessonMatches(lesson, programme)
      && (!current?.startedOn || pathways.afterPathwayChange(
        lesson.sourceRow?.Date, current, lesson.sourceRow?.['Start Time'])));
    const levels = lessons.map((lesson) => Number(lesson.sourceRow?.["Today's Finished Level"]))
      .filter((level) => Number.isFinite(level) && level > 0);
    const finished = levels.length ? Math.max(...levels) : null;
    const destination = nextCodingProgramme(programme, libraries.curriculum, finished);
    if (destination) result.push({ courseType: 'Coding', studentId: student.studentId,
      previousProgramme: programme, programme: destination, ...when, completedLevel: finished });
  }
  return result;
}

function applyUpgrades(records, upgrades) {
  let result = records;
  for (const upgrade of upgrades) {
    result = pathways.update(result, {
      courseType: upgrade.courseType, studentId: upgrade.studentId,
      programme: upgrade.programme, previousProgramme: upgrade.previousProgramme, date: upgrade.date,
    });
    const record = pathways.find(result, upgrade.courseType, upgrade.studentId);
    const history = record.history.map((entry, index) => index === record.history.length - 1
      ? { ...entry, ...(upgrade.completedRobots ? { completedRobots: upgrade.completedRobots } : { completedLevel: upgrade.completedLevel }) }
      : entry);
    result = result.map((item) => item === record
      ? { ...item, history, autoPromoted: true, startedAfter: upgrade.time } : item);
  }
  return result;
}

module.exports = { planUpgrades, applyUpgrades };
