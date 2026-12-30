# Migrate plug-in scripts for 4.0.0

A plug-in can still load while its controls stop working. The renderer blocks
inline script bodies, event attributes such as `onclick`, and `javascript:`
URLs. It also blocks `<object>` embeds, base URL overrides and form
submissions. Custom CSS remains available.

Use application controls in place of embedded objects and resolve resource URLs
explicitly.

The policy `form-action 'none'` blocks native form submission to any URL. For a
local action, use `<button type="button">` or handle the form’s `submit` event
in the bundle and call `event.preventDefault()` before invoking a plug-in
command or starting asynchronous work.

Move the code into the plug-in bundle. Attach listeners after mounting the
control and remove them when the control unmounts. Use a button for an action
and a normal link for navigation. For example, replace
`<button onclick="refresh()">Refresh</button>` with
`<button id="refresh">Refresh</button>` and register the handler in the bundle.

```js
const button = document.getElementById('refresh');
button.addEventListener('click', refresh);
```

Reload the window, exercise each control and check the developer console for
policy violations. Report incompatible plug-ins in
[the compatibility review](https://github.com/leynos/velocetty/issues/439).
