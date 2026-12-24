# Eventify

A modern event management web app with a cinematic landing slideshow, email and Google sign-in, admin event management and RSVPs.

## Features
- Full-screen landing slideshow (HTML, CSS, vanilla JavaScript)
- Register and log in with email and password, or with Google (OAuth 2.0)
- Roles: admin and user (the first registered account becomes admin)
- Admins create, edit and delete events
- Users browse events, RSVP and view "My events"

## Security
- Passwords hashed with bcrypt
- Session ID regenerated after login
- CSRF tokens on every form
- Parameterised SQL queries
- Helmet security headers
- Secrets kept in `.env` and never committed

## Tech stack
Node.js, Express, EJS, SQLite (`node:sqlite`), Bootstrap 5

## Run locally
1. Install Node.js 24 or newer
2. `npm install`
3. Copy `.env.example` to `.env` and fill in the values
4. `node server.js`
5. Open http://localhost:3000

## Google sign-in setup
Create an OAuth client (Web application) in Google Cloud Console with the redirect URI `http://localhost:3000/auth/google/callback`, then add the client ID and secret to `.env`.

## Screenshots
![Home](screenshots/home.png)
![Login](screenshots/login.png)