// 柳比歇夫计时面板的宿主脚本。
// 主要负责入口和生命周期，数据读取与渲染在 index.html 中完成。
console.log('[柳比歇夫计时] plugin loaded');

const openPanel = () => PluginAPI.showIndexHtmlAsView();

PluginAPI.registerSidePanelButton({
  label: '柳比歇夫计时',
  icon: 'timer',
  onClick: openPanel,
});

// 注册到 Super Productivity 的移动端底部槽位菜单。
// 用户可以长按底部第二个槽位，把它固定为柳比歇夫计时。
PluginAPI.registerMenuEntry({
  label: '柳比歇夫计时',
  icon: 'timer',
  onClick: openPanel,
});

PluginAPI.registerShortcut({
  id: 'open-liubishchev-time-panel',
  label: '打开柳比歇夫计时面板',
  onExec: openPanel,
});
