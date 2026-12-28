/** @file Compatibility facade for Linux compositor and renderer observations. */
export {backendFor, rendererFor} from './display-policy';
export {inspectPane, inspectWindow} from './display-query';
export {observeWayland, retainProtocol} from './wayland';
export {xOwnership} from './x11-ownership';
