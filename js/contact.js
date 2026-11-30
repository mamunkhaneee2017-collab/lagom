// contact.js — inquiry form validation + submission.
//
// This project has no server backend (see README.md), so the form
// cannot POST to a database. On valid submit, it opens the visitor's
// email app with a pre-filled message to LAGOM's inquiry address.
// If a real backend/API is added later, replace the submit handler
// below with a fetch() call and keep the validation logic as-is.
(function () {
  var form = document.getElementById('contactForm');
  if (!form) return;

  var status = document.getElementById('formStatus');
  var INQUIRY_EMAIL = 'lagom1130@gmail.com';

  function setError(field, message) {
    var wrap = field.closest('.field');
    var errorEl = wrap.querySelector('.field-error');
    if (message) {
      wrap.classList.add('has-error');
      if (errorEl) errorEl.textContent = message;
    } else {
      wrap.classList.remove('has-error');
      if (errorEl) errorEl.textContent = '';
    }
  }

  function validate() {
    var ok = true;
    var firstInvalid = null;

    ['name', 'phone', 'message'].forEach(function (id) {
      var field = form.elements[id];
      if (!field.value.trim()) {
        setError(field, '入力してください');
        ok = false;
        if (!firstInvalid) firstInvalid = field;
      } else {
        setError(field, '');
      }
    });

    var emailField = form.elements['email'];
    if (emailField.value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailField.value)) {
      setError(emailField, 'メールアドレスの形式が正しくありません');
      ok = false;
      if (!firstInvalid) firstInvalid = emailField;
    } else {
      setError(emailField, '');
    }

    var phoneField = form.elements['phone'];
    if (phoneField.value && !/^[0-9\-()+\s]{8,}$/.test(phoneField.value)) {
      setError(phoneField, '電話番号の形式が正しくありません');
      ok = false;
      if (!firstInvalid) firstInvalid = phoneField;
    }

    if (!form.elements['consent'].checked) {
      status.textContent = '個人情報の取り扱いへの同意が必要です。';
      status.className = 'form-status is-visible error';
      ok = false;
    }

    if (firstInvalid) firstInvalid.focus();
    return ok;
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (!validate()) return;

    var data = new FormData(form);
    var body =
      (data.get('company') ? '貴社名: ' + data.get('company') + '\n' : '') +
      'お名前: ' + data.get('name') + '\n' +
      'フリガナ: ' + (data.get('kana') || '') + '\n' +
      '電話番号: ' + data.get('phone') + '\n' +
      'メール: ' + (data.get('email') || '') + '\n' +
      'ご用件: ' + data.get('subject') + '\n\n' +
      data.get('message');

    var mailto = 'mailto:' + INQUIRY_EMAIL +
      '?subject=' + encodeURIComponent('【お問い合わせ】' + data.get('subject')) +
      '&body=' + encodeURIComponent(body);

    status.textContent = 'メールアプリが起動します。内容をご確認のうえ送信してください。';
    status.className = 'form-status is-visible success';
    window.location.href = mailto;
  });
})();
