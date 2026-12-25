const DEFAULT={learningProject:'专注学习，自我提升',choreProject:'杂活',lifeProject:'生活',entertainmentProject:'娱乐',sleepProject:'睡眠'};
// 会读取项目主题色的分类；其余分类（未记录、今日还剩、待分类）没有对应项目，使用固定色。
const PROJECT_KINDS=['sleep','learning','chore','life','entertainment'];
const FALLBACK={sleep:'#3c4a5f',unrecorded:'#9aa0a6',learning:'#4388cf',chore:'#77acd9',life:'#4e9d71',entertainment:'#8bc69b',remaining:'#d0d4d8',unclassified:'#a878b7'};
const BATTERY_HEIGHT=420;
let data=null;let now=Date.now();let lastHtml='';let trendCache={sig:'',html:''};
const labels={learning:'专注学习',chore:'杂活',life:'生活',entertainment:'娱乐',sleep:'睡眠',unclassified:'待分类'};
const $=s=>document.querySelector(s);const esc=v=>String(v).replace(/[&<>'"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));
function fmt(ms){const n=Math.max(0,Math.floor(Math.round(ms)/60000)),h=Math.floor(n/60),m=n%60;return h?`${h}h ${String(m).padStart(2,'0')}min`:`${m}min`}
function dayMs(t,k){const v=t.timeSpentOnDay?.[k];if(typeof v==='number')return Math.max(0,v);if(Array.isArray(v))return v.reduce((s,x)=>s+Math.max(0,(x?.e||0)-(x?.s||0)),0);return 0}
// 父任务按天汇总子任务。先从下往上合并，明细和趋势图只统计一次。
// 子任务缺失或同步尚未完成时，只保留汇总中尚未被子任务覆盖的部分。
function accountingTasks(input, readMs) {
  const tasks = new Map(input.filter(t => t?.id).map(t => [t.id, t]));
  const children = new Map();
  function link(parent, child) {
    if (!tasks.has(parent) || !tasks.has(child) || parent === child) return;
    if (!children.has(parent)) children.set(parent, new Set());
    children.get(parent).add(child);
  }
  for (const t of tasks.values()) {
    link(t.parentId, t.id);
    for (const id of t.subTaskIds || []) {
      const parent = tasks.get(id)?.parentId;
      if (!parent || parent === t.id) link(t.id, id);
    }
  }
  const covered = new Map();
  const result = new Map(tasks);
  function visit(id) {
    if (covered.has(id)) return covered.get(id);
    const task = tasks.get(id);
    const sums = new Map();
    covered.set(id, sums);
    for (const child of children.get(id) || []) {
      for (const [day, ms] of visit(child)) sums.set(day, (sums.get(day) || 0) + ms);
    }
    const residual = {};
    for (const day of Object.keys(task.timeSpentOnDay || {})) {
      const ms = readMs(task, day);
      const accounted = sums.get(day) || 0;
      if (ms > accounted) {
        residual[day] = ms - accounted;
        sums.set(day, ms);
      }
    }
    if (children.has(id)) {
      if (Object.keys(residual).length) {
        result.set(id, {...task, title: `${task.title}（子任务未覆盖）`, timeSpentOnDay: residual});
      } else result.delete(id);
    }
    return sums;
  }
  for (const id of children.keys()) visit(id);
  return [...result.values()];
}

// 项目名匹配：先精确相等，再允许「配置名是实际项目名的前缀」。
// 实际项目名常带补充说明（例如「杂活、不属于自我管理的生活部分…」），精确匹配会漏掉。
function prefixMatch(title,name){if(!name||!title)return false;return title.trim().toLowerCase().startsWith(name.trim().toLowerCase())}
function findProject(projects,name){if(!name)return null;const list=(projects||[]).filter(p=>typeof p?.title==='string');return list.find(p=>p.title===name)||list.find(p=>prefixMatch(p.title,name))||null}
function parseColor(value){if(typeof value!=='string')return null;const s=value.trim();let m=/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s);if(m){let h=m[1];if(h.length===3)h=h.split('').map(x=>x+x).join('');return[parseInt(h.slice(0,2),16),parseInt(h.slice(2,4),16),parseInt(h.slice(4,6),16)]}m=/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(s);return m?[Number(m[1]),Number(m[2]),Number(m[3])]:null}
// 底色亮时用深色字，底色暗时用浅色字，保证条内文字可读。
function inkFor(color){const rgb=parseColor(color);if(!rgb)return'rgba(255,255,255,.95)';const[r,g,b]=rgb.map(v=>{const c=v/255;return c<=0.03928?c/12.92:Math.pow((c+0.055)/1.055,2.4)});return 0.2126*r+0.7152*g+0.0722*b>0.3?'rgba(0,0,0,.82)':'rgba(255,255,255,.95)'}
function palette(projects,cfg){const out={...FALLBACK};for(const kind of PROJECT_KINDS){const c=findProject(projects,cfg[kind+'Project'])?.theme?.primary;if(typeof c==='string'&&c.trim())out[kind]=c.trim()}return out}
function classify(t,ps,cfg){const p=ps[t.projectId]?.title||'',title=(t.title||'').trim(),s=`${p} ${title}`.toLowerCase();const rules=[['sleep',cfg.sleepProject],['learning',cfg.learningProject],['chore',cfg.choreProject],['life',cfg.lifeProject],['entertainment',cfg.entertainmentProject]];for(const[k,n]of rules)if(n&&p===n)return k;if(/睡眠|睡觉|午睡/.test(s))return'sleep';for(const[k,n]of rules)if(prefixMatch(p,n))return k;if(/娱乐|刷视频|游戏|看剧/.test(s))return'entertainment';if(/杂活|家务|洗漱|吃饭|洗澡/.test(s))return'life';return'unclassified'}
function stats(){const cfg={...DEFAULT,...(data.config||{})},ps=Object.fromEntries(data.projects.map(p=>[p.id,p])),tasks=accountingTasks(data.tasks,dayMs),rows=tasks.map(t=>({t,ms:dayMs(t,data.todayStr),kind:classify(t,ps,cfg)})).filter(x=>x.ms>0),total={sleep:0,learning:0,chore:0,life:0,entertainment:0,unclassified:0};rows.forEach(x=>total[x.kind]+=x.ms);const d=new Date(now);d.setHours(0,0,0,0);const elapsed=Math.min(86400000,Math.max(0,now-d.getTime())),recorded=Object.values(total).reduce((a,b)=>a+b,0);return{cfg,rows,total,elapsed,recorded,unrecorded:Math.max(0,elapsed-recorded),remaining:Math.max(0,86400000-elapsed),projects:data.projects,palette:palette(data.projects,cfg),trend:buildTrend(tasks,ps,cfg)}}
// 每日「专注学习 + 杂活」用时。只统计有计时记录的日期；完全没有记录的日期不补零，
// 避免把「没开计时」误读成「当天零投入」。
function buildTrend(tasks,ps,cfg){const tracked=new Set(),sums=new Map();for(const t of tasks){const tod=t?.timeSpentOnDay;if(!tod||typeof tod!=='object')continue;const keys=Object.keys(tod);if(!keys.length)continue;const kind=classify(t,ps,cfg);for(const k of keys){tracked.add(k);if(kind!=='learning'&&kind!=='chore')continue;const ms=dayMs(t,k);if(ms>0)sums.set(k,(sums.get(k)||0)+ms)}}return{sorted:[...tracked].sort().map(date=>({date,ms:sums.get(date)||0}))}}
function taskRows(st,k){return st.rows.filter(x=>x.kind===k).sort((a,b)=>b.ms-a.ms).map(x=>`<div class="task"><span>【${esc(x.t.title||'未命名任务')}】</span><span>${fmt(x.ms)}</span></div>`).join('')||'<div class="task muted">暂无记录</div>'}
function group(st,title,ks){const total=ks.reduce((s,k)=>s+st.total[k],0);return`<section class="group"><div class="group-title"><span>${title}</span><span>${fmt(total)}</span></div>${ks.map(k=>`<div class="cat-title"><span>${labels[k]}</span><span>${fmt(st.total[k])}</span></div>${taskRows(st,k)}`).join('')}</section>`}
function bar(st){const seg=[['sleep','睡眠',st.total.sleep],['unrecorded','未记录',st.unrecorded],['learning','专注学习',st.total.learning],['chore','杂活',st.total.chore],['life','生活',st.total.life],['entertainment','娱乐',st.total.entertainment],['unclassified','待分类',st.total.unclassified],['remaining','今日还剩',st.remaining]];return`<div class="battery-side"><div class="battery" style="--battery-height:${BATTERY_HEIGHT}px"><div class="bar">${seg.map(([k,l,v])=>{const value=fmt(v),color=st.palette[k];return`<div class="seg" data-ms="${v}" data-label="${esc(l)}" data-value="${esc(value)}" data-color="${esc(color)}" style="flex-basis:${v/86400000*100}%;background:${esc(color)};--seg-ink:${inkFor(color)}" title="${esc(l)} ${esc(value)}"><div class="seg-text"><span>${esc(l)}</span><span>${esc(value)}</span></div></div>`}).join('')}</div><div class="callouts"></div></div><div class="muted legend">总高 = 24 小时</div></div>`}
// 条内放得下文字就显示，放不下就隐藏文字并在右侧用箭头引出标注。
function layoutBattery(){const battery=document.querySelector('.battery');if(!battery)return;const bar=battery.querySelector('.bar'),layer=battery.querySelector('.callouts');if(!bar||!layer)return;const barRect=bar.getBoundingClientRect(),items=[];bar.querySelectorAll('.seg').forEach(seg=>{const ms=Number(seg.dataset.ms)||0,text=seg.querySelector('.seg-text'),needed=text?text.getBoundingClientRect().height+4:0,rect=seg.getBoundingClientRect(),fits=ms>0&&rect.height>=needed;seg.classList.toggle('label-hidden',!fits);if(ms>0&&!fits)items.push({top:rect.top-barRect.top+rect.height/2,label:seg.dataset.label,value:seg.dataset.value,color:seg.dataset.color})});items.sort((a,b)=>a.top-b.top);const gap=26,maxTop=Math.max(gap/2,barRect.height-gap/2);let prev=-Infinity;items.forEach(i=>{if(i.top<prev+gap)i.top=prev+gap;prev=i.top});if(items.length&&items[items.length-1].top>maxTop)items[items.length-1].top=maxTop;for(let i=items.length-2;i>=0;i--)if(items[i].top>items[i+1].top-gap)items[i].top=items[i+1].top-gap;layer.innerHTML=items.map(i=>`<div class="callout" style="top:${Math.round(i.top)}px"><i class="callout-leader"></i><span class="callout-dot" style="background:${esc(i.color)}"></span><span class="callout-text"><b>${esc(i.label)}</b><em>${esc(i.value)}</em></span></div>`).join('')}
function hourTick(v){return Number.isInteger(v)?`${v}h`:`${v.toFixed(1)}h`}
function trendSvg(days,width,color){const H=190,pad={l:36,r:14,t:18,b:26},plotW=Math.max(40,width-pad.l-pad.r),plotH=H-pad.t-pad.b,maxMs=Math.max(...days.map(d=>d.ms)),maxH=Math.max(2,Math.ceil(maxMs/3600000/2)*2),yMax=maxH*3600000,times=days.map(d=>Date.parse(`${d.date}T00:00:00`)),t0=times[0],t1=times[times.length-1],xOf=i=>t1===t0?pad.l+plotW/2:pad.l+(times[i]-t0)/(t1-t0)*plotW,yOf=ms=>pad.t+plotH-(ms/yMax)*plotH,baseY=pad.t+plotH,parts=[];for(let i=0;i<=4;i++){const v=maxH*i/4,y=yOf(v*3600000);parts.push(`<line class="trend-grid" x1="${pad.l}" y1="${y.toFixed(1)}" x2="${pad.l+plotW}" y2="${y.toFixed(1)}"/>`);parts.push(`<text class="trend-tick" x="${pad.l-5}" y="${(y+3).toFixed(1)}" text-anchor="end">${hourTick(v)}</text>`)}parts.push(`<line class="trend-axis" x1="${pad.l}" y1="${baseY}" x2="${pad.l+plotW}" y2="${baseY}"/>`);
// 中断超过一天的区间不连线，避免把没有记录的日子读成连续下降。
const runs=[];let run=[];days.forEach((d,i)=>{if(i>0&&times[i]-times[i-1]>86400000*1.5){if(run.length>1)runs.push(run);run=[]}run.push(`${xOf(i).toFixed(1)},${yOf(d.ms).toFixed(1)}`)});if(run.length>1)runs.push(run);runs.forEach(r=>parts.push(`<polyline class="trend-line" stroke="${esc(color)}" points="${r.join(' ')}"/>`));const radius=days.length>60?1.5:2.5;days.forEach((d,i)=>parts.push(`<circle class="trend-point" cx="${xOf(i).toFixed(1)}" cy="${yOf(d.ms).toFixed(1)}" r="${radius}" fill="${esc(color)}"><title>${esc(d.date)} · ${esc(fmt(d.ms))}</title></circle>`));const maxIdx=days.reduce((best,d,i)=>d.ms>days[best].ms?i:best,0);[...new Set([maxIdx,days.length-1])].forEach(i=>{const x=xOf(i),anchor=x>pad.l+plotW-24?'end':x<pad.l+24?'start':'middle';parts.push(`<text class="trend-value" x="${x.toFixed(1)}" y="${Math.max(10,yOf(days[i].ms)-6).toFixed(1)}" text-anchor="${anchor}">${esc(fmt(days[i].ms))}</text>`)});const maxLabels=Math.max(2,Math.min(days.length,Math.floor(plotW/56))),step=days.length<=maxLabels?1:Math.ceil((days.length-1)/(maxLabels-1)),idxs=[];for(let i=0;i<days.length;i+=step)idxs.push(i);const last=days.length-1;if(idxs[idxs.length-1]!==last){if(xOf(last)-xOf(idxs[idxs.length-1])>=40)idxs.push(last);else idxs[idxs.length-1]=last}idxs.forEach(i=>parts.push(`<text class="trend-tick" x="${xOf(i).toFixed(1)}" y="${H-8}" text-anchor="middle">${esc(days[i].date.slice(5))}</text>`));return`<svg viewBox="0 0 ${width} ${H}" width="${width}" height="${H}" role="img" aria-label="每日专注学习与杂活用时趋势">${parts.join('')}</svg>`}
function renderTrend(st){const body=$('.trend-body'),caption=$('.trend-caption');if(!body||!caption)return;const days=st.trend.sorted,width=Math.max(280,Math.round(body.clientWidth||320)),sig=`${width}|${days.map(d=>`${d.date}:${d.ms}`).join(',')}`;
// render() 可能因轮询刷新而重建整棵 DOM。缓存只代表数据没变，
// 不能据此跳过新 DOM 的首次绘制，否则折线图会出现一瞬间后消失。
if(body.dataset.trendSig===sig&&body.querySelector('svg'))return;
trendCache.sig=sig;body.dataset.trendSig=sig;
if(!days.length){body.innerHTML='<div class="muted">暂无历史计时记录</div>';caption.textContent='';return}const total=days.reduce((s,d)=>s+d.ms,0);caption.textContent=`${days[0].date} 至 ${days[days.length-1].date} · 有记录 ${days.length} 天 · 日均 ${fmt(total/days.length)}`;body.innerHTML=trendSvg(days,width,st.palette.learning)}
function render(){if(!data)return;const st=stats(),active=data.currentTaskId?'正在计时':'当前没有计时任务';const html=`<div class="head"><div><h1>柳比歇夫计时</h1><div class="muted">${data.todayStr} · ${active}</div></div><div class="actions"><button id="refresh">↻</button></div></div><div class="summary"><div class="metric"><span class="muted">已记录</span><b>${fmt(st.recorded)}</b></div><div class="metric"><span class="muted">未记录</span><b>${fmt(st.unrecorded)}</b></div><div class="metric"><span class="muted">今日还剩</span><b>${fmt(st.remaining)}</b></div></div><div class="layout"><div>${group(st,'专注学习 + 杂活',['learning','chore'])}${group(st,'生活（除睡眠）+ 娱乐',['life','entertainment'])}<section class="group"><div class="group-title"><span>睡眠</span><span>${fmt(st.total.sleep)}</span></div>${taskRows(st,'sleep')}</section>${st.total.unclassified?`<section class="group"><div class="group-title"><span>待分类</span><span>${fmt(st.total.unclassified)}</span></div>${taskRows(st,'unclassified')}</section>`:''}</div>${bar(st)}</div><section class="trend"><div class="trend-title">每日专注学习 + 杂活</div><div class="trend-caption muted"></div><div class="trend-body"></div></section><details class="settings"><summary>分类设置</summary><div class="muted">按项目名称匹配：先精确相等，再允许配置名是实际项目名的前缀。关键词只作兜底。</div><div class="settings-grid">${[['learningProject','专注学习'],['choreProject','杂活'],['lifeProject','生活'],['entertainmentProject','娱乐'],['sleepProject','睡眠']].map(([k,l])=>`<label>${l}<select data-key="${k}"><option value="">未设置</option>${st.projects.map(p=>`<option value="${esc(p.title)}" ${st.cfg[k]===p.title?'selected':''}>${esc(p.title)}</option>`).join('')}</select></label>`).join('')}</div></details>`;
// 内容没变就不重建 DOM：保留滚动位置、设置折叠状态和图表悬停提示。
if(html===lastHtml)return;lastHtml=html;$('#app').innerHTML=html;$('#refresh').onclick=load;document.querySelectorAll('select[data-key]').forEach(e=>e.onchange=async()=>{const cfg={...st.cfg,[e.dataset.key]:e.value};await fetch('/api/config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(cfg)});await load()});requestAnimationFrame(()=>{layoutBattery();renderTrend(st)})}
window.addEventListener('resize',()=>{if(!data)return;const st=stats();layoutBattery();renderTrend(st)});
async function load(){try{data=await fetch('/api/snapshot',{cache:'no-store'}).then(r=>{if(!r.ok)throw Error('服务读取失败');return r.json()});now=Date.now();render()}catch(e){lastHtml='';$('#app').innerHTML=`<p>读取失败：${esc(e.message)}</p>`}}
load();setInterval(load,3000);setInterval(()=>{now=Date.now();if(data)render()},1000);
