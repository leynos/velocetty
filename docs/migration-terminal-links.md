# Opening terminal links after upgrading to 4.0.0

When `webLinksActivationKey` is set, hold that modifier when clicking a
labelled OSC 8 hyperlink. Earlier versions could open the labelled link without
the modifier. Plain web addresses and labelled links now follow the same
setting. With the default empty string, a click alone still works.

Velocetty opens only HTTP and HTTPS destinations in the external browser. It
denies renderer requests for pop-up windows, including blank windows.

For example, with `webLinksActivationKey` set to `meta` on macOS, use
Command-click for both kinds of link. See
[Opening and copying links](users-guide.md#opening-and-copying-links) for
modifier choices.

A pop-up request can no longer insert a file path or URL into the terminal as
dropped text. Direct navigation still uses the existing drop handler.

When Shift activates links, hold Shift and click without dragging to open a
link. Shift-drag extends an existing selection anchor. Without an anchor the
drag can leave the selection empty. Neither drag opens the link.

## Link menus and keyboard activation

Right-click a plain web address for **Open** and **Copy URL**. Labelled links
also offer **Copy link text**. Press Enter on a focused interface link to open
it in your browser.

With `quickEdit` enabled, right-clicking a link now opens this menu. It no
longer copies the selection or pastes clipboard text. To paste, use Command+V
on macOS or Ctrl+Shift+V on Linux and Windows. See
[Opening and copying links](users-guide.md#opening-and-copying-links).
