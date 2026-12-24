# Firebase Email + Password Login Setup Guide

ParkPing supports **Email + Password login** powered by Firebase Authentication (with email verification and password reset), alongside the existing mobile number + password login.

Follow these steps to connect your Firebase project:

## 1. Create a Firebase Project
1. Go to [Firebase Console](https://console.firebase.google.com/).
2. Click **Add project** (or select an existing project).
3. Give it a name (e.g. `parkping-auth`) and create it.

## 2. Enable Email/Password Sign-In
1. In the left sidebar, open **Build → Authentication → Get started**.
2. Go to the **Sign-in method** tab.
3. Click **Email/Password**.
4. Turn **ON** **Email/Password** (Email link/passwordless is not required).
5. Click **Save**.

## 3. Add Authorized Domain
1. In **Authentication → Settings → Authorized domains**:
   - `localhost` is usually already added by default.
   - When deploying, add your production domain here too.

## 4. Register a Web App & Copy Config
1. Open **Project Settings** (gear icon) → **General**.
2. Under **Your apps**, click the **Web (`</>`)** icon.
3. Register the app (e.g. `ParkPing Web`) and copy the `firebaseConfig` values.

## 5. Configure `frontend/.env`
Copy `frontend/.env.example` to `frontend/.env` and paste your values:

```env
VITE_FIREBASE_API_KEY=AIzaSy...
VITE_FIREBASE_AUTH_DOMAIN=your-project.firebaseapp.com
VITE_FIREBASE_PROJECT_ID=your-project
VITE_FIREBASE_APP_ID=1:123456789:web:abcdef
```

## 6. Configure `backend/.env`
Copy `backend/.env.example` to `backend/.env` (if not already present) and set:

```env
FIREBASE_PROJECT_ID=your-project
```

> **Note:** For verifying Firebase ID tokens on the backend, only `FIREBASE_PROJECT_ID` is required — no service-account private key is needed. `FIREBASE_CLIENT_EMAIL` and `FIREBASE_PRIVATE_KEY` are optional.

## 7. Restart Both Dev Servers
Restart `backend` and `frontend` so Vite and Node pick up the new `.env` values.

## How Login Works
1. On the **Email** tab at `/login`, the user can:
   - **Login** with email + password,
   - **Create account** (Firebase sends a verification email via `sendEmailVerification`),
   - Request a **Forgot password?** reset email via `sendPasswordResetEmail`.
2. If the user logs in before verifying their email, ParkPing shows a pending-verification screen with **Resend verification email**, **I've verified — continue**, and automatic status polling.
3. Once verified, the frontend gets a fresh Firebase ID token with `auth.currentUser.getIdToken(true)` and sends it to `POST /api/auth/firebase-login`.
4. The ParkPing backend cryptographically verifies the token with `firebase-admin` (including `email_verified`), matches the owner by `firebase_uid` or verified `email` (auto-creating an account on first email login), and starts a normal ParkPing session.

## Free Tier Note
Firebase Email + Password with `sendEmailVerification` uses the standard Identity Toolkit email quota (about 1,000 emails/day), instead of the passwordless Email Link quota (about 5 emails/day).
