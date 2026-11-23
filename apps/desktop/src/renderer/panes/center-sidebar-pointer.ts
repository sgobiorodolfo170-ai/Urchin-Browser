export function centerSidebarPointer(
  sidebar: HTMLElement | null,
  width: number,
  clientX: number,
  clientY: number,
): void {
  if (!sidebar) return;
  const rect = sidebar.getBoundingClientRect();
  void window.urchin
    .invoke('ui.pointer.centerInSidebar', {
      x: rect.right - width / 2,
      y: clientY,
      sourceX: clientX,
      sourceY: clientY,
    })
    .catch(() => {
      /* 指针居中是体验增强；失败时保持侧栏正常展开。 */
    });
}
