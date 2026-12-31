# Remote clipboard access in 4.0.0

Velocetty now supports OSC 52. Existing configurations need no changes. Remote
clipboard reads and writes are off by default. Review the
[permissions and consent guide](osc52.md) before enabling either operation.

Renderer plug-ins that rely on Node integration or Electron remote access must
move those operations to dedicated bridge commands when renderer isolation is
enabled. See the [developer guide](developers-guide.md) for the bridge boundary
and the [design document](velocetty-design.md#osc-52-remote-clipboard) for the
OSC 52 clipboard path.
