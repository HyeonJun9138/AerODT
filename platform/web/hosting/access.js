import {leanScene} from '/static/shell/scenes/scene.js';

leanScene(document.body);
for (const control of document.querySelectorAll('.reveal')) {
  control.addEventListener('click', () => {
    const field = control.previousElementSibling;
    const show = field.type === 'password';
    field.type = show ? 'text' : 'password';
    control.setAttribute('aria-pressed', String(show));
    control.setAttribute('aria-label', show ? '비밀번호 숨기기' : '비밀번호 표시');
  });
}
for (const form of document.forms) {
  // Keep a direct link to an existing cockpit across the sign-in redirect.
  if (/^#\/[a-z_]+(?:\/[a-z_]+){1,3}$/.test(location.hash) && location.hash.length <= 96) {
    form.action += location.hash;
  }
  form.addEventListener('formdata', event => {
    if (document.getElementById('measure')?.checked === false &&
        ['/account/login', '/account/developer'].includes(new URL(form.action).pathname)) {
      event.formData.set('performance', 'off');
    }
  });
  form.addEventListener('submit', () => {
    const submit = form.querySelector('[type=submit]');
    if (!submit) return;
    submit.disabled = true;
    submit.dataset.busy = '';
    if (new URL(form.action).pathname === '/account/login') submit.textContent = '로그인 중';
  });
}
window.addEventListener('pageshow', () => {
  for (const button of document.querySelectorAll('[type=submit]')) {
    button.disabled = false;
    if ('busy' in button.dataset && new URL(button.form.action).pathname === '/account/login') button.textContent = '로그인';
    delete button.dataset.busy;
  }
});
