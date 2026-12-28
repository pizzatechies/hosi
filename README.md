# Hospital system

One system for a whole hospital, from a two-room clinic to a referral hospital, with ready-made set-ups for eye,
dental, and ear, nose and throat hospitals. Each hospital gets its own installation and its own database, so records
from two hospitals never mix. Staff open it in a browser on a computer, tablet or phone.

Powered by [Pizza Technologies](https://pizzatechnologies.dpdns.org).

## Try the demo

You need [Node.js](https://nodejs.org) 22.18 or newer.

```bash
npm install
```

```bash
npm run demo
```

Open http://localhost:3000 and pick a person on the sign-in page. Everyone's password is `demo-hospital`. The names and
figures are made up. The demo only answers on the computer it runs on, because its passwords are public.
To start again with fresh sample data, stop it and rename the `data/demo` folder.

## Install for a real hospital

### On a Windows computer

Run `Hospital-System-Setup.exe` on one computer that stays on (64-bit Windows 10 or newer). Everything is included and
nothing else needs installing. At the end it opens, and you create the administrator. It then starts with Windows, and staff open it from the desktop, or in a browser on any device in the building.

- Windows may say the publisher is unknown, because the file is not signed yet. Choose **More info**, then **Run anyway**.
- If other devices cannot open it, set this computer's network to **Private** in Windows settings.
- **Look after the system** in the start menu resets a password, makes a backup, goes back to a backup, or restarts it.
- **Try the demo** in the start menu opens a sample hospital, kept apart from the real one.
- Records, settings, logs and daily backups are in `C:\ProgramData\Hospital System`. Removing the program keeps them.
- To update, run the newer installer. Records stay.
- Creating the administrator needs no code on this computer. From another device it asks for one, so that nobody else on the
  network can do it first. **Look after the system** shows that code.

Each push builds the installer and tests it on Windows: on GitHub open **Actions**, **Windows installer**, the newest run,
**Artifacts**. To build it yourself on Linux: `bash windows/build.sh`.

### With Docker

1. Copy the example settings, then open `.env` and set a long `DB_PASSWORD` (letters and numbers only).

   ```bash
   cp .env.example .env
   ```

2. Build and start.

   ```bash
   docker compose up -d --build
   ```

3. Read the one-time setup code.

   ```bash
   docker compose logs app
   ```

4. Open `http://<this computer>:3000`, enter the code, choose the kind of hospital and create the administrator.
   There is no default password. The Administration page then lists what is left to do.

### On one computer, without Docker

The database is built in and lives in `data/hospital`. It is meant for trying things out: a power cut can damage it.
For real patients set `DATABASE_URL` to a PostgreSQL server, or use one of the two ways above.

```bash
npm install
```

```bash
npm run build
```

```bash
npm start
```

Open it on the same computer to create the administrator. From another device it asks for the setup code printed in that
window. To use a PostgreSQL 16 server instead, set `DATABASE_URL`.

### Before you open it to the internet

Inside one building on a trusted network, plain `http` works. Anywhere else, put an HTTPS proxy such as Caddy or
nginx in front, and set `LISTEN=127.0.0.1` and `TRUST_PROXY=true`. Passwords and patient records must not travel
over the internet without HTTPS.

## Settings outside the app

| Name | Meaning | If left out |
| --- | --- | --- |
| `DATABASE_URL` | PostgreSQL address | Built-in database |
| `DATA_DIR` | Folder of the built-in database | `data/hospital` (demo: `data/demo`) |
| `PORT` | Port to listen on | `3000` |
| `HOST` | Address to listen on | `0.0.0.0` (demo: `127.0.0.1`) |
| `TIMEZONE` | The hospital's time zone | `Africa/Nairobi` |
| `TRUST_PROXY` | `true` when an HTTPS proxy sits in front | `false` |
| `SETUP_CODE` | A setup code of your own | A new one is printed at each start |
| `DEMO` | `true` loads the sample hospital | `false` |

Everything else (name, logo, prices, tax rates, departments, roles) is changed inside the app under Administration.

## Backups

**Copy backups to another place regularly.** A backup on the same computer does not survive theft, fire or a failed disk.
Backups hold patient records, so keep them somewhere locked or encrypted.

- **Windows installer:** a copy is made every day in `C:\ProgramData\Hospital System\backups`, one file for each day of
  the week and one for each month. **Look after the system** makes one by hand and restores one.
- **Docker:** a copy is made every night in `backups/`, one file for each day of the week and one for each month.
  If a night fails, `docker compose logs backup` says so.
- **Built-in database:** a copy is made every day in `data/backups`, and the last 14 are kept.
- **By hand**, without Docker. Stop the system first if it uses the built-in database.

  ```bash
  npm run backup
  ```

To restore with Docker, into a new and empty installation, start only the database:

```bash
docker compose up -d db
```

Then load the copy (change the file name to yours) and start the rest:

```bash
docker compose exec -T db pg_restore -U hospital -d hospital --no-owner --exit-on-error --single-transaction < backups/day-1-Mon.dump
```

```bash
docker compose up -d
```

Without Docker, `npm run restore <file>` does the same. It refuses to write over existing records. Practise a restore
before you need one.

If the last administrator forgets their password, run this on the server:

```bash
npm run reset-password <username>
```

With Docker, that is `docker compose exec app node server/tools/reset-password.ts <username>`.

## What is inside

- **Front desk:** patients, appointments, queues with a waiting-room screen, visitors
- **Clinical:** triage and early warning score, consultations, emergency, wards and beds, medicine rounds, theatre with
  safety checks, intensive care, maternity, vaccination, dialysis, physiotherapy
- **Dental:** tooth chart, treatment plans with a printed estimate, braces, crowns and dentures sent to a workshop
- **Eye care:** examinations, glasses prescriptions, glasses orders with frames from stock, eye treatments
- **Ear, nose and throat:** examinations, hearing tests with a printed chart, hearing aids, treatments
- **Diagnostics:** laboratory with a second check before release, imaging, blood bank
- **Pharmacy and stores:** allergy and interaction warnings, batches and expiry dates, controlled drugs, purchasing
- **Money:** bills, cash, M-Pesa and card payments, insurance claims, accounts, budgets
- **People:** staff, rotas, leave, attendance, payroll with PAYE, NSSF, SHIF and housing levy
- **Support:** ambulance, equipment, laundry, kitchen, cleaning, mortuary, incidents, reports including MOH 705 and 717

A hospital switches off what it does not have. Every view or change of a patient's record is logged.

## Not connected yet

These need accounts with outside bodies, so this version records them by hand:

- **M-Pesa:** the cashier types the M-Pesa code. The system refuses a code that was already used, but it does not ask
  Safaricom whether the money arrived.
- **SHA and insurers:** claims are prepared here and submitted by hand.
- **KRA eTIMS:** receipts are not sent to KRA and are not tax invoices.
- **Lab and imaging machines:** results are typed in. Images stay in the imaging system.
- **SMS and email:** nothing is sent.

## Have these checked before treating real patients

The Administration page asks for these too.

- **Clinical use:** a clinician at the hospital should walk through each department with made-up patients first. The
  system supports clinical judgement. It does not replace it, and it is not a certified medical device.
- **Normal lab ranges** are common adult values. Your laboratory must set its own.
- **Medicine interaction checks** cover only a short list of well-known serious pairs. Your pharmacist should extend it.
- **Vaccine dates** come from published summaries of the Kenyan schedule. Confirm them with the Ministry of Health.
- **Prices and SHA cover** are blank or examples.
- **Tax rates** follow the KRA PAYE brochure for 2026/27 and the NSSF limits from February 2026. They change by law, and
  the accountant can edit them.
- **Data protection:** in Kenya a hospital must register with the Office of the Data Protection Commissioner.

## For developers

One Node.js program serves the API (`server/`) and the built web app (`web/`). Most simple departments are declared in
`server/registers/definitions/`: a definition there gives the table, API, permissions, screens and patient history.
Work where a mistake harms a patient or loses money is written by hand in `server/modules/`.

```bash
npm test
```

```bash
npm run typecheck
```

Tests use the built-in database. To run them on PostgreSQL, set `TEST_DATABASE_URL` to a server where they may create
databases. A field added to a definition is added to running hospitals at their
next start. Changes to the hand-written tables need a new numbered file in `server/db/migrations/`.
The design is in `docs/superpowers/specs/`.
