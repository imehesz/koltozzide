/* Profile: clicking a theme previews it right away. Nothing is stored until the form is saved;
   leaving the page without saving brings back the saved theme (the server renders data-theme). */
(function () {
  document.querySelectorAll('input[name="ui_theme"]').forEach(function (radio) {
    radio.addEventListener('change', function () {
      if (radio.checked) document.documentElement.setAttribute('data-theme', radio.value);
    });
  });
})();
