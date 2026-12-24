# Account security: how it works, and how to deploy it

## Sessions

A login creates a `Session` document. The access token (15 minutes) contains only the id of that
document, so every request asks the database who is calling, in which role, and whether the account
is blocked. Ending a session therefore takes effect at once.

The refresh token is a cookie that scripts cannot read. It works once: each use replaces it, and only
its hash is stored. If a replaced token is used again, either the owner or a thief has an old copy, so
the session ends for both. For 30 seconds after a replacement the old token still gives an access token
(but no new refresh token), because two browser tabs can refresh at the same moment. A session ends
seven days after the login.

| Event | Sessions that end |
|---|---|
| Logout | This one |
| Password change, email change | All others |
| Password reset, block | All |

## Links and codes

| | Sent to | Valid | Stored as |
|---|---|---|---|
| Password reset link | The address of the account | Once, 30 minutes | SHA-256 of 256 random bits |
| Email change link | The new address | Once, 30 minutes, only while logged in to the same account | SHA-256 of 256 random bits |
| Registration code | The new address | Once, 10 minutes, 5 guesses, only in the browser that asked | SHA-256 with the 256-bit registration id |

The token of a link stands after `#`, so browsers do not send it to any server or to other sites.

## Limits

| Action | Per account | Per address of the caller |
|---|---|---|
| Login | 5 in 15 minutes | 20 in 15 minutes |
| Asking for a reset link or a registration code | 5 an hour | 20 an hour, together |
| Asking for an email change | 5 an hour | |
| Using a reset link | | 20 in 15 minutes |
| Entering a registration code | 5 for each code | 30 in 15 minutes |
| Entering the current password, to change the password or email address | 5 in 15 minutes | |
| Google login | | 30 in 15 minutes |

Attempts are counted in MongoDB before the password is checked, so parallel requests, a restart or a
second server do not give extra guesses. A successful login clears only the count of its own account.

Someone who knows an address can use up its five logins and lock its owner out for 15 minutes. The
owner can still log in after a password reset, which clears the count.

`TRUST_PROXY_HOPS` must be the number of proxies in front of the server that add to `X-Forwarded-For`:

- Too low: all visitors seem to have the address of the proxy and share one limit.
- Too high: a caller can write any address into the header and avoid the limit per address. The limit
  per account still holds.

## Credentials to replace

All of these were committed to this repository or were part of the public JavaScript. Removing them
from the current files does not help: assume that others have them. Never write a value into an issue,
a commit or a chat.

| | Credential | Where it was exposed | How to replace it |
|---|---|---|---|
| 1 | Zego server secret | Written in `Room.tsx` (commits `c429cc13` and `cc67c295`), then in every build that had `REACT_APP_ZEGO_SERVER_SECRET` | Zego console: reset it, or make a new project |
| 2 | MongoDB user and password | `server/.env` | Atlas: create a new user, switch the server, delete the old user. Check the network access list and the access history |
| 3 | `JWT_SECRET` | `server/.env` | A new random value of 32 characters or more |
| 4 | `JWT_REFRESH_SECRET` | `server/.env` | No longer used. Delete it |
| 5 | Stripe secret key (`STRIPE_KEY`) | `server/.env` | Stripe dashboard: roll the key. Check the log of requests |
| 6 | Stripe webhook secret | `server/.env` | Stripe dashboard: roll the secret of the endpoint |
| 7 | Cloudinary API secret | `server/.env` (two names) | Cloudinary console: new key pair, delete the old one |
| 8 | Password of the email account | `server/.env` | Revoke the app password and create one. Check the sent mail and the forwarding rules |

Not secret, no action needed: the Google client ID, the Stripe publishable key, and the Cloudinary cloud name.

Rewriting the Git history is optional once everything above has been replaced. It is not a substitute:
copies and forks keep the old history.

## Deployment order

The client and the server of this version only work with each other.

1. **Look for duplicate email addresses.** The server refuses to start when the unique indexes cannot be
   built. Run this for `users`, `instructors` and `admins`, on a read-only connection:

   ```js
   db.users.aggregate([
     { $group: { _id: { $toLower: { $trim: { input: '$email' } } }, stored: { $addToSet: '$email' }, count: { $sum: 1 } } },
     { $match: { $or: [{ count: { $gt: 1 } }, { $expr: { $not: [{ $in: ['$_id', '$stored'] }] } }] } },
   ])
   ```

   It also lists addresses with capital letters or spaces. Those accounts cannot log in until the
   address is corrected, because logins are compared in lowercase.
2. **Replace credentials 2, 5, 6, 7 and 8** with the current version still running, one at a time, and check
   the site after each.
3. **Prepare the settings of the new server:** a new `JWT_SECRET`, `TRUST_PROXY_HOPS`, `CLIENT_URL` (the links
   in emails start with it), and `ZEGO_APP_ID` and `ZEGO_SERVER_SECRET` with the *new* secret. Remove
   `JWT_REFRESH_SECRET`.
4. **Remove `REACT_APP_ZEGO_APP_ID` and `REACT_APP_ZEGO_SERVER_SECRET` from the client's hosting settings.** The
   build writes every `REACT_APP_` variable into the public JavaScript, even one that no code uses. `npm run
   build` therefore stops at any name that is not on the list in `client/scripts/checkEnv.js`. Running
   `react-scripts build` directly skips that check.
5. **Deploy the server, then the client at once.** Between the two, logins and calls in open pages fail.
   Everyone has to log in again.
6. **Revoke the old Zego secret** if step 3 made a new project instead. Delete old deployments of the client:
   they still contain it.
7. **Check:** log in as each role; reset a password; change an email address; make a call between a student
   and an instructor. Log in from two networks and confirm that `AttemptCounter` has a different entry for
   each: if not, `TRUST_PROXY_HOPS` is wrong.

To go back, redeploy both old versions together. Everyone logs in again. Accounts, passwords and email
addresses stay valid, but the old version needs `JWT_REFRESH_SECRET` and the Zego variables back, and with
them the problems that this version removes.

## Known limits

- Browsers send the refresh cookie only if the site and the API share a registrable domain, such as
  `www.example.com` and `api.example.com` (`SameSite=Strict`, as before). On unrelated domains, everyone has to
  log in again every 15 minutes.
- The access token is kept in `localStorage`. A script injected into the page could use it for up to
  15 minutes, or for as long as the page is open.
- The addresses of instructors whom an admin creates are not verified.
- A video token is valid for one hour, also after a block. Zego enforces the room in the token only if
  token privileges are switched on in its console.
- A block closes live connections only on the server that handles the request.
