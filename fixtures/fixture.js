const control = document.body.dataset.control === 'true';
const get = id => document.getElementById(id);
const on = (id, fn) => get(id)?.addEventListener('click', fn);
get('contact')?.addEventListener('submit', e => {
  e.preventDefault();
  if (get('email').validity.valid) return;
  get('email-error').hidden = false;
  if (control) {
    get('email').setAttribute('aria-describedby', 'email-error');
    get('email').setAttribute('aria-invalid', 'true');
    get('email').focus();
  }
});
on('open-dialog', () => { get('preferences').hidden = false; if (control) get('first-dialog').focus(); });
on('close-dialog', () => { get('preferences').hidden = true; if (control) get('open-dialog').focus(); });
get('preferences')?.addEventListener('keydown', e => {
  if (!control || e.key !== 'Tab') return;
  if (!e.shiftKey && e.target === get('close-dialog')) { e.preventDefault(); get('first-dialog').focus(); }
  if (e.shiftKey && e.target === get('first-dialog')) { e.preventDefault(); get('close-dialog').focus(); }
});
on('account-menu', () => { const list = get('account-links'); list.hidden = !list.hidden;
  if (control) get('account-menu').setAttribute('aria-expanded', String(!list.hidden)); });
on('filter', () => { get('filter-result').textContent = 'Filtered items'; });
on('bold', () => { const p = get('preview'); const active = p.style.fontWeight !== 'bold';
  p.style.fontWeight = active ? 'bold' : ''; if (control) get('bold').setAttribute('aria-pressed', String(active)); });
on('save', () => { get('save-result').textContent = 'Settings saved'; });
on('connect', () => { get('connect-result').textContent = 'Could not connect'; });
on('upload', () => { if (control) get('upload-result').textContent = 'Upload complete'; });
on('cart', () => { get('cart-result').textContent = 'Item added'; });
