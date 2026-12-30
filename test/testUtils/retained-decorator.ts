/** @file Exercise resources owned by module evaluation across partial reloads. */

/** Example: write retainedDecoratorSource(marker) to a temporary ES module. */
export const retainedDecoratorSource = (marker: string) => `
  const events = new EventTarget();
  const hooks = globalThis[${JSON.stringify(marker)}];
  const record = () => hooks.push('retained');
  events.addEventListener('render', record);
  let initialized = false;
  export default {
    onRendererWindow() {
      if (initialized) hooks.push('duplicate setup');
      initialized = true;
    },
    decorateTab(Component) {
      events.dispatchEvent(new Event('render'));
      return Component;
    },
    onRendererUnload() {
      events.removeEventListener('render', record);
      hooks.push('retired');
    }
  };
`;
