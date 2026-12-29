# Opening terminal links after upgrading to 4.0.0

If you set `webLinksActivationKey`, hold that modifier when clicking a labelled
OSC 8 hyperlink. Earlier versions could open the labelled link without the
modifier. Plain web addresses and labelled links now follow the same setting.
With the default empty string, a click alone still works.

Velocetty opens only HTTP and HTTPS destinations in the external browser. It
denies renderer requests for pop-up windows, including blank windows.

For example, with `webLinksActivationKey` set to `meta` on macOS, use
Command-click for both kinds of link. See
[Opening and copying links](users-guide.md#opening-and-copying-links) for
modifier choices.

A pop-up request can no longer insert a file path or URL into the terminal as
dropped text. Direct navigation still uses the existing drop handler.
