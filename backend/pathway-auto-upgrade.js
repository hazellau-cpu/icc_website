const pathways = require('../local-pathways');
const { robotProgramme, nextRobotProgramme, sameRobotProgramme, isRobotComplete, nextCodingProgramme } = require('./pathway-upgrade-rules');

const id = (value) => String(value || '').trim().toUpperCase();

function hongKongTime(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Hong_Kong', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type) => parts.find((part) => part.type === type).value;
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` };
}

function completedRobotProgress(workspace, libraries, student) {
  const template = libraries.robots.filter((row) => sameRobotProgramme(row['Programme Name'], student.program));
  const progress = workspace.robotProgress.filter((row) => id(row.studentId) === id(student.studentId));
  return progress.every((row) => typeof row.Robot === 'string' && row.Robot.trim()
    && row.Status === 'Done' && !row.conflict && !row.starterStatusIssue)
    && isRobotComplete(student.program, template, progress) ? progress : null;
}

function robokitExamStatus(workspace, libraries, records, student, now = new Date()) {
  const programme = robotProgramme(student.program);
  if (!programme || programme.kit !== 'ROBOKIT') return null;
  const completed = !student.starterProgrammeIssue && Boolean(completedRobotProgress(workspace, libraries, student));
  const pathway = pathways.find(records, 'Robot', student.studentId);
  const repeatedLevel = pathway?.history.some((entry) => sameRobotProgramme(entry.programme, student.program));
  const { date: today, time: currentTime } = hongKongTime(now);
  const marker = new RegExp(`完成\\s*level\\s*${programme.level}\\s*考試`, 'i');
  const passed = workspace.robotLessons.some((lesson) => {
    const row = lesson.sourceRow || {};
    const date = String(row.Date || '');
    const parsedDate = new Date(`${date}T00:00:00Z`);
    const lessonKit = String(row['Course Type'] || '').trim().match(/^(AIKIRO|ROBOKIT|UARO|AIROBO)\b/i)?.[1]?.toUpperCase();
    if (id(lesson.studentId) !== id(student.studentId) || !/^\d{4}-\d{2}-\d{2}$/.test(date)
      || !Number.isFinite(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== date || date > today
      || (date === today && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(row['Start Time']) && row['Start Time'] > currentTime)
      || (lessonKit && lessonKit !== 'ROBOKIT')
      || (repeatedLevel && !pathways.afterPathwayChange(date, pathway, row['Start Time']))) return false;
    const comment = String(row.Comment || '');
    if (/(未通過|未通过|不合格|不通過|不通过|failed|not\s+pass)/i.test(comment)) return false;
    return comment.split(/[，。！？；、,.!?;\n]/).some((part) =>
      marker.test(part) && !/(未|無|无|沒|没|不會|不会|將|将|下次|下週|下周|準備|准备|計劃|计划)/i.test(part));
  });
  return { level: programme.level, completed, passed };
}

function planUpgrades(workspace, libraries, records, now = new Date()) {
  const when = hongKongTime(now);
  const result = [];
  const programmes = [...new Set(libraries.robots.map((row) => row['Programme Name']).filter(Boolean))];
  for (const student of workspace.robotStudents) {
    const programme = student.program;
    const destination = nextRobotProgramme(programme, programmes);
    if (!destination || student.starterProgrammeIssue) continue;
    const nextTemplate = libraries.robots.filter((row) => sameRobotProgramme(row['Programme Name'], destination));
    const nextKeys = nextTemplate.map((row) => typeof row['Robot name'] === 'string'
      ? pathways.robotNameKey(row['Robot name'], destination) : '');
    if (!nextKeys.length || nextKeys.some((key) => !key) || new Set(nextKeys).size !== nextKeys.length) continue;
    const progress = completedRobotProgress(workspace, libraries, student);
    if (!progress || (robotProgramme(programme)?.kit === 'ROBOKIT'
      && !robokitExamStatus(workspace, libraries, records, student, now).passed)) continue;
    result.push({ courseType: 'Robot', studentId: student.studentId, previousProgramme: programme,
      programme: destination, ...when,
      completedRobots: progress.map((row) => ({ robot: row.Robot, status: row.Status })) });
  }
  for (const student of workspace.codingStudents) {
    const programme = student.course;
    const current = pathways.find(records, 'Coding', student.studentId);
    const lessons = workspace.codingLessons.filter((lesson) => id(lesson.studentId) === id(student.studentId)
      && pathways.codingLessonMatches(lesson.sourceRow || {}, programme)
      && (!current?.startedOn || pathways.afterPathwayChange(
        lesson.sourceRow?.Date, current, lesson.sourceRow?.['Start Time'])
        || pathways.historicalCodingLessonMatches(lesson.sourceRow || {}, current)));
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

module.exports = { planUpgrades, applyUpgrades, hongKongTime, robokitExamStatus };
