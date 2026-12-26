/** @file Capture only configuration warnings in the isolated CSS launch fixture. */
import {Notification} from 'electron';

globalThis.cssWarnings = [];
Notification.prototype.show = function show() {
  if (this.title === 'Configuration warning') globalThis.cssWarnings.push(this.body);
};
await import('./e2e-entry.mjs');
