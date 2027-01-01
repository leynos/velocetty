/** @file Capture configuration and plug-in warnings in the isolated CSS launch fixture. */
import {Notification} from 'electron';

globalThis.cssWarnings = [];
globalThis.pluginWarnings = [];
Notification.prototype.show = function show() {
  if (this.title === 'Plugin warning: theme') globalThis.pluginWarnings.push(this.body);
  if (this.title === 'Configuration warning') globalThis.cssWarnings.push(this.body);
};
await import('./e2e-entry.mjs');
