'use strict';
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
require('dotenv').config({ path: path.join(ROOT, '.env') });

const env = process.env;
const abs = p => path.resolve(ROOT, p);
const bool = (v, d) => (v === undefined || v === '' ? d : /^(1|true|yes)$/i.test(v));

// BASE_PATH: "" or "/something" (no trailing slash)
let basePath = (env.BASE_PATH === undefined ? '/koltozzide' : env.BASE_PATH).trim();
if (basePath && !basePath.startsWith('/')) basePath = '/' + basePath;
basePath = basePath.replace(/\/+$/, '');

const port = parseInt(env.PORT || '5077', 10);
const origin = (env.PUBLIC_ORIGIN || ('http://localhost:' + port)).replace(/\/+$/, '');

const config = {
  root: ROOT,
  port,
  origin,
  basePath,
  portalPath: basePath + '/agentportal',
  publicUrl: origin + basePath, // absolute URL of the public site root, no trailing slash
  publicWebRoot: abs(env.PUBLIC_WEB_ROOT || './var/www'),
  dataDir: abs(env.DATA_DIR || './var/data'),
  servePublic: bool(env.SERVE_PUBLIC, true),
  // Soft release: index.html = "coming soon" page, the real landing page goes to demo.html (noindex).
  comingSoon: bool(env.COMING_SOON, false),
  db: {
    client: (env.DB_CLIENT || 'sqlite').toLowerCase(),
    sqliteFile: abs(env.SQLITE_FILE || './var/dev.sqlite3'),
    mysql: {
      host: env.MYSQL_HOST || '127.0.0.1',
      port: parseInt(env.MYSQL_PORT || '3306', 10),
      user: env.MYSQL_USER,
      password: env.MYSQL_PASSWORD,
      database: env.MYSQL_DATABASE,
    },
  },
  sessionSecret: env.SESSION_SECRET || 'dev-only-secret',
  cookieSecure: bool(env.COOKIE_SECURE, false),
  superadmin: { email: env.SUPERADMIN_EMAIL, password: env.SUPERADMIN_PASSWORD },
  // Outgoing email (src/mailer.js). Empty SMTP_HOST = messages are only printed to the console.
  mail: {
    host: (env.SMTP_HOST || '').trim(),
    port: parseInt(env.SMTP_PORT || '587', 10),
    secure: bool(env.SMTP_SECURE, false),
    user: env.SMTP_USER || '',
    pass: env.SMTP_PASS || '',
    from: env.MAIL_FROM || '"koltozzide.hu" <noreply@koltozzide.hu>',
  },
  maxUploadBytes: parseFloat(env.MAX_UPLOAD_MB || '25') * 1024 * 1024,
  maxZipBytes: parseFloat(env.MAX_ZIP_MB || '200') * 1024 * 1024,
  templatesDir: path.join(ROOT, 'templates'),
};

const relData = path.relative(config.publicWebRoot, config.dataDir);
if (!relData.startsWith('..') && !path.isAbsolute(relData)) {
  throw new Error('DATA_DIR must not be inside PUBLIC_WEB_ROOT (original photos would become public)');
}

// Where "back to the listings" links point: the demo landing page while the coming-soon page is up.
config.homePath = config.basePath + (config.comingSoon ? '/demo.html' : '/');

module.exports = config;
