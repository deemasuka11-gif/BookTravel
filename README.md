# BookTravel

Node.js bus-booking service with a public passenger site and a password-protected operator dashboard. No dependencies.

## Run locally
    OPERATOR_PASSWORD="choose-a-long-password" npm start
    npm test

- Passengers: `/` (or `/passenger.html`)
- Operator: `/operator.html` (shows a login page until you sign in)

## Environment variables (set in Render → Environment, never in GitHub)
| Name | Purpose |
|---|---|
| `OPERATOR_PASSWORD` | Required, at least 8 characters. Without it, operator login is disabled. |
| `OPERATOR_USER` | Login username (default `Dee Masuka`). |
| `OPERATOR_NAME` | Operator name shown on trips and the dashboard (default `Mongu Express`). |
| `SESSION_SECRET` | Signs login cookies. Render generates it from `render.yaml`. |
| `DATA_FILE` | Optional path for the data file. |

## Render
Build Command: `npm install` · Start Command: `npm start`

**Data warning:** bookings are stored in `data.json`. On Render's free plan that file is lost on restart/redeploy. Move to a real database before taking real bookings.

## Security notes
- Only `passenger.html`, `operator.html` and `login.html` are served; `data.json` and the source are not downloadable.
- `data.json` is in `.gitignore`. If it was committed earlier, run `git rm --cached data.json`.
