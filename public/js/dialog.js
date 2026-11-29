// Confirm, prompt and message boxes built on the native <dialog> element, in place of the
// browser's confirm(), prompt() and alert(). Those can't be styled, block the whole page
// while open, and some mobile browsers stop showing them after a few.
//
// showModal() gives us, for free: the rest of the page made inert, focus kept inside,
// Esc and the back gesture to close, and focus returned to the button that opened it.

const CSS = `
dialog.rg-dialog { max-width: min(28rem, calc(100vw - 2rem)); padding: 1.3rem 1.4rem 1.1rem;
  background: var(--panel, #1a1613); color: var(--fg, #efe6d8); border: 1px solid var(--line, #2e2924);
  border-radius: 10px; font: 1rem/1.5 system-ui, sans-serif; box-shadow: 0 12px 40px #000a; }
dialog.rg-dialog:modal { overscroll-behavior: contain; }
dialog.rg-dialog::backdrop { background: #000a; overflow: hidden; overscroll-behavior: contain; }
dialog.rg-dialog h1 { font: 700 1.15rem/1.3 Georgia, "Times New Roman", serif; margin: 0 0 .5rem; }
dialog.rg-dialog p { margin: 0 0 .6rem; white-space: pre-wrap; overflow-wrap: anywhere; }
dialog.rg-dialog label { display: block; font-size: .85rem; color: var(--muted, #a89f92); margin: .4rem 0 .3rem; }
dialog.rg-dialog textarea { width: 100%; box-sizing: border-box; min-height: 5rem; resize: vertical; padding: .6rem .7rem;
  background: #1d1916; color: inherit; border: 1px solid var(--line, #2e2924); border-radius: 6px; font: inherit; }
dialog.rg-dialog .rg-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: .6rem; margin-top: 1rem; }
dialog.rg-dialog button { min-block-size: 2.5rem; padding: .5rem 1.1rem; border-radius: 6px; cursor: pointer;
  font: 600 .95rem system-ui, sans-serif; background: transparent; color: inherit; border: 1px solid var(--line, #2e2924); }
dialog.rg-dialog button.rg-ok { background: var(--accent, #c8402e); border-color: var(--accent, #c8402e); color: #fff; }
`;

function styles() {
  if (document.getElementById("rg-dialog-css")) return;
  const s = document.createElement("style");
  s.id = "rg-dialog-css";
  s.textContent = CSS;
  document.head.append(s);
}

let counter = 0;

/** Builds a modal, shows it, and resolves with its returnValue ("" when dismissed) once closed. */
function open({ title, body, field, buttons }) {
  styles();
  const id = `rg-dialog-${++counter}`;
  const dlg = document.createElement("dialog");
  dlg.className = "rg-dialog";
  dlg.setAttribute("aria-labelledby", `${id}-title`);

  const h = document.createElement("h1");
  h.id = `${id}-title`;
  h.textContent = title;
  dlg.append(h);

  if (body) {
    const p = document.createElement("p");
    p.textContent = body; // text, never HTML: bodies can contain player-written messages
    dlg.append(p);
  }

  const form = document.createElement("form");
  form.method = "dialog";
  let input = null;
  if (field) {
    const label = document.createElement("label");
    label.htmlFor = `${id}-field`;
    label.textContent = field.label;
    input = document.createElement("textarea");
    input.id = `${id}-field`;
    input.value = field.value ?? "";
    if (field.maxLength) input.maxLength = field.maxLength;
    input.autofocus = true;
    form.append(label, input);
  }
  const row = document.createElement("div");
  row.className = "rg-actions";
  for (const b of buttons) {
    const btn = document.createElement("button");
    btn.value = b.value;
    btn.textContent = b.text;
    if (b.primary) btn.className = "rg-ok";
    if (b.autofocus && !field) btn.autofocus = true;
    row.append(btn);
  }
  form.append(row);
  dlg.append(form);
  document.body.append(dlg);

  return new Promise((resolve) => {
    dlg.addEventListener("close", () => {
      const value = dlg.returnValue;
      dlg.returnValue = "";
      const text = input?.value;
      dlg.remove();
      resolve({ value, text });
    }, { once: true });
    dlg.showModal();
  });
}

/**
 * Asks a yes/no question. Resolves true only if the confirm button was pressed.
 * For destructive actions (danger: true) the safe button gets the focus, so a stray Enter cancels.
 */
export async function ask(title, body = "", { ok = "OK", cancel = "Cancel", danger = false } = {}) {
  const { value } = await open({
    title, body,
    buttons: [
      { value: "cancel", text: cancel, autofocus: danger },
      { value: "ok", text: ok, primary: true, autofocus: !danger },
    ],
  });
  return value === "ok";
}

/** Asks for some text. Resolves with the text, or null if cancelled. */
export async function askText(title, { label = "", value = "", ok = "Save", maxLength } = {}) {
  const { value: v, text } = await open({
    title, field: { label, value, maxLength },
    buttons: [{ value: "cancel", text: "Cancel" }, { value: "ok", text: ok, primary: true }],
  });
  return v === "ok" ? text : null;
}

/** Shows a message with an OK button. */
export async function tell(title, body = "") {
  await open({ title, body, buttons: [{ value: "ok", text: "OK", primary: true, autofocus: true }] });
}
