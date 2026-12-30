# Migrate plug-in scripts for 4.0.0

A plug-in can still load while its controls stop working. The renderer blocks
inline script bodies, event attributes such as `onclick`, and `javascript:`
URLs. Custom CSS remains available.

Move the code into the plug-in bundle. Attach listeners after mounting the
control and remove them when the control unmounts. Use a button for an action
and a normal link for navigation. For example, replace
`<button onclick="refresh()">Refresh</button>` with
`<button id="refresh">Refresh</button>` and register the handler in the bundle.
Call this function after mounting the control, and call its returned cleanup
function before unmounting it:

```js
function mountRefreshButton(root, refresh) {
  const button = root.querySelector('#refresh');
  if (!button) throw new Error('Refresh control is missing');
  button.addEventListener('click', refresh);
  return () => button.removeEventListener('click', refresh);
}
```

Reload the window, exercise each control and check the developer console for
policy violations. Report incompatible plug-ins in
[the compatibility review](https://github.com/leynos/velocetty/issues/439).
