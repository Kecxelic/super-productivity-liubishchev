const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const ctx=vm.createContext({window:{}});
vm.runInContext(readFileSync(join(__dirname,'../mobile/static/app.js'),'utf8').split('load();setInterval(')[0],ctx);
const day='2026-12-29', ms=60000;
const task=(id,n,fields={})=>({id,title:id,projectId:'a',timeSpentOnDay:{[day]:n},...fields});
const projects=[{id:'a',title:'杂活、日常'},{id:'b',title:'生活'},{id:'c',title:'娱乐'}];
const snap={projects,todayStr:day,tasks:[]};
function run(tasks,fields={},now=+new Date(day+'T12:00:00')){ return ctx.buildStats({...snap,tasks,...fields},now); }
test('残缺、倒置、非数值区间均忽略，同一任务的交叠区间取并集',()=>{
 const spans=[{e:1800000000000},{s:60,e:40},{s:1,e:'90'},null,{s:20,e:50},{s:0,e:40},{s:10,e:12}];
 const r=run([task('a',spans),task('b',NaN),task('c',-1),task('d',Infinity)]);
 assert.equal(r.recorded,50);assert.ok(r.issues.length);assert.equal(spans[0].s,undefined);
});
test('不把零值、非法日期和未来记录混入日均，生活记录日仍有真实零点',()=>{
 const r=run([task('a',1,{projectId:'b',timeSpentOnDay:{[day]:1,'2026-12-28':0,'2026-02-30':23,bad:4,'2026-12-30':10}})]);
 assert.equal(r.trend.days.length,1);assert.equal(r.trend.days[0].ms,0);
});
test('活动任务覆盖同 ID 归档，当前快照冻结时仍可计算',()=>{
 const live=Object.freeze(task('x',500));const r=run([live],{archived:[task('x',250),task('y',500)]});
 assert.equal(r.recorded,1000);
});
test('生活项目的睡觉单列，其他项目与最长匹配优先，杂活标题归杂活',()=>{
 const r=run([task('睡觉',10,{projectId:'b'}),task('午睡',20),task('杂活',30,{projectId:'z'}),task('阅读',40,{projectId:'d'})],{projects:[...projects,{id:'d',title:'杂活、论文资料'}],config:{learningProject:'杂活、论文'}});
 assert.equal(r.totals.sleep,10);assert.equal(r.totals.chore,50);assert.equal(r.totals.learning,40);
});
test('多父冲突时优先有效 parentId，环形关联提示并终止',()=>{
 const r=run([task('x',100,{subTaskIds:['c']}),task('y',200,{subTaskIds:['c']}),task('c',50,{parentId:'y'})]);
 assert.equal(r.recorded,300);assert.ok(r.issues.length);
 assert.ok(run([task('x',1,{parentId:'y'}),task('y',1,{parentId:'x'})]).issues.length);
});
test('深层父任务不会使调用栈溢出',()=>{
 const chain=Array.from({length:15000},(_,i)=>task(String(i),ms,{parentId:String(i-1)}));
 assert.equal(run(chain).recorded,ms);
});
test('跨午夜按宿主逻辑日计算，换日前两小时仍属于前一天',()=>{
 const now=+new Date('2026-12-30T02:00:00');const r=run([task('x',ms)],{startOfNextDayDiffMs:4*3600000},now);
 assert.equal(r.remaining,2*3600000);assert.equal(r.recorded,ms);
});
test('超额补记不丢时长，24 小时图不会截断尾部',()=>{
 const r=run([task('x',25*3600000)]);assert.equal(r.recorded,25*3600000);assert.equal(r.excess,13*3600000);
 const sum=[...ctx.renderBar(r).matchAll(/flex-basis:([\d.]+)%/g)].reduce((n,m)=>n+Number(m[1]),0);
 assert.ok(Math.abs(sum-100)<0.0001);
});
test('颜色只接受数值色，文本安全转义',()=>{
 assert.equal(ctx.safeColor('url(https://example.invalid/)'),null);assert.equal(ctx.safeColor('rgb(0, 128, 255)'),'#0080ff');
 assert.ok(!ctx.renderList(run([task('<b>甲</b>',ms)])).includes('<b>甲'));
});
test('历史补记使缓存失效，相同快照复用原索引',()=>{
 const data={...snap,tasks:[task('x',1)]},cfg=ctx.readConfig({});const a=ctx.prepare(data,cfg);
 assert.equal(ctx.prepare(data,cfg,a),a);data.tasks[0].timeSpentOnDay['2026-12-20']=20;
 assert.notEqual(ctx.prepare(data,cfg,a),a);
});
