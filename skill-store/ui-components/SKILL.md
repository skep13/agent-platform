---
name: ui-components
description: Build buttons, forms, dialogs, menus, tabs, tables and lists that work. Native elements first, every state, keyboard.
category: design
---
Use when you build or fix a part of an interface. Look for one in the project first and use or extend that. A second kind of button is a bug.

## Native first

| Need | Use | Not |
| --- | --- | --- |
| do something | `<button type="button">` | a `div` with a click |
| go somewhere | `<a href>` | a button that changes the address |
| ask or confirm | `<dialog>` with `showModal()` | a fixed `div`: `dialog` keeps the focus and closes on Escape |
| menu, popover | `popover` attribute and `popovertarget` | a click listener on the whole page |
| open and close | `<details>`, `<summary>` | a height you animate by hand |
| pick one of few | radio buttons in a `<fieldset>` | a select with two options |
| on or off, at once | a checkbox with `role="switch"` | a switch that waits for Save |

A button inside a form submits it unless it says `type="button"`.

## Every state, before you call it done

- **Controls:** normal, hover, focus (`:focus-visible`), pressed, disabled, busy. Busy keeps the width, says what it does ("Saving…") and can't be pressed twice.
- **Anything with data:** loading, empty, one, many, too long, failed. Empty says what goes here and gives the button that starts it. Failed says what happened and offers to try again, and keeps what was typed.

## Forms

- A visible `<label for>` on every field. A placeholder is an example, not a label.
- `type="email"`, `inputmode="numeric"`, `autocomplete="current-password"`: the right keyboard and the password manager come free.
- Field text of at least 16 px, or iPhones zoom in.
- Check a field when it is left, not at each letter. After an error, check again as they type.
- Put the message under the field, say how to fix it, link it with `aria-describedby` and set `aria-invalid="true"`. On submit move the focus to the first one.
- Don't disable Submit to say something is missing. Let them press it and show what.
- The server checks again. The browser's check is only for comfort.

## Words

- A button says what happens: "Delete 3 files", not "OK" or "Submit". The same words on the way: "Publish", then "Published".
- Ask before what can't be undone, and name the thing. For the rest do it and offer Undo.
- Errors: what went wrong, then what to do. No "Oops", no codes alone.

## Particular parts

- **Dialog:** a title tied with `aria-labelledby`, focus on the first field or the safest button, focus back to what opened it, page behind doesn't scroll. No dialog on a dialog.
- **Tabs:** `role="tablist"`, `tab`, `tabpanel`, `aria-selected`, arrow keys between tabs. If each tab is a page of its own, use links.
- **Table:** a real `<table>` with `<th scope="col">`. Numbers right-aligned. On a phone let it scroll sideways in its own box, or show each row as a small list.
- **Toast:** `role="status"`, gone after about five seconds, never the only place an error shows.
- **Icon button:** `aria-label`, at least 40 by 40 px to press, 44 on touch.

## In React

- Keep one source of truth. What can be worked out from props or state is not state.
- `key` is an id from the data, not the place in the list, when the list can change.
- An effect that returns something other than a clean-up function breaks when the part goes away: `useEffect(() => { box.scrollTo(0, 0); }, [])`, with the braces.
- Pass on `className` and the other props of the element it wraps, so nobody has to copy it.

## Check it

Use it with the keyboard alone: Tab, Shift+Tab, Enter, Space, Escape, arrows. Press the button twice quickly. Try an empty list, a name of 60 letters and a failed request. Load accessible-ui for contrast.
