require('dotenv').config();
const express = require('express');
const session = require('express-session');
const helmet = require('helmet');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const db = new DatabaseSync('events.db');
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user'
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT,
  location TEXT,
  date TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rsvps (
  user_id INTEGER NOT NULL,
  event_id INTEGER NOT NULL,
  PRIMARY KEY (user_id, event_id)
);
`);
try { db.exec('ALTER TABLE users ADD COLUMN google_id TEXT'); } catch (e) { /* column already exists */ }

const app = express();
app.set('view engine', 'ejs');
app.use(helmet({ contentSecurityPolicy: { directives: { upgradeInsecureRequests: null } } }));
app.use(express.static('public'));
app.use(express.urlencoded({ extended: false }));
app.use(session({
  secret: process.env.SESSION_SECRET || 'dev-secret',
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax' }
}));

// CSRF protection + values available in every page
app.use((req, res, next) => {
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
  res.locals.csrf = req.session.csrf;
  res.locals.user = req.session.user || null;
  next();
});
app.use((req, res, next) => {
  if (req.method === 'POST' && req.body._csrf !== req.session.csrf) {
    return res.status(403).send('Invalid form token');
  }
  next();
});

const requireLogin = (req, res, next) =>
  req.session.user ? next() : res.redirect('/login');
const requireAdmin = (req, res, next) =>
  req.session.user && req.session.user.role === 'admin'
    ? next() : res.status(403).send('Admins only');

// Home: list events
app.get('/', (req, res) => {
  const events = db.prepare('SELECT * FROM events ORDER BY date').all();
  const going = req.session.user
    ? db.prepare('SELECT event_id FROM rsvps WHERE user_id = ?')
        .all(req.session.user.id).map(r => r.event_id)
    : [];
  res.render('events', { events, going });
});

// Register
app.get('/register', (req, res) => res.render('register', { error: null }));
app.post('/register', (req, res) => {
  const { name, email, password } = req.body;
  if (!name || !email || !password || password.length < 8) {
    return res.render('register', { error: 'Fill in all fields. Password needs 8+ characters.' });
  }
  const mail = email.toLowerCase();
  if (db.prepare('SELECT id FROM users WHERE email = ?').get(mail)) {
    return res.render('register', { error: 'That email is already registered.' });
  }
  const count = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  const role = count === 0 ? 'admin' : 'user'; // first account becomes admin
  const hash = bcrypt.hashSync(password, 12);
  const info = db.prepare('INSERT INTO users (name, email, password, role) VALUES (?, ?, ?, ?)')
    .run(name.trim(), mail, hash, role);
  req.session.regenerate(() => {
    req.session.user = { id: Number(info.lastInsertRowid), name: name.trim(), role };
    res.redirect('/');
  });
});

// Google sign-in
app.get('/auth/google', (req, res) => {
  if (!process.env.GOOGLE_CLIENT_ID) {
    return res.status(500).send('Google sign-in is not set up yet.');
  }
  const state = crypto.randomBytes(16).toString('hex');
  req.session.oauthState = state;
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID,
    redirect_uri: process.env.GOOGLE_REDIRECT_URI,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    prompt: 'select_account'
  });
  res.redirect('https://accounts.google.com/o/oauth2/v2/auth?' + params);
});

app.get('/auth/google/callback', async (req, res) => {
  try {
    const { code, state } = req.query;
    if (!code || !state || state !== req.session.oauthState) {
      return res.status(400).send('Sign-in failed. Please try again.');
    }
    delete req.session.oauthState;

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: process.env.GOOGLE_CLIENT_ID,
        client_secret: process.env.GOOGLE_CLIENT_SECRET,
        redirect_uri: process.env.GOOGLE_REDIRECT_URI,
        grant_type: 'authorization_code'
      })
    });
    const tokens = await tokenRes.json();
    if (!tokens.access_token) throw new Error('No access token returned');

    const infoRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: 'Bearer ' + tokens.access_token }
    });
    const g = await infoRes.json();
    if (!g.sub || !g.email || !g.email_verified) throw new Error('Unverified Google account');

    const email = g.email.toLowerCase();
    const displayName = g.name || email.split('@')[0];
    let u = db.prepare('SELECT * FROM users WHERE google_id = ?').get(g.sub);

    if (!u) {
      if (db.prepare('SELECT id FROM users WHERE email = ?').get(email)) {
        return res.render('login', {
          error: 'An account with this email already exists. Please log in with your password.'
        });
      }
      const count = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
      const role = count === 0 ? 'admin' : 'user';
      const unusable = bcrypt.hashSync(crypto.randomBytes(32).toString('hex'), 10);
      const info = db.prepare(
        'INSERT INTO users (name, email, password, role, google_id) VALUES (?, ?, ?, ?, ?)'
      ).run(displayName, email, unusable, role, g.sub);
      u = { id: Number(info.lastInsertRowid), name: displayName, role };
    }

    req.session.regenerate(() => {
      req.session.user = { id: u.id, name: u.name, role: u.role };
      res.redirect('/');
    });
  } catch (err) {
    console.error('Google sign-in error:', err.message);
    res.render('login', { error: 'Google sign-in failed. Please try again.' });
  }
});

// Login / logout
app.get('/login', (req, res) => res.render('login', { error: null }));
app.post('/login', (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE email = ?')
    .get((req.body.email || '').toLowerCase());
  if (!u || !bcrypt.compareSync(req.body.password || '', u.password)) {
    return res.render('login', { error: 'Wrong email or password.' });
  }
  req.session.regenerate(() => {
    req.session.user = { id: u.id, name: u.name, role: u.role };
    res.redirect('/');
  });
});
app.post('/logout', (req, res) => req.session.destroy(() => res.redirect('/')));

// Admin: add, edit, delete events
app.get('/events/new', requireAdmin, (req, res) =>
  res.render('event-form', { event: {}, action: '/events' }));
app.post('/events', requireAdmin, (req, res) => {
  const { title, description, location, date } = req.body;
  if (!title || !date) return res.status(400).send('Title and date are required');
  db.prepare('INSERT INTO events (title, description, location, date) VALUES (?, ?, ?, ?)')
    .run(title, description, location, date);
  res.redirect('/');
});
app.get('/events/:id/edit', requireAdmin, (req, res) => {
  const event = db.prepare('SELECT * FROM events WHERE id = ?').get(req.params.id);
  if (!event) return res.status(404).send('Event not found');
  res.render('event-form', { event, action: `/events/${event.id}/edit` });
});
app.post('/events/:id/edit', requireAdmin, (req, res) => {
  const { title, description, location, date } = req.body;
  if (!title || !date) return res.status(400).send('Title and date are required');
  db.prepare('UPDATE events SET title = ?, description = ?, location = ?, date = ? WHERE id = ?')
    .run(title, description, location, date, req.params.id);
  res.redirect('/');
});
app.post('/events/:id/delete', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM rsvps WHERE event_id = ?').run(req.params.id);
  db.prepare('DELETE FROM events WHERE id = ?').run(req.params.id);
  res.redirect('/');
});

// RSVP
app.post('/events/:id/rsvp', requireLogin, (req, res) => {
  db.prepare('INSERT OR IGNORE INTO rsvps (user_id, event_id) VALUES (?, ?)')
    .run(req.session.user.id, req.params.id);
  res.redirect('/');
});
app.post('/events/:id/cancel', requireLogin, (req, res) => {
  db.prepare('DELETE FROM rsvps WHERE user_id = ? AND event_id = ?')
    .run(req.session.user.id, req.params.id);
  res.redirect('/');
});
app.get('/my-events', requireLogin, (req, res) => {
  const events = db.prepare(
    'SELECT e.* FROM events e JOIN rsvps r ON r.event_id = e.id WHERE r.user_id = ? ORDER BY e.date'
  ).all(req.session.user.id);
  res.render('my-events', { events });
});

app.listen(3000, () => console.log('Running at http://localhost:3000'));