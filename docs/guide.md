# User guide

How to use the Transit panel, what it can't do, and what to try when something looks wrong. To install it, see the [README](../README.md#install). To get back to the project's GitHub page from the browser, right-click Transit Inspector in the extensions menu (the puzzle icon) and choose its name, or use "Open extension website" on its details page.

## Using the panel

Shortcuts are written for macOS. On Windows and Linux, use Ctrl instead of Cmd.

**Request list.** The left side lists the page's Fetch/XHR requests in the order they started, like the Network panel. Requests carrying Transit are clickable; the others are grayed out. Transit is detected by its content type, or by sniffing bodies served as `application/json`. Type in the filter box to match part of the URL. The Clear button empties the list. A page reload clears it too, unless you turn on "Keep log" in the toolbar. Requests from earlier page loads then stay, and they still open and decode. The checkbox is remembered, and it works on its own: the Network panel's "Keep log" doesn't change it.

**Payload and Response.** Click a request to open it, then switch between its request payload and its response body.

**Views.** Show the decoded EDN, the raw Transit, or both side by side. The choice is remembered.

**Editor.** Both views are read-only editors: select, copy, and fold maps, vectors, lists and sets with the arrows in the EDN gutter. Problems such as malformed Transit, unknown tags or lost precision are underlined, with a message on hover.

**Search.** Three kinds, as in the Network panel:

- **Filter the list:** type in the filter box to keep the requests whose URL contains the text.
- **Find in a body:** click into the EDN or Transit view (or the string viewer), then press Cmd+F. The find bar shows how many matches there are, and which one is selected once you step through them with Enter (Shift+Enter goes back).
- **Search all requests:** press Cmd+F anywhere else in the panel, or click the magnifier in the toolbar. Type and press Enter. The Search pane lists every request with a match, with every matching line under it, in the payload or the response. Turn on `.*` for a regular expression and `Aa` to match case. Click a line to open that request with the match selected; Cmd+G then steps through the other matches in that body. The results stay until you search again or click Refresh.

**Select a form.** Double-click an opening or closing bracket in the EDN view to select the whole map, vector, list or set. Press Cmd+I to expand the selection to the enclosing form, step by step, like Calva.

**Path footer.** The footer under the EDN view shows the `get-in` path of the value at the cursor, such as `[:user :orders 0 :id]`, with a "Copy path" button.

**Read a string.** The EDN view prints strings escaped, so a stack trace or SQL query shows as one long line with `\n` and `\t`, and EDN or JSON stored in a string is one line full of `\"`. A gray chip before such a string opens it under the EDN view:

- `13 lines` (a string with line breaks) and `719 chars` (a single line over 120 characters): as plain text, with real line breaks and tabs, wrapped to the pane;
- `EDN` and `JSON` (a string holding one map, vector, list or set): pretty-printed and highlighted, numbers exactly as written. EDN can be folded, and selected form by form like the EDN view.

With the cursor on any string, Enter opens it too. Select and copy in the viewer to get the string without escapes (EDN and JSON as pretty-printed). While it is open, it follows the cursor to other strings. Drag its top border to give it more room; it keeps that height until DevTools closes. Cmd+F searches it too.

**Layout.** Drag the border between the request list and the detail view to resize them. The width is remembered. The "Hide request list" button in the toolbar gives the detail view the full width.

**Keyboard shortcuts.** Click the **?** button at the right end of the toolbar to list them all. Esc closes the list. Besides the ones above:

- Cmd+G and Shift+Cmd+G: next and previous match in a body.
- Shift+Cmd+\\: go to the matching bracket.
- Cmd+Option+[ and Cmd+Option+]: fold and unfold the form at the cursor (Ctrl+Shift+[ and ] on Windows and Linux).
- Ctrl+Option+[ and Ctrl+Option+]: fold and unfold everything (Ctrl+Alt on Windows and Linux; Ctrl on macOS too).

**Theme.** The panel follows the DevTools light or dark theme.

## Limitations

**What gets captured**

