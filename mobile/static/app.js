'use strict';
const API = window.PluginAPI;
const DAY = 86400000;
const DEFAULT_CONFIG = {
  learningProject: '专注学习，自我提升', choreProject: '杂活', lifeProject: '生活',
  entertainmentProject: '娱乐', sleepProject: '睡眠',
};
const labels = {learning:'专注学习', chore:'杂活', life:'生活', entertainment:'娱乐', sleep:'睡眠', unclassified:'待分类'};
const kinds = Object.keys(DEFAULT_CONFIG).map(key => key.slice(0,-7));
const colors = {sleep:'#3c4a5f', unrecorded:'#9aa0a6', learning:'#4388cf', chore:'#77acd9',
  life:'#4e9d71', entertainment:'#8bc69b', remaining:'#d0d4d8', unclassified:'#a878b7'};
const $ = selector => document.querySelector(selector);
const esc = value => String(value).replace(/[&<>'"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));
const taskTitle = t => String(t?.title || '').trim() || '未命名任务';
const normalize = s => typeof s === 'string' ? s.trim().toLowerCase() : '';
const values = v => Array.isArray(v) ? v : Object.values(v || {});
const has = (obj,key) => Object.prototype.hasOwnProperty.call(obj,key);
let data, config = {...DEFAULT_CONFIG}, selected = '', current, model, lastStats;

function formatDuration(ms) {
  const n = Math.max(0, Math.floor(ms / 60000));
  return n >= 60 ? `${Math.floor(n/60)}h ${String(n%60).padStart(2,'0')}min` : `${n}min`;
}
function dateKey(d) {
  return [String(d.getFullYear()).padStart(4,'0'), String(d.getMonth()+1).padStart(2,'0'), String(d.getDate()).padStart(2,'0')].join('-');
}
function validDay(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(s)) return false;
  const d = new Date(s+'T00:00:00Z');
  return Number.isFinite(+d) && d.toISOString().slice(0,10) === s;
}
function shift(day,n) { return new Date(Date.parse(day+'T00:00:00Z') + n*DAY).toISOString().slice(0,10); }
function readConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('分类配置无效');
  const cfg = {...DEFAULT_CONFIG};
  for (const key of Object.keys(cfg)) {
    if (has(raw,key)) {
      if (typeof raw[key] !== 'string') throw Error('分类项目名称无效');
      cfg[key] = raw[key].trim();
    }
  }
  return cfg;
}
// 同一任务同一天的起止区间按并集计算。不同任务即使同长也独立保留。
function duration(value, report) {
  if (Number.isSafeInteger(value) && value >= 0) return value;
  if (!Array.isArray(value)) { report(); return 0; }
  const spans = [];
  for (const x of value) {
    if (!Number.isSafeInteger(x?.s) || !Number.isSafeInteger(x?.e) || x.s < 0 || x.e < x.s) { report(); continue; }
    spans.push(x);
  }
  spans.sort((a,b) => a.s-b.s);
  let end=0, ms=0;
  for (const x of spans) {
    ms += Math.max(0, x.e-Math.max(end,x.s));
    end = Math.max(end,x.e);
  }
  return ms;
}
function matches(title, name) { return !!normalize(name) && normalize(title).startsWith(normalize(name)); }
function findProject(projects, name) {
  if (!name) return null;
  const list = Object.values(projects);
  return list.find(p => normalize(p.title) === normalize(name)) || list.find(p => matches(p.title,name));
}
function classify(t, projects, cfg) {
  const project = normalize(projects[t.projectId]?.title);
  const rules = kinds.filter(k => matches(project, cfg[k+'Project']))
    .sort((a,b) => cfg[b+'Project'].length - cfg[a+'Project'].length);
  const name = taskTitle(t);
  // 生活项目内的睡觉、午睡单列，避免选择生活项目全名后改变统计结果。
  if (rules[0] === 'life' && /睡眠|睡觉|午睡/.test(name)) return 'sleep';
  if (rules.length) return rules[0];
  const text = project+' '+name;
  if (/睡眠|睡觉|午睡/.test(text)) return 'sleep';
  if (/娱乐|刷视频|游戏|看剧/.test(text)) return 'entertainment';
  if (/杂活/.test(text)) return 'chore';
  if (/家务|洗漱|吃饭|洗澡/.test(text)) return 'life';
  return 'unclassified';
}
function safeColor(raw) {
  if (typeof raw !== 'string') return null;
  const c = raw.trim();
  if (/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(c)) return c;
  const m = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*(?:0?\.\d+|[01])\s*)?\)$/i.exec(c);
  return m && m.slice(1).every(x=>+x<=255) ? '#'+m.slice(1).map(x=>(+x).toString(16).padStart(2,'0')).join('') : null;
}
function inkFor(color) {
  const h = color.length===4 ? color.slice(1).split('').map(x=>x+x).join('') : color.slice(1);
  const [r,g,b] = h.match(/../g).map(x=>parseInt(x,16)/255).map(v=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4);
  return 0.2126*r + 0.7152*g + 0.0722*b > 0.179 ? '#000' : '#fff';
}

