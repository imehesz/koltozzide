'use strict';
const path = require('path');
const fs = require('fs');
const express = require('express');
const session = require('express-session');
const config = require('./config');
const { knex } = require('./db');
const { t } = require('./i18n');
const auth = require('./auth');
const KnexStore = require('./session-store');

const SESSION_TTL = 14 * 24 * 60 * 60 * 1000;
const ASSET_VERSION = Date.now().toString(36);

function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.set('views', path.join(config.root, 'views'));
  app.set('view engine', 'ejs');
  app.disable('x-powered-by');

  // ---- generated static site (dev, or when nginx simply proxies everything) ----
  if (config.servePublic) {
    if (config.basePath) app.get('/', (req, res) => res.redirect(config.basePath + '/'));
    app.use(config.basePath || '/', express.static(config.publicWebRoot, {
      index: 'index.html',
      dotfiles: 'ignore',
      maxAge: '5m',
      setHeaders(res, file) {
        if (file.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
      },
    }));
  }

  // ---- agent portal ----
  const portal = express.Router();
  portal.use('/assets', express.static(path.join(config.root, 'public'), { maxAge: '1h' }));
  portal.use(express.urlencoded({ extended: false, limit: '1mb' }));
  portal.use(express.json({ limit: '2mb' }));
  portal.use(session({
    name: 'kid.sid',
    secret: config.sessionSecret,
    store: new KnexStore(SESSION_TTL),
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
      path: config.portalPath || '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: config.cookieSecure,
      maxAge: SESSION_TTL,
    },
  }));
  portal.use(auth.sameOrigin);
  portal.use(auth.loadUser);
  portal.use((req, res, next) => {
    res.locals.t = t;
    res.locals.icon = require('./ui-icons').icon;
    res.locals.portalPath = config.portalPath;
    res.locals.basePath = config.basePath;
    res.locals.assets = config.portalPath + '/assets';
    res.locals.maxZipMb = config.maxZipBytes / 1048576;
    res.locals.v = ASSET_VERSION; // ?v= cache-buster for portal CSS/JS, changes on every restart
    res.locals.flash = req.session.flash || null;
    res.locals.navActive = '';
    delete req.session.flash;
    next();
  });

  portal.use('/api', require('./routes/api'));
  portal.use('/admin', require('./routes/admin'));
  portal.use('/', require('./routes/portal'));

  portal.use((req, res) => {
    res.status(404).render('error', { title: '404', message: t('error.notFound') });
  });
  // eslint-disable-next-line no-unused-vars
  portal.use((err, req, res, next) => {
    const status = err.status || (err.code === 'LIMIT_FILE_SIZE' ? 413 : 500);
    const key = err.userKey || (err.code === 'LIMIT_FILE_SIZE' ? 'images.tooBig' : 'error.generic');
    if (status === 500 && !err.userKey) console.error(err);
    if (req.path.startsWith('/api/')) return res.status(err.userKey ? 400 : status).json({ error: t(key, err.vars) });
    res.status(status).render('error', { title: String(status), message: t(key, err.vars) });
  });

  app.use(config.portalPath, portal);
  return app;
}

async function main() {
  fs.mkdirSync(config.publicWebRoot, { recursive: true });
  fs.mkdirSync(config.dataDir, { recursive: true });
  await knex.migrate.latest();
  await auth.seedSuperadmin();
  await require('./landing').rebuild();

  createApp().listen(config.port, () => {
    console.log('[koltozzide] portal:  ' + config.origin + config.portalPath + '/');
    console.log('[koltozzide] public:  ' + config.publicUrl + '/' + (config.servePublic ? '' : '  (served by nginx)'));
    console.log('[koltozzide] db:      ' + config.db.client + ', web root: ' + config.publicWebRoot);
    // `npm run dev` passes --rebuild-all: every listing page is regenerated after each restart,
    // so template / CSS / text changes show up on existing listings without clicking Rebuild All.
    if (process.argv.includes('--rebuild-all')) {
      const t0 = Date.now();
      require('./build').rebuildAll()
        .then(r => console.log('[koltozzide] rebuilt ' + r.ok + ' listing(s) in ' + (Date.now() - t0) + ' ms' +
          (r.failed.length ? ', ' + r.failed.length + ' failed' : '')))
        .catch(e => console.error('[koltozzide] rebuild failed', e));
    }
  });
}

if (require.main === module) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { createApp, main };
