/** Takes the operator to a panel of `page`, as an alarm in the header does. */
export function jumpToPanel(page: HTMLElement | null, panelId: string): void {
  const frame = page?.querySelector<HTMLElement>(`[gs-id="${CSS.escape(panelId)}"] section`)
  if (!frame) return
  // Only for the jump: a panel that could always take the focus would take it
  // from every click inside it.
  frame.tabIndex = -1
  frame.addEventListener('blur', () => frame.removeAttribute('tabindex'), { once: true })
  frame.focus({ preventScroll: true })
  frame.scrollIntoView({ block: 'nearest' })
}