// 每个子任务只归入一个父任务。先采用有效 parentId，再用单向列表补齐。
// 从叶子向上汇总，避免层级过深时递归溢出。环内的归属不可信，保留原值并提示。
function accountingTasks(tasks, issues) {
  const parent = new Map(), counts = new Map(), sums = new Map(), result = new Map();
  for (const [id,t] of tasks) {
    if (t.parentId === id) issues.add('发现任务自引用');
    else if (tasks.has(t.parentId)) parent.set(id,t.parentId);
    counts.set(id,0);
  }
  for (const [id,t] of tasks) {
    if (!Array.isArray(t.subTaskIds)) continue;
    for (const c of t.subTaskIds) {
      if (!tasks.has(c) || c===id) continue;
      if (!parent.has(c)) parent.set(c,id);
      else if (parent.get(c)!==id) issues.add('存在冲突的父子关系，已按单一父任务统计');
    }
  }
  for (const id of parent.values()) counts.set(id,counts.get(id)+1);
  const queue = [...tasks.keys()].filter(id=>!counts.get(id));
  function settle(id, propagate) {
    const task=tasks.get(id), children=sums.has(id), subtotal=sums.get(id) || new Map();
    const daily = Object.create(null);
    for (const [day,value] of Object.entries(task.timeSpentOnDay || {})) {
      if (!validDay(day)) { issues.add('已忽略无效日期'); continue; }
      const ms=duration(value,()=>issues.add('已忽略异常计时值或不完整区间'));
      const covered=subtotal.get(day) || 0;
      if (ms>covered) { daily[day]=ms-covered; subtotal.set(day,ms); }
    }
    if (Object.keys(daily).length) result.set(id,{...task,timeSpentOnDay:daily,residual:children});
    const p=parent.get(id);
    if (propagate && p) {
      if (!sums.has(p)) sums.set(p,new Map());
      const target=sums.get(p);
      for (const [day,ms] of subtotal) target.set(day,(target.get(day)||0)+ms);
      counts.set(p,counts.get(p)-1);
      if (!counts.get(p)) queue.push(p);
    }
    sums.delete(id);
  }
  for (let i=0;i<queue.length;i++) settle(queue[i],true);
  for (const [id,n] of counts) if (n) {
    issues.add('任务存在循环关联，相关记录可能重复'); settle(id,false);
  }
  return [...tasks.keys()].filter(id=>result.has(id)).map(id=>result.get(id));
}
function prepare(snapshot, cfg, cache) {
  const issues=new Set();
  const projects=Object.fromEntries(values(snapshot.projects).filter(p=>p?.id && typeof p.title==='string').map(p=>[p.id,p]));
  const tasks=new Map();
  for (const t of values(snapshot.archived)) if(t?.id) tasks.set(t.id,t);
  for (const t of values(snapshot.tasks)) if(t?.id) tasks.set(t.id,t);
  // 仅比较影响计算的字段。空闲轮询时复用逐日索引，标题、关系或历史补记变化也会使缓存失效。
  const relevant=[];
  for (const t of tasks.values()) {
    if (t.parentId || t.subTaskIds?.length || (t.timeSpentOnDay && Object.keys(t.timeSpentOnDay).length))
      relevant.push([t.id,t.parentId,t.subTaskIds,t.title,t.projectId,t.timeSpentOnDay]);
  }
  const signature=JSON.stringify([cfg,Object.values(projects).map(p=>[p.id,p.title,p.theme?.primary]),relevant]);
  if (cache?.signature===signature) return cache;
  const palette={...colors};
  for (const k of kinds) palette[k]=safeColor(findProject(projects,cfg[k+'Project'])?.theme?.primary) || colors[k];
  const byDay=new Map();
  for (const task of accountingTasks(tasks, issues)) {
    const kind=classify(task,projects,cfg);
    for (const [day,ms] of Object.entries(task.timeSpentOnDay)) {
      if (!byDay.has(day)) byDay.set(day,{rows:[],totals:Object.fromEntries(Object.keys(labels).map(k=>[k,0])),recorded:0});
      const d=byDay.get(day);
      d.rows.push({task,kind,ms}); d.totals[kind]+=ms; d.recorded+=ms;
    }
  }
  const days=[...byDay.keys()].sort().map(date=>{
    const t=byDay.get(date).totals;
    return {date,ms:t.learning+t.chore};
  });
  return {signature,projects,palette,byDay,days,issues:[...issues]};
}
function dayStats(m,snapshot,now,choice) {
  const offset=Number.isFinite(snapshot.startOfNextDayDiffMs) ? snapshot.startOfNextDayDiffMs : 0;
  const today=validDay(snapshot.todayStr) ? snapshot.todayStr : dateKey(new Date(now-offset));
  const day=validDay(choice) && choice<today ? choice : today;
  const past=day!==today;
  const start=new Date(today+'T00:00:00').getTime()+offset;
  const elapsed=past ? DAY : Math.min(DAY, Math.max(0,now-start));
  const {rows,totals,recorded}=m.byDay.get(day) || {rows:[],totals:Object.fromEntries(Object.keys(labels).map(k=>[k,0])),recorded:0};
  const days=m.days.filter(x=>x.date<=today);
  return {day,today,past,rows,totals,recorded,elapsed,remaining:DAY-elapsed,unrecorded:Math.max(0,elapsed-recorded),
    excess:Math.max(0,recorded-elapsed),projects:m.projects,palette:m.palette,trend:{days},issues:m.issues};
}
function buildStats(snapshot,now=Date.now()) {
  return dayStats(prepare(snapshot,readConfig(snapshot.config || config)),snapshot,now,selected);
}
function stats() { return buildStats(data); }
function hourTick(v) { return Number.isInteger(v) ? `${v}h` : `${v.toFixed(1)}h`; }
function trendSvg(days, width, palette, activeDay) {
  const H = 190, pad = {l: 36, r: 24, t: 18, b: 26};
  const plotW = Math.max(40, width - pad.l - pad.r), plotH = H - pad.t - pad.b;
  const maxMs = days.reduce((max,d)=>Math.max(max,d.ms),0);
  const maxH = Math.max(2, Math.ceil(maxMs / 3600000 / 2) * 2);
  const yMax = maxH * 3600000;
  const times = days.map(d => Date.parse(`${d.date}T00:00:00Z`));
  const t0 = times[0], t1 = times[times.length - 1];
  const xOf = i => t1 === t0 ? pad.l + plotW / 2 : pad.l + (times[i] - t0) / (t1 - t0) * plotW;
  const yOf = ms => pad.t + plotH - (ms / yMax) * plotH;
  const baseY = pad.t + plotH;
  const color = palette.learning;
  const parts = [];
  for (let i = 0; i <= 4; i++) {
    const v = maxH * i / 4, y = yOf(v * 3600000);
    parts.push(`<line class="trend-grid" x1="${pad.l}" y1="${y.toFixed(1)}" x2="${pad.l + plotW}" y2="${y.toFixed(1)}"/>`);
    parts.push(`<text class="trend-tick" x="${pad.l - 5}" y="${(y + 3).toFixed(1)}" text-anchor="end">${hourTick(v)}</text>`);
  }
  parts.push(`<line class="trend-axis" x1="${pad.l}" y1="${baseY}" x2="${pad.l + plotW}" y2="${baseY}"/>`);
  // 中断超过一天的区间不连线，避免把没有记录的日子读成连续下降。
  const runs = [];
  let run = [];
  days.forEach((d, i) => {
    if (i > 0 && times[i] - times[i - 1] > 86400000 * 1.5) { if (run.length > 1) runs.push(run); run = []; }
    run.push(`${xOf(i).toFixed(1)},${yOf(d.ms).toFixed(1)}`);
  });
  if (run.length > 1) runs.push(run);
  runs.forEach(r => parts.push(`<polyline class="trend-line" stroke="${esc(color)}" points="${r.join(' ')}"/>`));
  const radius = days.length > 60 ? 1.5 : 2.5;
  days.forEach((d, i) => {
    parts.push(`<circle class="trend-point${d.date===activeDay?' selected':''}" data-day="${d.date}" cx="${xOf(i).toFixed(1)}" cy="${yOf(d.ms).toFixed(1)}" r="${radius}" fill="${esc(color)}"><title>${esc(d.date)} · ${esc(formatDuration(d.ms))}</title></circle>`);
  });
  const maxIdx = days.reduce((best, d, i) => d.ms > days[best].ms ? i : best, 0);
  [...new Set([maxIdx, days.length - 1])].forEach(i => {
    const x = xOf(i);
    const last = days.length-1;
    if (i!==last && xOf(last)-x<95 && Math.abs(yOf(days[last].ms)-yOf(days[i].ms))<14) return;
    const anchor = x > pad.l + plotW - 40 ? 'end' : x < pad.l + 40 ? 'start' : 'middle';
    parts.push(`<text class="trend-value" x="${x.toFixed(1)}" y="${Math.max(10, yOf(days[i].ms) - 6).toFixed(1)}" text-anchor="${anchor}">${esc(formatDuration(days[i].ms))}</text>`);
  });
  const maxLabels = Math.max(2, Math.min(days.length, Math.floor(plotW / 56)));
  const step = days.length <= maxLabels ? 1 : Math.ceil((days.length - 1) / (maxLabels - 1));
  const idxs = [];
  for (let i = 0; i < days.length; i += step) {
    if (!idxs.length || xOf(i)-xOf(idxs[idxs.length-1])>=46) idxs.push(i);
  }
  const last = days.length - 1;
  if (idxs[idxs.length - 1] !== last) {
    if (xOf(last) - xOf(idxs[idxs.length - 1]) >= 46) idxs.push(last);
    else idxs[idxs.length - 1] = last;
  }
  idxs.forEach(i => parts.push(`<text class="trend-tick" x="${xOf(i).toFixed(1)}" y="${H - 8}" text-anchor="middle">${esc(days[i].date.slice(5))}</text>`));
  return `<svg viewBox="0 0 ${width} ${H}" width="${width}" height="${H}" role="img" aria-label="每日专注学习与杂活用时趋势">${parts.join('')}</svg>`;
}
function renderList(s, runningId) {
  const rows = kind => s.rows.filter(x=>x.kind===kind).sort((a,b)=>b.ms-a.ms).map(({task,ms})=>{
    const active=task.id===runningId && !s.past;
    const name=taskTitle(task)+(task.residual?'（子任务未覆盖）':'');
    return `<div class="task-row${active?' running':''}"><span class="task-name">${active?'● ':''}${esc(name)}</span><span class="task-time">${formatDuration(ms)}</span></div>`;
  }).join('') || '<div class="subtle task-row">暂无记录</div>';
  const group=(title,keys)=>`<section class="group"><div class="group-title"><span>${title}</span><span class="group-time">${formatDuration(keys.reduce((n,k)=>n+s.totals[k],0))}</span></div>${keys.map(k=>`<div class="category"><div class="category-title" style="--dot:${s.palette[k]}"><span>${labels[k]}</span><span class="category-time">${formatDuration(s.totals[k])}</span></div>${rows(k)}</div>`).join('')}</section>`;
  const single=k=>`<section class="group"><div class="group-title"><span>${labels[k]}</span><span class="group-time">${formatDuration(s.totals[k])}</span></div>${rows(k)}</section>`;
  return group('专注学习 + 杂活',['learning','chore'])+group('生活（除睡眠）+ 娱乐',['life','entertainment'])+single('sleep')+(s.totals.unclassified?single('unclassified'):'');
}
function renderBar(s) {
  const entries=[['sleep',s.totals.sleep],['unrecorded',s.unrecorded],...['learning','chore','life','entertainment','unclassified'].map(k=>[k,s.totals[k]]),['remaining',s.remaining]];
  const bar=entries.filter(([,ms])=>ms>0).map(([k,ms])=>{
    const label=labels[k] || (k==='remaining'?'今日还剩':'未记录');
    const color=s.palette[k], value=formatDuration(ms);
    // 超额时仅压缩各已记录分类的图形高度，明细、合计和剩余时间均不截断。
    const portion=s.excess && labels[k] ? ms*s.elapsed/s.recorded : ms;
    return `<div class="segment" data-label="${label}" data-value="${value}" data-color="${color}" style="flex-basis:${(portion/DAY*100).toFixed(6)}%;background:${color};--seg-ink:${inkFor(color)}" title="${label} ${value}"><div class="seg-text"><span>${label}</span><span>${value}</span></div></div>`;
  }).join('');
  return `<div class="battery-side"><div class="battery"><div class="bar">${bar}</div><div class="callouts"></div></div><div class="legend">24 小时 · 分类占比${s.excess?'（已缩放）':''}</div></div>`;
}
function layoutBattery() {
  const bar=$('.bar'); if (!bar) return;
  const box=bar.getBoundingClientRect(), layer=$('.callouts'), items=[];
  for (const seg of bar.children) {
    const rect=seg.getBoundingClientRect();
    const fits=rect.height>=seg.firstElementChild.getBoundingClientRect().height+4;
    seg.classList.toggle('label-hidden',!fits);
    if (!fits) items.push({...seg.dataset,anchor:rect.top-box.top+rect.height/2});
  }
  const gap=Math.min(30,box.height/Math.max(1,items.length));
  let prev=-gap/2;
  items.forEach(x=>{ x.top=Math.max(x.anchor,prev+gap); prev=x.top; });
  let next=box.height+gap/2;
  for (let i=items.length-1;i>=0;i--) { items[i].top=Math.min(items[i].top,next-gap); next=items[i].top; }
  layer.innerHTML=items.map(x=>`<div class="callout" style="top:${x.top}px"><i class="callout-leader"></i><span class="callout-dot" style="background:${x.color}"></span><span class="callout-text"><b>${esc(x.label)}</b><em>${esc(x.value)}</em></span></div>`).join('');
  items.forEach((item,i)=>{
    const leader=layer.children[i].firstElementChild;
    const delta=item.top-item.anchor;
    leader.style.transform=`skewY(${Math.atan2(delta,leader.offsetWidth)}rad)`;
  });
}
function change(selector,html) {
  const el=$(selector);
  if (el.lastMarkup===html) return false;
  el.innerHTML=html; el.lastMarkup=html; return true;
}
function text(selector,value) {
  const el=$(selector);
  if (el.textContent!==value) el.textContent=value;
  el.hidden=!value;
}
function renderTrend() {
  if (!lastStats) return;
  const s=lastStats, count=Number($('#range').value);
  const start=count ? shift(s.today,1-count) : '';
  const days=s.trend.days.filter(d=>d.date>=start);
  const body=$('.trend-body'), width=Math.max(250, Math.round(body.clientWidth || 540));
  const sig=JSON.stringify([width,days,s.palette.learning,s.day]);
  if (body.signature===sig) return;
  body.signature=sig;
  if (!days.length) {
    text('.trend-caption',''); change('.trend-body','<p class="subtle">所选范围暂无计时记录</p>'); return;
  }
  const total=days.reduce((n,d)=>n+d.ms,0);
  text('.trend-caption',`${days[0].date} 至 ${days.at(-1).date} · 有记录 ${days.length} 天 · 日均 ${formatDuration(total/days.length)}`);
  change('.trend-body',trendSvg(days,width,s.palette,s.day));
}
function settingsMarkup(projects) {
  const titles=[...new Set(Object.values(projects).map(p=>p.title.trim()).filter(Boolean))];
  return kinds.map(k=>{
    const key=k+'Project', value=config[key];
    const options=[...new Set(['',...titles,value])].map(name=>{
      const matched=findProject(projects,name);
      const note=!name || titles.includes(name) ? '' : matched ? ` → ${matched.title}` : '（未匹配）';
      return `<option value="${esc(name)}"${name===value?' selected':''}>${esc(name||'未设置')}${esc(note)}</option>`;
    }).join('');
    return `<label>${labels[k]}项目<select data-key="${key}">${options}</select></label>`;
  }).join('');
}
function show() {
  if (!model) return;
  const s=lastStats=dayStats(model,data,data.snapshotAt || data.serverTime || Date.now(),selected);
  $('#content').hidden=false;
  $('#date').max=s.today;
  if ($('#date').value!==s.day && document.activeElement!==$('#date')) $('#date').value=s.day;
  $('#today').disabled=$('#next').disabled=!s.past;
  const active=current?.id ? `正在计时 · ${taskTitle(current)}` : current===null ? '当前没有计时任务' : '用时随应用更新';
  text('#active',s.past ? `${s.day} · 历史记录` : `${s.today} · ${active}`);
  const warnings=[...(data.warnings || []),...s.issues];
  if (!API && data.todayStr!==dateKey(new Date(data.snapshotAt || data.serverTime || Date.now()))) warnings.push('设备日期与服务端不同，请核对时区或换日设置。');
  if (s.excess) warnings.push(`记录超出${s.past?'全天':'已过时间'} ${s.excess<60000?'不足 1 分钟':formatDuration(s.excess)}，请核对补记或重叠计时。分布图已按比例缩放，明细保留原值。`);
  if (!s.recorded) warnings.push(s.past ? '当天无计时记录，无法判断实际投入。' : '今天还没有计时记录。');
  text('#warning',warnings.join(' '));
  const metrics=[['已记录',s.recorded],['未记录',s.unrecorded],s.past?['专注学习 + 杂活',s.totals.learning+s.totals.chore]:['今日还剩',s.remaining]];
  change('.summary',metrics.map(([label,ms])=>`<div class="metric"><span class="subtle">${label}</span><strong>${s.past && !s.recorded && label!=='未记录'?'—':formatDuration(ms)}</strong></div>`).join(''));
  change('.groups',s.past && !s.recorded?'':renderList(s,current?.id));
  if (change('aside',renderBar(s))) layoutBattery();
  $('aside').classList.toggle('empty-day',!s.recorded);
  if (!saving) change('.setting-row',settingsMarkup(s.projects));
  renderTrend();
}

