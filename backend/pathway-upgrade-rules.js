const { codingCurriculumProgramme, robotNameKey } = require('../local-pathways');

function robotProgramme(value) {
  if (typeof value !== 'string') return null;
  const match = value.trim().replace(/_/g, ' ').match(/^(AIKIRO|ROBOKIT|UARO)\s+Lv\s*(\d+)(?:\s+(original|additional))?$/i);
  if (!match) return null;
  const level = Number(match[2]);
  if (!Number.isSafeInteger(level) || level < 1) return null;
  return { kit: match[1].toUpperCase(), level, variant: (match[3] || 'original').toLowerCase() };
}

function sameRobotProgramme(left, right) {
  const a = robotProgramme(left);
  const b = robotProgramme(right);
  return Boolean(a && b && a.kit === b.kit && a.level === b.level && a.variant === b.variant);
}

// Returns an actual, unambiguous available programme name, or null.
function nextRobotProgramme(programme, availableProgrammes) {
  const current = robotProgramme(programme);
  if (!current || !Array.isArray(availableProgrammes)) return null;
  const entries = availableProgrammes.map((name) => ({ name, parsed: robotProgramme(name) }))
    .filter((entry) => entry.parsed && entry.parsed.kit === current.kit);
  const at = (level, variant) => entries.filter((entry) => entry.parsed.level === level && entry.parsed.variant === variant);
  if (at(current.level, current.variant).length !== 1) return null;
  if (current.variant === 'original') {
    const additional = at(current.level, 'additional');
    if (additional.length) return additional.length === 1 ? additional[0].name : null;
  }
  const next = at(current.level + 1, 'original');
  return next.length === 1 ? next[0].name : null;
}

// Template and progress are already scoped to the current programme and student.
function isRobotComplete(programme, template, progress) {
  if (typeof programme !== 'string' || !programme.trim()
    || !Array.isArray(template) || !template.length || !Array.isArray(progress) || !progress.length) return false;
  const templateKeys = new Set();
  for (const row of template) {
    if (typeof row?.['Robot name'] !== 'string' || !row['Robot name'].trim()) return false;
    const key = robotNameKey(row['Robot name'], programme);
    if (!key || templateKeys.has(key)) return false;
    templateKeys.add(key);
  }
  for (const key of templateKeys) {
    const matches = progress.filter((row) => typeof row?.Robot === 'string' && robotNameKey(row.Robot, programme) === key);
    if (matches.length !== 1 || matches[0].Status !== 'Done') return false;
  }
  return true;
}

function levelNumber(value) {
  if ((typeof value !== 'number' && typeof value !== 'string')
    || (typeof value === 'string' && !value.trim())) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

// Returns the canonical destination if its curriculum exists and the current one is complete.
function nextCodingProgramme(programme, curriculum, finishedLevel) {
  if (typeof programme !== 'string' || !Array.isArray(curriculum)) return null;
  const finished = levelNumber(finishedLevel);
  if (finished === null) return null;
  const course = codingCurriculumProgramme(programme).toUpperCase();
  const combat = course.match(/^CS([1-5])$/);
  const monkey = course.match(/^CODEMONKEY\s+P([12])$/);
  if (!combat && !monkey) return null;
  const part = combat ? Number(combat[1]) : Number(monkey[1]);
  if ((combat && part === 5) || (monkey && part === 2)) return null;

  const rows = curriculum.filter((row) => {
    if (typeof row?.['Program name'] !== 'string') return false;
    const name = codingCurriculumProgramme(row['Program name']).toUpperCase();
    return combat ? name === course : /^CODEMONKEY(?:\s+P[12])?$/.test(name);
  });
  if (monkey && rows.some((row) => levelNumber(row.Level) === null)) return null;
  const currentRows = combat ? rows : rows.filter((row) => levelNumber(row.Level) < 88);
  if (!currentRows.length || currentRows.some((row) => levelNumber(row.Level) === null)) return null;
  const max = currentRows.reduce((highest, row) => Math.max(highest, levelNumber(row.Level)), -Infinity);
  if (!Number.isFinite(max) || finished < max) return null;

  const destination = combat ? `CS${part + 1}` : 'CodeMonkey P2';
  const destinationRows = combat
    ? curriculum.filter((row) => typeof row?.['Program name'] === 'string'
      && codingCurriculumProgramme(row['Program name']).toUpperCase() === destination)
    : rows.filter((row) => levelNumber(row.Level) >= 88);
  return destinationRows.length && destinationRows.every((row) => levelNumber(row.Level) !== null) ? destination : null;
}

module.exports = { robotProgramme, nextRobotProgramme, sameRobotProgramme, isRobotComplete, nextCodingProgramme };
