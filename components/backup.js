/* ════════════════════════════════════════════════════════════════════
   Backups by status + Import with merge
   • Backup dialog: a full backup (unchanged file, same as before) or
     only the jobs with chosen statuses (e.g. completed jobs only).
     A partial backup is the same JSON format, with all persons, so any
     version of the app can import it; it is marked with "backupScope".
   • Import: "Merge into my data" adds the jobs from the file that are
     not in the app yet and keeps everything already there, or
     "Replace all my data" (the previous behaviour). Both keep a safety
     copy, so Settings → "Undo last import" still works.
   ════════════════════════════════════════════════════════════════════ */

const JT_BACKUP_STATUSES = [
  ['not planned', 'Not planned'], ['planned', 'Planned'], ['ongoing', 'Ongoing'], ['hold', 'On hold'],
  ['complete', 'Completed'], ['cancelled', 'Cancelled'],
  ['rework planned', 'Rework planned'], ['rework ongoing', 'Rework ongoing'], ['rework completed', 'Rework completed']
];

/* ───────── Backup dialog ───────── */
function openBackupDialog() {
  const count = s => JT.jobs.filter(j => j.status === s).length;
  const known = new Set(JT_BACKUP_STATUSES.map(s => s[0]));
  const other = JT.jobs.filter(j => !known.has(j.status)).length;
  const rows = JT_BACKUP_STATUSES.map(([s, t]) =>
    `<label class="choice"><input type="checkbox" name="bkStatus" value="${esc(s)}" ${count(s) ? '' : 'disabled'}><span>${t}</span><span class="choice-count">${count(s)}</span></label>`).join('')
    + (other ? `<label class="choice"><input type="checkbox" name="bkStatus" value="__other"><span>Other status</span><span class="choice-count">${other}</span></label>` : '');
  document.getElementById('backupBody').innerHTML = `
    <div class="choice-list" role="radiogroup" aria-label="What to back up">
      <label class="choice"><input type="radio" name="bkScope" value="full" checked onchange="backupScopeChanged()">
        <span><strong>Full backup</strong><small>Everything: all ${JT.jobs.length} jobs, persons, upcoming jobs and calendar</small></span></label>
      <label class="choice"><input type="radio" name="bkScope" value="status" onchange="backupScopeChanged()">
        <span><strong>Only jobs with these statuses</strong><small>For example completed jobs only. Persons are included so the file can be imported.</small></span></label>
    </div>
    <div class="backup-status-grid is-dim" id="backupStatuses" aria-label="Statuses to include">${rows}</div>
    <p class="field-error" id="backupError" role="alert"></p>`;
  document.querySelectorAll('#backupStatuses input').forEach(i => i.addEventListener('change', () => {
    document.querySelector('input[name="bkScope"][value="status"]').checked = true; backupScopeChanged();
  }));
  openModal('backupModal');
}
function backupScopeChanged() {
  const partial = document.querySelector('input[name="bkScope"]:checked')?.value === 'status';
  document.getElementById('backupStatuses').classList.toggle('is-dim', !partial);
  document.getElementById('backupError').textContent = '';
  const n = partial ? backupSelectedJobs().length : JT.jobs.length;
  document.getElementById('backupGo').innerHTML = `${ic('export')}Download ${partial ? n + ' job' + (n === 1 ? '' : 's') : 'full backup'}`;
}
function backupSelectedJobs() {
  const sel = [...document.querySelectorAll('#backupStatuses input:checked')].map(i => i.value);
  const known = new Set(JT_BACKUP_STATUSES.map(s => s[0]));
  return JT.jobs.filter(j => sel.includes(j.status) || (sel.includes('__other') && !known.has(j.status)));
}
function runBackup() {
  const partial = document.querySelector('input[name="bkScope"]:checked')?.value === 'status';
  if(!partial) { closeModal('backupModal'); exportData(); return; }
  const sel = [...document.querySelectorAll('#backupStatuses input:checked')].map(i => i.value);
  const jobs = backupSelectedJobs();
  if(!sel.length) { document.getElementById('backupError').textContent = 'Choose at least one status.'; return; }
  if(!jobs.length) { document.getElementById('backupError').textContent = 'There are no jobs with the chosen statuses.'; return; }
  const names = sel.map(s => s === '__other' ? 'Other' : JT_BACKUP_STATUSES.find(x => x[0] === s)[1]);
  closeModal('backupModal');
  exportPartialBackup(jobs, names);
}
function exportPartialBackup(jobs, names) {
  const d = { jobs, persons: JT.persons, upcomingJobs: [], holidays: [], workingDays: [],
    personHolidays: {}, compensationWorkingDays: {}, exportDate: new Date().toISOString(),
    backupScope: { type: 'status', statuses: names, jobs: jobs.length, of: JT.jobs.length } };
  const slug = names.map(n => n.toLowerCase().replace(/[^a-z0-9]+/g, '-')).join('_').slice(0, 60);
  downloadBlob(new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' }), `job-tracker-${slug}-jobs-${today()}.json`);
  showToast(`Backed up ${jobs.length} job${jobs.length === 1 ? '' : 's'} (${names.join(', ')})`, 'ok');
}

/* ───────── Import: merge or replace ───────── */
// Shows the import summary and resolves to 'merge', 'replace' or null (cancelled)
function jtChooseImportMode(title, details, partial) {
  return new Promise(resolve => {
    document.getElementById('importTitle').textContent = title;
    document.getElementById('importBody').innerHTML = `
      <p class="confirm-text">${esc(details)}</p>
      <div class="choice-list" role="radiogroup" aria-label="How to import">
        <label class="choice"><input type="radio" name="impMode" value="merge" ${partial ? 'checked' : ''}>
          <span><strong>Merge into my data</strong><small>Adds jobs and persons from the file that are not in the app yet. Your current jobs stay; a job in both is updated only if the file's copy was edited later.</small></span></label>
        <label class="choice"><input type="radio" name="impMode" value="replace" ${partial ? '' : 'checked'}>
          <span><strong>Replace all my data</strong><small>The app will contain only what is in the file.${partial ? ' <strong>This file is a partial backup</strong>, so jobs not in it would be removed.' : ''}</small></span></label>
      </div>
      <p class="form-note">A safety copy of your current data is kept — you can undo this from Settings.</p>`;
    const ok = document.getElementById('importGo');
    const sync = () => {
      const m = document.querySelector('input[name="impMode"]:checked').value;
      ok.textContent = m === 'merge' ? 'Merge' : 'Replace my data';
      ok.classList.toggle('btn-danger', m === 'replace'); ok.classList.toggle('btn-primary', m === 'merge');
    };
    document.querySelectorAll('input[name="impMode"]').forEach(i => i.addEventListener('change', sync)); sync();
    const ov = document.getElementById('importModal');
    let done = false;
    const finish = v => { if(done) return; done = true; obs.disconnect(); ok.onclick = null; resolve(v); if(!ov.classList.contains('hidden')) closeModal('importModal'); };
    const obs = new MutationObserver(() => { if(ov.classList.contains('hidden')) finish(null); });
    obs.observe(ov, { attributes: true, attributeFilter: ['class'] });
    ok.onclick = () => finish(document.querySelector('input[name="impMode"]:checked').value);
    openModal('importModal');
  });
}

// Merge the records of a backup into the current data. Returns counts for the summary.
function jtMergeBackup(cur, inc) {
  const st = { added: 0, updated: 0, same: 0, kept: 0, persons: 0, upcoming: 0 };
  const norm = v => String(v ?? '').trim().toLowerCase();
  let max = Math.max(0, ...[...cur.jobs, ...cur.persons, ...cur.upcomingJobs].map(x => Number(x.id) || 0),
    ...[...(inc.jobs || []), ...(inc.persons || []), ...(inc.upcomingJobs || [])].map(x => Number(x && x.id) || 0));
  const newer = (a, b) => !!(a.updatedAt && (!b.updatedAt || String(a.updatedAt) > String(b.updatedAt)));

  // Records are the same job when the id matches and it describes the same work,
  // or (from another device / old copy) the job number, vessel and scope all match.
  function mergeList(list, items, sig, looks, counted) {
    const byId = new Map(list.map(x => [String(x.id), x]));
    const bySig = new Map(); list.forEach(x => { const k = sig(x); if(k && !bySig.has(k)) bySig.set(k, x); });
    const idMap = new Map(), added = [];
    (items || []).filter(x => x && typeof x === 'object' && !Array.isArray(x)).forEach(raw => {
      const it = JSON.parse(JSON.stringify(raw));
      let match = byId.get(String(it.id));
      if(match && !looks(match, it)) match = null;
      if(!match) match = bySig.get(sig(it)) || null;
      if(match) {
        idMap.set(String(it.id), match.id);
        if(JSON.stringify(match) === JSON.stringify(it)) { if(counted) st.same++; return; }
        if(newer(it, match)) { const keepId = match.id; Object.keys(match).forEach(k => delete match[k]); Object.assign(match, it, { id: keepId }); if(counted) st.updated++; }
        else if(counted) st.kept++;
        return;
      }
      const oldId = it.id;
      if(it.id === undefined || it.id === null || byId.has(String(it.id))) it.id = ++max;
      if(oldId !== undefined && oldId !== null) idMap.set(String(oldId), it.id);
      byId.set(String(it.id), it); const k = sig(it); if(k && !bySig.has(k)) bySig.set(k, it);
      added.push(it);
    });
    list.push(...added);
    return { added, idMap };
  }

  // Persons: matched by name
  const names = new Map(cur.persons.map(p => [norm(p.name), p]));
  (inc.persons || []).forEach(p => {
    if(!p || typeof p !== 'object' || !norm(p.name) || names.has(norm(p.name))) return;
    const np = JSON.parse(JSON.stringify(p));
    if(np.id === undefined || np.id === null || cur.persons.some(x => String(x.id) === String(np.id)) || cur.jobs.some(x => String(x.id) === String(np.id))) np.id = ++max;
    cur.persons.push(np); names.set(norm(np.name), np); st.persons++;
  });

  const jobSig = j => { const k = [j.jobNumber, j.vesselName, j.jobScope, j.revisionNumber].map(norm); return k[0] || k[1] ? k.join('|') : ''; };
  const jobLooks = (a, b) => norm(a.vesselName) === norm(b.vesselName) && (norm(a.jobNumber) === norm(b.jobNumber) || norm(a.jobScope) === norm(b.jobScope));
  const jr = mergeList(cur.jobs, inc.jobs, jobSig, jobLooks, true);
  st.added = jr.added.length;
  // Rework jobs keep pointing at their original job
  jr.added.forEach(j => { if(j.parentJobId !== undefined && j.parentJobId !== null && jr.idMap.has(String(j.parentJobId))) j.parentJobId = jr.idMap.get(String(j.parentJobId)); });

  const upSig = u => { const k = [u.vesselName, u.jobScope, u.clientName, u.plannedStartDate].map(norm); return k[0] ? k.join('|') : ''; };
  const upLooks = (a, b) => norm(a.vesselName) === norm(b.vesselName) && norm(a.jobScope) === norm(b.jobScope);
  st.upcoming = mergeList(cur.upcomingJobs, inc.upcomingJobs, upSig, upLooks, false).added.length;

  const union = (a, b) => [...new Set([...(a || []), ...(Array.isArray(b) ? b : [])])].sort();
  cur.holidays = union(cur.holidays, inc.holidays);
  cur.workingDays = union(cur.workingDays, inc.workingDays);
  ['personHolidays', 'compensationWorkingDays'].forEach(k => {
    const src = inc[k] && typeof inc[k] === 'object' && !Array.isArray(inc[k]) ? inc[k] : {};
    cur[k] = cur[k] || {};
    Object.keys(src).forEach(n => { cur[k][n] = union(cur[k][n], src[n]); });
  });
  return st;
}