- Only requests made while DevTools is open for that tab. Requests from before DevTools was opened are never seen. Requests made before you click the Transit tab are fine.
- Only Fetch/XHR requests. WebSocket messages, documents, scripts and other resource types are not shown.
- A page reload clears the list, like the Network panel, unless "Keep log" is on. SPA route changes don't.
- At most the last 1,000 requests are kept; older ones drop off.
- Requests started in the same millisecond can briefly appear in the order they finished instead of the order they started, right after a reload.

**What gets decoded**

- Only Transit JSON. `application/transit+msgpack` requests are listed but grayed out and not decoded.
- Transit served with another content type is only detected if the first 4 KB of the body contain a Transit marker (`"^ "`, `"~:` or `"~#`). A body without any keywords, tags or maps, such as a plain array of numbers, is treated as plain JSON.
- Bodies of requests without Transit aren't kept, so plain JSON responses can't be opened here. Use the Network panel for them.
- Observe only: requests can't be paused, edited, replayed or overridden.

**How values are shown**

- A float sent as `1.0` (or `1.0E7`) shows as `1` (or `10000000`) in the EDN view: the browser's JSON parser drops the difference before decoding. The Transit view shows the number exactly as sent.
- Integers above 2^53 are exact when sent the Transit way (`"~i..."`). If a server sends them as plain JSON numbers, they may already have lost precision; such values are underlined with a warning.
- Map entries and set elements are shown in the order they were sent, not in Clojure's own (hash) order.
- App-specific Transit tags have no handlers here: they show as `#tag value` with a warning underline. URIs show as `#uri "..."`, which standard EDN readers don't know.
- EDN or JSON in a string is shown pretty-printed only: comments, `#_` and the original layout are dropped. The EDN view still shows the string as sent, escaped. A string counts as EDN or JSON only when all of it is a single map, vector, list or set; anything that doesn't read cleanly, such as Clojure's `#"regex"` or `#'var`, shows as plain text. Strings inside the pretty-printed value stay escaped.
- Paths in the footer use list positions too, but `get-in` can't index into lists, so such a path won't work as-is in Clojure.
- The URL filter is a plain case-insensitive substring match: no wildcards or regular expressions.
- Search all requests looks through the decoded EDN, not the raw Transit, so it finds every use of a key even where Transit sent a cache code like `^1`. Strings are searched as the EDN view shows them, escaped: to find text after a line break, search for `\n`. It doesn't search URLs (use the filter) or headers, and a regular expression matches within one line.
- The first search decodes every Transit body, which can take a moment with many large responses.
- Bodies are decoded when you open them. A 3 MB response takes about 100 ms; much larger ones may briefly freeze the panel.

**In Firefox** (support is built but not released yet)

- A request blocked by CORS is shown as received, with its status and body, because that's how Firefox reports it to extensions. Chrome shows it grayed.
- On plain http to a host other than localhost, an image or favicon that got a non-image 404 is listed too, grayed: Firefox doesn't tell extensions what kind of request it was, and there it doesn't send the header the panel uses instead.
- "Keep log" is independent of the Network panel's "Persist Logs" setting.
- If you open the Transit tab while a page is still loading, the requests it makes in that moment may be missing, on a slow machine even from Firefox's own log. Reload the page to see them.

## Troubleshooting

**No Transit tab.** Look under `»` at the end of the DevTools tab strip. If it isn't there either, close and reopen DevTools: a DevTools window opened before the extension was installed or reloaded doesn't get the tab.

**The list is empty.** Reload the page with DevTools open: requests from before DevTools opened are never seen.

**A request is grayed out.** It carries no Transit in either direction, its body is `transit+msgpack`, or it never got a response (network error, CORS, cancelled).

**Cmd+F opens DevTools' own search bar.** That happens right after you switch to the Transit tab, and DevTools' bar can't search the panel. Click anywhere in the panel first, then press Cmd+F again.

**Cmd+F opens the Search pane instead of the find bar.** The find bar searches the view you're in: click into the EDN or Transit view first.

**"This body is no longer available in DevTools".** DevTools has discarded the body. Repeat the request to see it.
