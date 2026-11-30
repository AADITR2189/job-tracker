/* Backups by status + Import with Merge (uses the synthetic fixture, or BACKUP=/path/to/real.json).
   Usage: node tests/backup-merge.test.js   (server on :8080) */
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), os = require('os');
const BASE = process.env.BASE || 'http://localhost:8080/';
const data = fs.readFileSync(process.env.BACKUP || path.join(__dirname, 'fixtures/sample-backup-v1.json'), 'utf8');
const T0 = Date.now(); let fail = 0; const ok = (n, c, extra) => { console.log(c ? '✓' : '✗', n, extra ?? '', process.env.TIMING ? ((Date.now() - T0) / 1000).toFixed(1) + 's' : ''); if(!c) fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jt-bk-'));

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  await ctx.addInitScript(d => { if(!sessionStorage.seeded) { localStorage.setItem('jt_v2', d); sessionStorage.seeded = 1; sessionStorage.jt_reminded = 1; } }, data);
  const p = await ctx.newPage(); const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  await p.goto(BASE); await p.waitForTimeout(800);
  const stored = () => p.evaluate(() => JSON.parse(localStorage.getItem('jt_v2')));
  const orig = await stored();
  const save = async (file) => { const f = path.join(tmp, file.suggestedFilename()); await file.saveAs(f); return f; };

  // ── Full backup from the dialog: same file as before ──
  await p.evaluate(() => showPage('settings'));
  await p.click('#page-settings button:has-text("Export JSON backup")');
  await p.waitForSelector('#backupModal:not(.hidden)');
  let dl = p.waitForEvent('download'); await p.click('#backupGo');
  const fullFile = await save(await dl);
  const full = JSON.parse(fs.readFileSync(fullFile, 'utf8'));
  ok('full backup keeps the usual file name', /^job-tracker-data-\d{4}-\d{2}-\d{2}\.json$/.test(path.basename(fullFile)), path.basename(fullFile));
  ok('full backup has every job and person', full.jobs.length === orig.jobs.length && full.persons.length === orig.persons.length && !full.backupScope);

  // ── Completed jobs only ──
  const nDone = orig.jobs.filter(j => j.status === 'complete').length;
  await p.click('#page-settings button:has-text("Export JSON backup")');
  await p.waitForSelector('#backupModal:not(.hidden)');
  await p.check('#backupStatuses input[value="complete"]');
  ok('choosing a status switches to a partial backup', await p.isChecked('input[name="bkScope"][value="status"]') && (await p.textContent('#backupGo')).includes(String(nDone)));
  dl = p.waitForEvent('download'); await p.click('#backupGo');
  const doneFile = await save(await dl);
  const done = JSON.parse(fs.readFileSync(doneFile, 'utf8'));
  ok('completed-only backup has only completed jobs', done.jobs.length === nDone && done.jobs.every(j => j.status === 'complete'), `${done.jobs.length}/${nDone}`);
  ok('partial backup includes persons and is marked partial', done.persons.length === orig.persons.length && done.backupScope && done.backupScope.statuses[0] === 'Completed');
  ok('partial backup file name says what it holds', /^job-tracker-completed-jobs-\d{4}-\d{2}-\d{2}\.json$/.test(path.basename(doneFile)), path.basename(doneFile));

  // Several statuses at once
  await p.click('#page-settings button:has-text("Export JSON backup")');
  await p.check('#backupStatuses input[value="cancelled"]');
  await p.check('#backupStatuses input[value="ongoing"]').catch(() => {});
  const want = orig.jobs.filter(j => ['cancelled', 'ongoing'].includes(j.status)).length;
  dl = p.waitForEvent('download'); await p.click('#backupGo');
  const multi = JSON.parse(fs.readFileSync(await save(await dl), 'utf8'));
  ok('multi-status backup (cancelled + ongoing)', multi.jobs.length === want && multi.jobs.every(j => ['cancelled', 'ongoing'].includes(j.status)), `${multi.jobs.length}/${want}`);

  const importFile = async (file, mode) => {
    await p.setInputFiles('#fileImport', file);
    await p.waitForSelector('#importModal:not(.hidden)');
    const def = await p.evaluate(() => document.querySelector('input[name="impMode"]:checked').value);
    if(mode) await p.check(`input[name="impMode"][value="${mode}"]`);
    await p.click('#importGo'); await p.waitForTimeout(500);
    return def;
  };

  // ── Merge a partial backup back in after deleting some completed jobs ──
  const removed = await p.evaluate(() => {
    const gone = JT.jobs.filter(j => j.status === 'complete').slice(0, 3).map(j => j.id);
    JT.jobs = JT.jobs.filter(j => !gone.includes(j.id)); save(); renderAll(); return gone;
  });
  const def = await importFile(doneFile);
  ok('partial backup suggests Merge by default', def === 'merge');
  let now = await stored();
  ok('merge brings back the deleted jobs', removed.every(id => now.jobs.some(j => j.id === id)) && now.jobs.length === orig.jobs.length, `${now.jobs.length}/${orig.jobs.length}`);
  ok('merge creates no duplicates', new Set(now.jobs.map(j => j.id)).size === now.jobs.length);
  const byId = new Map(orig.jobs.map(j => [j.id, JSON.stringify(j)]));
  ok('merge leaves other jobs unchanged', now.jobs.filter(j => !removed.includes(j.id)).every(j => byId.get(j.id) === JSON.stringify(j)));
  ok('merge offers Undo in Settings', await p.isVisible('#undoImportBox'));

  // ── Merging the full backup into the same data changes nothing ──
  await importFile(fullFile, 'merge');
  now = await stored();
  ok('merging the same data adds nothing', now.jobs.length === orig.jobs.length && now.persons.length === orig.persons.length && now.upcomingJobs.length === orig.upcomingJobs.length);

  // ── A copy from elsewhere with different ids: matched by job number / vessel / scope ──
  const other = JSON.parse(JSON.stringify(full));
  other.jobs.forEach(j => { j.id += 100000; if(j.parentJobId) j.parentJobId += 100000; });
  other.persons.forEach(x => { x.id += 100000; });
  const extra = { ...other.jobs[0], id: 999999, jobNumber: 'MERGE-NEW', vesselName: 'MERGED VESSEL', jobScope: 'Old job from backup', status: 'complete', isRework: false, parentJobId: null, revisionNumber: null };
  const rework = { ...other.jobs[1], id: 999998, jobNumber: 'MERGE-NEW', vesselName: 'MERGED VESSEL', jobScope: 'Old job from backup', revisionNumber: '1', isRework: true, parentJobId: 999999, status: 'rework completed' };
  other.jobs.push(extra, rework);
  other.persons.push({ ...other.persons[0], id: 999997, name: 'New Person From Backup' });
  const otherFile = path.join(tmp, 'other-device.json'); fs.writeFileSync(otherFile, JSON.stringify(other));
  await importFile(otherFile, 'merge');
  now = await stored();
  const added = now.jobs.filter(j => j.jobNumber === 'MERGE-NEW');
  ok('different ids: only the new jobs are added', now.jobs.length === orig.jobs.length + 2 && added.length === 2, `${now.jobs.length}`);
  const nj = added.find(j => !j.isRework), nr = added.find(j => j.isRework);
  ok('added rework still points to its original job', nr && nj && nr.parentJobId === nj.id);
  ok('new person is added, existing persons not duplicated', now.persons.length === orig.persons.length + 1);
  ok('all ids stay unique', new Set([...now.jobs, ...now.persons, ...now.upcomingJobs].map(x => x.id)).size === now.jobs.length + now.persons.length + now.upcomingJobs.length);

  // ── A job edited later in the file is updated; an older copy never overwrites ──
  const target = now.jobs.find(j => j.status !== 'complete') || now.jobs[0];
  const edited = JSON.parse(JSON.stringify(full));
  const ej = edited.jobs.find(j => j.id === target.id);
  ej.remark = 'Edited later'; ej.updatedAt = '2999-01-01T00:00:00.000Z';
  const ek = edited.jobs.find(j => j.id !== target.id);
  ek.remark = 'Older edit'; ek.updatedAt = '2000-01-01T00:00:00.000Z';
  await p.evaluate(id => { const j = JT.jobs.find(x => x.id === id); j.updatedAt = '2020-01-01T00:00:00.000Z'; save(); }, ek.id);
  const editFile = path.join(tmp, 'edited.json'); fs.writeFileSync(editFile, JSON.stringify(edited));
  await importFile(editFile, 'merge');
  now = await stored();
  ok('newer copy in the file updates the job', now.jobs.find(j => j.id === target.id).remark === 'Edited later');
  ok('older copy in the file does not overwrite', now.jobs.find(j => j.id === ek.id).remark !== 'Older edit');

  // ── Replace still works, and Undo restores ──
  const before = await stored();
  const defFull = await importFile(doneFile, 'replace');
  now = await stored();
  ok('replace loads only the file', now.jobs.length === nDone);
  await p.evaluate(() => { undoLastImport(); });
  await p.click('#jtConfirm:not(.hidden) #jtConfirmOk'); await p.waitForTimeout(400);
  now = await stored();
  ok('undo after replace restores the previous data', now.jobs.length === before.jobs.length);
  await p.setInputFiles('#fileImport', fullFile); await p.waitForSelector('#importModal:not(.hidden)');
  ok('full backup suggests Replace by default', await p.evaluate(() => document.querySelector('input[name="impMode"]:checked').value) === 'replace');
  await p.click('#importModal .btn:has-text("Cancel")'); await p.waitForTimeout(300);
  ok('cancel leaves the data alone', (await stored()).jobs.length === before.jobs.length);

  ok('no runtime errors', errs.length === 0, errs.join(' | '));
  await b.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(fail ? `${fail} failure(s)` : 'All backup/merge checks passed');
  process.exit(fail ? 1 : 0);
})();
