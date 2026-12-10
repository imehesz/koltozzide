'use strict';
/*
 * Outgoing email (nodemailer over SMTP).
 *  - prod: Mailgun SMTP (smtp.mailgun.org:587), credentials in .env
 *  - dev:  Mailpit (SMTP localhost:1025, inbox at http://localhost:8025)
 *  - SMTP_HOST empty: nothing is sent, the message is printed to the console instead
 *
 * Every message goes through send(), which appends the shared signature.
 *
 * Quick test from the command line (works on prod too, src/ is deployed):
 *   node src/mailer.js --test you@example.com
 */
const nodemailer = require('nodemailer');
const config = require('./config');

const mail = config.mail;

const transporter = mail.host
  ? nodemailer.createTransport({
    host: mail.host,
    port: mail.port,
    secure: mail.secure, // true only for port 465; 587/1025 use STARTTLS / plain
    auth: mail.user ? { user: mail.user, pass: mail.pass } : undefined,
  })
  : null;

// "-- " on its own line is the standard signature delimiter.
const SIGNATURE = ['', '-- ', 'koltozzide.hu', config.publicUrl + '/'].join('\n');

/**
 * Send one email. opts: { to, subject, text, html? }. Resolves with nodemailer's info
 * (or { logged: true } when SMTP isn't configured). Rejects on SMTP errors: callers decide.
 */
async function send(opts) {
  const msg = {
    from: mail.from,
    to: opts.to,
    subject: opts.subject,
    text: opts.text + '\n' + SIGNATURE,
  };
  if (opts.html) msg.html = opts.html;
  if (!transporter) {
    console.log('[mail] SMTP_HOST not set, NOT sent:\n  To: %s\n  Subject: %s\n%s', msg.to, msg.subject, msg.text);
    return { logged: true };
  }
  return transporter.sendMail(msg);
}

module.exports = { send };

if (require.main === module) {
  const i = process.argv.indexOf('--test');
  const to = i > -1 ? process.argv[i + 1] : null;
  if (!to) {
    console.error('usage: node src/mailer.js --test you@example.com');
    process.exit(1);
  }
  console.log('[mail] via %s:%s as %s', mail.host || '(console)', mail.port, mail.from);
  send({
    to,
    subject: 'koltozzide.hu teszt levél',
    text: 'Szia!\n\nEz egy teszt levél a koltozzide.hu rendszerből. Ha megkaptad, működik a levélküldés.',
  }).then(info => {
    console.log('[mail] ok:', info.messageId || info.response || 'logged');
  }).catch(e => {
    console.error('[mail] FAILED:', e.message);
    process.exit(1);
  });
}
