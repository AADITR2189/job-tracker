/* Speed benchmark with a large data set (default 1,500 jobs), on a slowed-down CPU like a mid-range phone.
   Usage: node tests/perf.bench.js            (server on :8080)
          JOBS=3000 CPU=6 node tests/perf.bench.js
   Prints how long the common actions take (median of several runs, in ms) and the work behind them. */
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const BASE = process.env.BASE || 'http://localhost:8080/';
const N = Number(process.env.JOBS || 1500), CPU = Number(process.env.CPU || 4);

// ── Build a big, realistic data set from the sample backup ──
function bigData() {
  const src = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/sample-backup-v1.json'), 'utf8'));
  const persons = [];
  for(let i = 0; i < 24; i++) persons.push({ ...src.persons[i % src.persons.length], id: 100000 + i, name: `${src.persons[i % src.persons.length].name.split(' ')[0]} ${String.fromCharCode(65 + i)}` });
  const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const jobs = [];
  for(let i = 0; i < N; i++) {
    const t = src.jobs[i % src.jobs.length];
    const off = Math.round(rnd() * 500) - 400;
    const p = persons[i % persons.length];
    const j = { ...JSON.parse(JSON.stringify(t)), id: i + 1, jobNumber: `PF${String(i).padStart(5, '0')}`, vesselName: `${t.vesselName} ${i % 97}`,
      personInCharge: p.name, location: p.location, receiptDate: day(off - 3), plannedStartDate: day(off), startDate: t.startDate ? day(off) : t.startDate,
      targetDate: day(off + 5 + Math.round(rnd() * 20)), completionDate: t.completionDate ? day(off + 8) : t.completionDate,
      parentJobId: t.isRework ? Math.max(1, i - 3) : null };
    j.activityLog = Array.from({ length: 8 }, (_, k) => ({ t: new Date(Date.now() - (k + 1) * 86400000).toISOString(), f: 'status', a: 'planned', b: 'ongoing' }));
    jobs.push(j);
  }
  const upcomingJobs = Array.from({ length: 120 }, (_, i) => ({ ...src.upcomingJobs[0], id: 200000 + i, vesselName: `Upcoming ${i}`, personInCharge: persons[i % persons.length].name, plannedStartDate: day(i % 40) }));
  const holidays = Array.from({ length: 30 }, (_, i) => day(i * 12 - 180));
  const personHolidays = {}; persons.forEach((p, i) => { personHolidays[p.name] = [day(i), day(i + 30)]; });
  return { ...src, jobs, persons, upcomingJobs, holidays, personHolidays, exportDate: new Date().toISOString() };
}

(async () => {
  const data = JSON.stringify(bigData());
  const b = await chromium.launch();
  const results = {};
  for(const [tag, vp, mobile] of [['phone', { width: 390, height: 844 }, true], ['pc', { width: 1440, height: 900 }, false]]) {
    const ctx = await b.newContext({ viewport: vp, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block' });
    await ctx.addInitScript(d => { localStorage.setItem('jt_v2', d); sessionStorage.jt_reminded = 1; localStorage.setItem('jt_confetti_day', new Date().toDateString()); }, data);
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
    const cdp = await ctx.newCDPSession(p);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
    const r = results[tag] = {};
    const med = a => a.sort((x, y) => x - y)[Math.floor(a.length / 2)];

    // Open the app (until the dashboard is drawn and the main thread is free)
    const loads = [];
    for(let k = 0; k < 3; k++) {
      const t0 = Date.now();
      await p.goto(BASE, { waitUntil: 'load' });
      await p.waitForFunction(() => document.querySelector('.stat-card') && !document.getElementById('launch'), null, { timeout: 60000 }).catch(() => {});
      await p.evaluate(() => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0))));
      loads.push(Date.now() - t0);
    }
    r['open app'] = med(loads);
    await p.waitForTimeout(1500);   // lazy modules

    // In-page timings: run an action and wait for the next frame
    const time = (fn, arg, runs = 5) => p.evaluate(async ([src, arg, runs]) => {
      const f = new Function('arg', src); const out = [];
      for(let i = 0; i < runs; i++) {
        await new Promise(r => setTimeout(r, 50));
        const t0 = performance.now(); f(arg);
        await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
        out.push(performance.now() - t0);
      }
      out.sort((a, b) => a - b); return Math.round(out[Math.floor(out.length / 2)]);
    }, [fn, arg, runs]);

    r['edit a job (on Dashboard)'] = await time(`const j = JT.jobs[10]; j.remark = 'r' + Math.random(); save(); renderAll();`);
    r['open Jobs page'] = await time(`showPage('dashboard'); showPage('jobs');`);
    r['edit a job (on Jobs page)'] = await time(`const j = JT.jobs[10]; j.completionPercentage = (j.completionPercentage + 7) % 100; save(); renderAll();`);
    r['change % from the row'] = await time(`const j = JT.jobs.find(x => x.status === 'ongoing'); quickPctChange ? quickPctChange(j.id, (j.completionPercentage + 3) % 99) : 0;`).catch(() => 'n/a');
    r['search on Jobs page'] = await time(`const s = document.getElementById('jobSearch'); s.value = s.value === 'PF001' ? 'PF002' : 'PF001'; s.dispatchEvent(new Event('input', { bubbles: true })); renderJobsPage();`);
    await p.evaluate(() => { const s = document.getElementById('jobSearch'); s.value = ''; renderJobsPage(); });
    r['switch tab (All → Ongoing)'] = await time(`setJobTab(window.__t = window.__t === 'ongoing' ? 'all' : 'ongoing', null);`);
    await p.evaluate(() => setJobTab('all', null));
    r['open Planning page'] = await time(`showPage('dashboard'); showPage('planning');`);
    r['edit a job (on Planning)'] = await time(`const j = JT.jobs[10]; j.remark = 'r' + Math.random(); save(); renderAll();`);
    r['open Reports page'] = await time(`showPage('dashboard'); showPage('reports');`, null, 3);
    r['open Persons page'] = await time(`showPage('dashboard'); showPage('persons');`, null, 3);
    // Pieces of one change
    r['· save() alone'] = await time(`const j = JT.jobs[10]; j.remark = 'r' + Math.random(); save();`);
    r['· renderDashboard()'] = await time(`renderDashboard();`);
    r['· populate dropdowns'] = await time(`populatePersonDropdowns(); populatePersonFilter(); populatePlanPersonFilter();`);
    r['· renderUpcoming()'] = await time(`renderUpcoming();`);
    r['jobs rows in the page'] = await p.evaluate(() => { showPage('jobs'); return document.querySelectorAll('#jobsListWrap [id^="jcard-"]').length; });
    r.errors = errs.length ? errs.slice(0, 3).join(' | ') : 'none';
    await ctx.close();
  }
  await b.close();
  console.log(`\n${N} jobs, CPU slowed ${CPU}x (times in ms, median)`);
  const keys = Object.keys(results.phone);
  console.log('action'.padEnd(32), 'phone'.padStart(8), 'pc'.padStart(8));
  keys.forEach(k => console.log(k.padEnd(32), String(results.phone[k]).padStart(8), String(results.pc[k]).padStart(8)));
  if(process.env.OUT) fs.writeFileSync(process.env.OUT, JSON.stringify(results, null, 2));
})();
