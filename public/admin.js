// Admin page: "Generate" button for the new-agent password (12 chars, no look-alike characters).
(function () {
  var btn = document.getElementById('na-generate');
  var input = document.getElementById('na-password');
  if (!btn || !input) return;
  var ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  btn.addEventListener('click', function () {
    var bytes = new Uint32Array(12);
    window.crypto.getRandomValues(bytes);
    var pw = '';
    for (var i = 0; i < bytes.length; i++) pw += ALPHABET[bytes[i] % ALPHABET.length];
    input.value = pw;
    input.focus();
    input.select();
  });
})();
