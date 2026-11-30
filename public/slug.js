/* Browser copy of src/slug.js, used only to preview URLs. The server's version is the one that counts. */
window.KidSlug = {
  slugify: function (input, maxLen) {
    var s = String(input || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    if (maxLen && s.length > maxLen) s = s.slice(0, maxLen).replace(/-+$/, '');
    return s;
  },
  cleanStreetName: function (input) {
    return String(input || '').replace(/\s+/g, ' ').trim().replace(/[\s,]+\d+[0-9a-z/.\- ]*$/i, '').trim();
  }
};