let saving=false, busy=false, pending=false, forcePending=false, initialized=false;
let archive=[], archiveStamp=0, reloadConfig=true, eventTimer, lastRequest=0, failures=0, configEpoch=0;
let lastSuccess=0, priorLiveIds=new Set(), nextArchiveRetry=0, configWarning='';
function timed(request,ms=12000) {
  let timeout;
  const limit=new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error('读取超时')),ms);});
  return Promise.race([request,limit]).finally(()=>clearTimeout(timeout));
}
async function webRequest(url,options={}) {
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),15000);
  try {
    const response=await fetch(url,{...options,signal:controller.signal,cache:'no-store'});
    if (!response.ok) throw Error(`服务返回 ${response.status}`);
    return await response.json();
  } finally { clearTimeout(timeout); }
}
async function loadSyncedConfig() {
  const read=API.loadSyncedData || API.loadPersistedData;
  if (!read) return;
  const epoch=configEpoch;
  try {
    const raw=await timed(read.call(API));
    if (epoch!==configEpoch || saving) return;
    config=readConfig(typeof raw==='string' && raw ? JSON.parse(raw) : raw || {});
    configWarning='';
  } catch { configWarning='分类设置读取失败，暂用上次设置或默认值。'; }
}
async function pluginSnapshot(force) {
  const warnings=[];
  const readSettings=(reloadConfig || force) && !saving;
  if (readSettings) reloadConfig=false;
  const [snap,ctx]=await Promise.all([
    timed(API.getAppState()),
    API.getDayContext ? timed(Promise.resolve().then(()=>API.getDayContext())).catch(()=>null) : null,
    readSettings ? loadSyncedConfig() : null,
  ]);
  if (configWarning) warnings.push(configWarning);
  if (API.getDayContext && !ctx) warnings.push('未读到换日设置，暂按本地日期统计。');
  if (!snap?.tasks || !snap?.projects) throw Error('任务或项目数据不完整');
  const live=values(snap.tasks);
  const ids=new Set(live.filter(t=>t?.id).map(t=>t.id));
  const removed=[...priorLiveIds].some(id=>!ids.has(id));
  if (API.getArchivedTasks) {
    if (force || (Date.now()>=nextArchiveRetry && (!archiveStamp || removed || Date.now()-archiveStamp>=15000))) {
      try {
        const rows=await timed(API.getArchivedTasks());
        if (!Array.isArray(rows)) throw Error('归档格式异常');
        archive=rows; archiveStamp=Date.now(); nextArchiveRetry=0;
      } catch { nextArchiveRetry=Date.now()+5000; }
    }
    if (nextArchiveRetry) warnings.push(archiveStamp?'归档更新失败，沿用上次归档。':'归档读取失败，统计可能不完整。');
  } else warnings.push('宿主未提供归档记录，统计可能不完整。');
  priorLiveIds=ids;
  return {...snap,...ctx,archived:archive,warnings,snapshotAt:Date.now()};
}
function validate(snap) {
  for (const key of ['tasks','projects']) {
    if (!snap?.[key] || typeof snap[key]!=='object') throw Error('任务或项目数据不完整');
  }
  if (snap.todayStr!=null && !validDay(snap.todayStr)) throw Error('日期异常');
  if (!API && (!validDay(snap.todayStr) || !Array.isArray(snap.tasks) || !Array.isArray(snap.projects))) throw Error('快照格式异常');
  if (snap.warnings && !Array.isArray(snap.warnings)) throw Error('快照警告格式异常');
  const stamp=snap.snapshotAt ?? snap.serverTime ?? Date.now();
  if (!Number.isFinite(stamp) || !Number.isFinite(+new Date(stamp))) throw Error('快照时间异常');
}
function stamp(time) { return new Date(time).toLocaleTimeString('zh-CN',{hour12:false}); }
async function refresh(force=false) {
  if (busy || saving) { pending=true; forcePending ||= force; return; }
  const readEpoch=configEpoch;
  if (document.hidden && !force) return;
  busy=true; lastRequest=Date.now();
  if (force) $('#refresh').disabled=true;
  try {
    const snap=API ? await pluginSnapshot(force) : await webRequest('/api/snapshot');
    if (readEpoch!==configEpoch || saving) { pending=true; return; }
    validate(snap);
    const cfg=API ? config : readConfig(snap.config || DEFAULT_CONFIG);
    const next=prepare(snap,cfg,model);
    if (!API || has(snap,'currentTaskId') || has(snap,'currentTask')) {
      const id=snap.currentTaskId || snap.currentTask?.id;
      current=id ? values(snap.tasks).find(t=>t?.id===id) || snap.currentTask || {id} : null;
    } else if (current?.id) current=(Array.isArray(snap.tasks) ? snap.tasks.find(t=>t?.id===current.id) : snap.tasks[current.id]) || null;
    data=snap; model=next; config=cfg;
    show();
    lastSuccess=snap.snapshotAt || snap.serverTime || Date.now(); failures=0;
    text('#status',`更新于 ${stamp(lastSuccess)}`);
    text('#problem','');
  } catch (error) {
    failures++;
    if (!lastSuccess) text('#active','');
    text('#problem',`读取失败${lastSuccess?'，保留 '+stamp(lastSuccess)+' 的数据，当前可能已过期':''}。将自动重试。`);
    console.warn('面板刷新失败',error?.name);
  } finally {
    busy=false; $('#refresh').disabled=false;
    if (pending && !saving) {
      const again=forcePending; pending=forcePending=false;
      queueMicrotask(()=>refresh(again));
    }
  }
}
function tick() {
  const interval=failures ? Math.min(30000,1000*(2**Math.min(5,failures))) : API ? 950 : 2950;
  if (!document.hidden && !busy && !saving && Date.now()-lastRequest>=interval) refresh();
}
function scheduleRefresh() {
  if (!eventTimer) eventTimer=setTimeout(()=>{eventTimer=null; refresh();},100);
}
async function saveSetting(event) {
  const el=event.target;
  if (!el.dataset.key || saving || !has(DEFAULT_CONFIG,el.dataset.key)) return;
  const next={...config,[el.dataset.key]:el.value};
  if (el.value && Object.values(next).filter(v=>normalize(v)===normalize(el.value)).length>1) {
    el.value=config[el.dataset.key]; text('#saved','这个项目已分配给另一分类，请先取消原分配。'); return;
  }
  saving=true; configEpoch++;
  const controls=[...document.querySelectorAll('select[data-key]')];
  controls.forEach(e=>e.disabled=true);
  try {
    if (API) {
      if (!API.persistDataSynced) throw Error('无法保存');
      await timed(API.persistDataSynced(JSON.stringify(next)));
    } else {
      const result=await webRequest('/api/config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({[el.dataset.key]:el.value})});
      if (!result?.ok) throw Error('保存失败');
      if (result.config) Object.assign(next,readConfig(result.config));
    }
    config=next; configWarning=''; text('#saved','分类设置已保存');
    model=prepare(data,config,model);
  } catch {
    text('#saved','分类保存未确认，请刷新后重试。');
  } finally {
    saving=false; controls.forEach(e=>e.disabled=false);
    $('.setting-row').lastMarkup=null;
    show(); scheduleRefresh();
  }
}
function choose(day) {
  if (!lastStats || !validDay(day)) return;
  selected=day<lastStats.today ? day : '';
  $('#date').value=selected || lastStats.today;
  show();
}
function init() {
  if (initialized) return;
  initialized=true;
  $('#refresh').onclick=()=>refresh(true);
  $('#prev').onclick=()=>choose(shift(lastStats.day,-1));
  $('#next').onclick=()=>choose(shift(lastStats.day,1));
  $('#today').onclick=()=>choose(lastStats.today);
  $('#date').onchange=e=>choose(e.target.value || lastStats.today);
  $('#range').onchange=renderTrend;
  $('.trend-body').onclick=e=>{
    const svg=$('.trend-body svg'); if (!svg) return;
    const point=e.target.closest('[data-day]');
    if (point) return choose(point.dataset.day);
    const box=svg.getBoundingClientRect();
    const x=(e.clientX-box.left)*svg.viewBox.baseVal.width/box.width;
    let best=14, match;
    for (const node of svg.querySelectorAll('[data-day]')) {
      const d=Math.abs(node.cx.baseVal.value-x);
      if (d<best) {best=d; match=node.dataset.day;}
    }
    if (match) choose(match);
  };
  $('.setting-row').onchange=saveSetting;
  text('#help','优先按项目全名或最长前缀匹配，生活项目中的睡觉、午睡单列。'+(API?'设置通过宿主同步。':'备用网页的设置单独保存。'));
  window.addEventListener('resize',()=>{layoutBattery();renderTrend();});
  document.addEventListener('visibilitychange',()=>{if (!document.hidden) refresh(true);});
  window.addEventListener('online',()=>refresh(true));
}
async function startPlugin() {
  init();
  if (!API?.getAppState) { text('#problem','请在 Super Productivity 内打开插件。'); return; }
  for (const name of ['TASK_CREATED','TASK_COMPLETE','TASK_UPDATE','TASK_DELETE','DATA_CHANGED','DAY_CHANGE','CURRENT_TASK_CHANGE','PERSISTED_DATA_CHANGED']) {
    if (!API.Hooks?.[name] || !API.registerHook) continue;
    try {
      Promise.resolve(API.registerHook(API.Hooks[name],p=>{
        if (name==='CURRENT_TASK_CHANGE') current=p?.current || null;
        if (name==='PERSISTED_DATA_CHANGED') reloadConfig=true;
        if (name==='DAY_CHANGE') archiveStamp=0;
        scheduleRefresh();
      })).catch(()=>{});
    } catch { /* 旧版宿主缺少事件时由轮询补读。 */ }
  }
  await refresh(); setInterval(tick,1000);
}
function load() { init(); return refresh(); }
load();setInterval(tick, 1000);
