export function suppressNextClick(element: Element): void {
  const suppress = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  element.addEventListener('click', suppress, { capture: true, once: true });
  window.setTimeout(() => element.removeEventListener('click', suppress, true), 0);
}
