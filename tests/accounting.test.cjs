const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const vm = require('node:vm');
const d = '2026-01-02', prev = '2026-01-01';
const task = (id, ms, extra = {}) => ({id, title:id, projectId:'p', timeSpentOnDay:{[d]:ms}, ...extra});
const projects = [{id:'p', title:'杂活'}, {id:'q', title:'生活'}];
for (const file of ['plugin/index.html', 'mobile/static/app.js']) {
  const plugin = file.startsWith('plugin');
  const source = readFileSync(join(__dirname, '..', file), 'utf8');
  const script = plugin ? source.split('<script>')[1].split('(async()=>{')[0] : source.split('load();setInterval(')[0];
  const context = vm.createContext({window:{addEventListener(){}}, document:{}});
  vm.runInContext(script, context);
  function compute(tasks) {
    const before = JSON.stringify(tasks);
    context.input = {tasks, projects, todayStr:d};
    const s = vm.runInContext(plugin ? 'buildStats({...input, projects:Object.fromEntries(input.projects.map(p=>[p.id,p]))})' : 'data=input;stats()', context);
    assert.equal(JSON.stringify(tasks),before);
    const rows = Array.from(s.rows, r=>[(r.task || r.t).id,r.ms]);
    const trend = Object.fromEntries((s.trend.days || s.trend.sorted).map(x=>[x.date,x.ms]));
    return {rows, trend, recorded:s.recorded, totals:s.totals || s.total};
  }
  test(file + ' 同时长的子任务、独立任务各计一次，父任务不重复计入',()=>{
    const s=compute([task('parent',120000,{subTaskIds:['a','b']}),task('a',60000,{parentId:'parent'}),task('b',60000,{parentId:'parent'}),task('other',60000)]);
    assert.deepEqual(s.rows,[['a',60000],['b',60000],['other',60000]]);
    assert.equal(s.recorded,180000);assert.equal(s.totals.chore,180000);assert.equal(s.trend[d],180000);
  });
  test(file + ' 跨日、多层、单向关联、部分缺失与汇总滞后',()=>{
    const s=compute([task('root',0,{subTaskIds:['p','absent'],timeSpentOnDay:{[prev]:100,[d]:90}}),task('p',20),task('leaf',0,{parentId:'p',timeSpentOnDay:{[d]:[{s:5,e:55}],[prev]:100}}),task('orphan',30,{parentId:'missing',projectId:'q'})]);
    assert.deepEqual(s.rows,[['root',40],['leaf',50],['orphan',30]]);
    assert.deepEqual(s.trend,{[prev]:100,[d]:90});assert.equal(s.recorded,120);assert.equal(s.totals.life,30);
  });
  test(file + ' 无子记录时保留汇总，随后计时更新不叠加旧值',()=>{
    const parent=task('p',3600000,{subTaskIds:['a']});
    assert.equal(compute([parent]).recorded,3600000);
    for(const ms of [3600000,3601000,3660000]){
      const s=compute([parent,task('a',ms,{parentId:'p'})]);
      assert.deepEqual(s.rows,[['a',ms]]);assert.equal(s.trend[d],ms);assert.equal(s.recorded,ms);
    }
  });
}
