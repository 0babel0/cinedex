// Small DOM helpers shared by views.

/**
 * Creates an element. attrs: plain attributes, plus
 *   class, text, html (trusted strings only), on{Event} handlers, dataset object.
 * Children: nodes, strings, or falsy (skipped).
 */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  return append(el, ...children);
}

/** Appends children like h() does: arrays flattened, null/undefined/false skipped. */
export function append(parent, ...children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    parent.append(c instanceof Node ? c : String(c));
  }
  return parent;
}

/** Shows a transient message. actions: [{ label, onClick }] (or a single `action`). */
export function toast(message, { action, actions = action ? [action] : [], duration = 3500 } = {}) {
  const host = document.getElementById('toasts');
  const el = h('div', { class: 'toast', role: 'status' }, h('span', { text: message }));
  for (const a of actions) {
    el.append(h('button', {
      class: 'toast-action', type: 'button', text: a.label,
      onClick: () => { a.onClick(); el.remove(); },
    }));
  }
  host.append(el);
  if (duration) setTimeout(() => el.classList.add('out'), duration);
  el.addEventListener('transitionend', () => el.classList.contains('out') && el.remove());
  return el;
}

/** Segmented control (radio group). options: [{ value, label }]. */
export function segmented(name, options, current, onChange) {
  return h('div', { class: 'segmented', role: 'radiogroup' },
    options.map((o) => h('label', {},
      h('input', {
        type: 'radio', name, value: o.value, checked: o.value === current,
        onChange: () => onChange(o.value),
      }),
      h('span', { text: o.label }),
    )));
}

export function formatBytes(n) {
  if (!Number.isFinite(n)) return '?';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i ? 1 : 0)} ${units[i]}`;
}

/** True when running as an installed app (home screen / app drawer), not in a browser tab. */
export function isStandalone() {
  return matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
}

/** Shows a <dialog> holding a form; resolves to the value of the button that closed it ('' when dismissed). */
function openDialog(...content) {
  return new Promise((resolve) => {
    const dialog = h('dialog', { class: 'dialog' }, h('form', { method: 'dialog' }, content));
    dialog.addEventListener('close', () => {
      resolve(dialog.returnValue);
      dialog.remove();
    });
    dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(''); }); // outside the box
    document.body.append(dialog);
    dialog.showModal();
  });
}

/** Modal confirmation. Resolves to true when confirmed. */
export async function confirmDialog(message, { confirmLabel = 'OK', cancelLabel = 'Cancel', danger = false } = {}) {
  return await openDialog(
    h('p', { text: message }),
    h('div', { class: 'row end' },
      h('button', { class: 'btn ghost', value: 'cancel', text: cancelLabel }),
      h('button', { class: `btn ${danger ? 'danger' : 'primary'}`, value: 'ok', text: confirmLabel }),
    )) === 'ok';
}

/** Asks for a text. Resolves to it (trimmed), or null when cancelled. An empty answer is only accepted when multiline. */
export async function promptDialog(title, { label, value = '', maxLength, multiline = false, type = 'text', autocomplete = 'off', username, minLength, confirmLabel = 'OK', cancelLabel = 'Cancel' } = {}) {
  const input = h(multiline ? 'textarea' : 'input', { class: 'field', type: !multiline && type, autocomplete, minlength: minLength, 'aria-label': label, maxlength: maxLength, required: !multiline, rows: multiline && 4, autofocus: true });
  input.value = value;
  const answer = await openDialog(
    h('h2', { text: title }),
    // Tells password managers whose password this is.
    username && h('input', { class: 'sr-only', type: 'text', autocomplete: 'username', value: username, readonly: true, tabindex: -1, 'aria-hidden': 'true' }),
    input,
    h('div', { class: 'row end' },
      // Not a submit button: Enter triggers the first of those.
      h('button', { type: 'button', class: 'btn ghost', text: cancelLabel, onClick: (e) => e.target.closest('dialog').close('') }),
      h('button', { type: 'submit', class: 'btn primary', value: 'ok', text: confirmLabel }),
    ));
  const text = type === 'password' ? input.value : input.value.trim();
  return answer === 'ok' && (multiline || text) ? text : null;
}

/** Choice among options: [{ value, label, hint? }]. Resolves to the value, or '' when cancelled. */
export function chooseDialog(title, options, { cancelLabel = 'Cancel' } = {}) {
  return openDialog(
    h('h2', { text: title }),
    h('div', { class: 'choices' }, options.map((o) => h('button', { class: 'choice', value: o.value },
      h('span', { text: o.label }), o.hint && h('span', { class: 'muted small', text: o.hint })))),
    h('div', { class: 'row end' }, h('button', { class: 'btn ghost', value: '', text: cancelLabel })),
  );
}

/** Several choices among options: [{ value, label }]. Resolves to the chosen values, or null when cancelled. */
export async function pickDialog(title, options, selected, { confirmLabel = 'OK', cancelLabel = 'Cancel' } = {}) {
  const boxes = options.map((o) => h('input', { type: 'checkbox', checked: selected.includes(o.value) }));
  const answer = await openDialog(
    h('h2', { text: title }),
    h('div', { class: 'choices' }, options.map((o, i) => h('label', { class: 'choice tick' }, boxes[i], h('span', { text: o.label })))),
    h('div', { class: 'row end' },
      h('button', { class: 'btn ghost', value: '', text: cancelLabel }),
      h('button', { class: 'btn primary', value: 'ok', text: confirmLabel })));
  return answer === 'ok' ? options.filter((_, i) => boxes[i].checked).map((o) => o.value) : null;
}
