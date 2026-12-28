# Hospital ERP: design

Approved 28 December 2026 ("Build it, separate").

## Intent
Pizza Technologies needs one hospital system it can install for many hospitals, from a small clinic to a
large referral hospital. Each hospital gets its own installation, database and branding.
(The "product for many hospitals" reading was stated to the owner as an assumption and not corrected.)

## Goals
- Staff sign in and see only what their role needs. One person can hold several roles (small clinics).
- An order made by a doctor reaches the lab, imaging or pharmacy, and its charge lands on the bill by itself.
- Departments a hospital does not have can be switched off.
- Allergy warnings, no dispensing of expired stock, and a log of every view or change to a patient record.
- Kenyan presets (KES, M-Pesa, SHA, PAYE/NSSF/SHIF/housing levy, MOH 705/717 figures), all editable.
- A demo hospital with sample data.
- Every screen and printout carries "Powered by Pizza Technologies", linked to https://pizzatechnologies.dpdns.org.
- Works on a local network with no internet: no fonts, scripts or styles from other sites.

## Departments
Front desk (registration, appointments, queues, visitors) · Clinical (triage, consultation, emergency, wards and
beds, nursing, theatre, ICU, maternity, dental, dialysis, physiotherapy, vaccination) · Diagnostics (laboratory,
radiology, blood bank) · Pharmacy and stores (dispensing, batches, purchasing, suppliers) · Money (billing,
payments, claims, accounting, budgets) · People (staff, rotas, leave, attendance, payroll) · Support (ambulance,
maintenance, laundry, kitchen, cleaning, mortuary) · Management (dashboards, reports, incidents, users, audit).

Added the same day at the owner's request ("add eye care hospital and dentist hospital and ENT"):
- **Eye care**: examinations, glasses prescriptions, glasses orders (frame sold from stock), eye treatments.
- **Ear, nose and throat**: examinations, hearing tests graded from the better ear (WHO 2021), hearing aids, treatments.
- **Dental, enlarged**: tooth chart, treatment plans charged only when done, braces, workshop orders.
- Set-up choices for an eye, dental or ENT hospital; queues, roles, prices, diagnoses and printouts for each.
- Theatre bookings now name the side (right, left, both).

## Not live in the first version
Automatic M-Pesa prompts, SHA claim submission, KRA eTIMS, lab machine connections. Staff type codes or export files.

## Anti-goals
- Patient records from two hospitals ever sharing a database.
- A bill, stock level or ledger that can drift out of agreement with the others.
- A default password on a real installation.

## Approaches considered
1. **Separate installation per hospital (picked by the owner).** Records never mix and a clinic can run on one local
   computer. Cost: each hospital is updated separately.
2. One shared system for all hospitals. One update for everyone, but one outage or mistake affects every hospital.

## Builder's calls
- Web app: React front end, Node.js API, PostgreSQL. One process serves both. Runs with Docker Compose.
- With no `DATABASE_URL`, an embedded PostgreSQL (PGlite) is used, so a demo needs only Node.js.
- Money is stored in cents as whole numbers. Every charge, payment, receipt of goods, issue of stock and payroll
  posts a balanced journal entry in the same transaction.
- Simple registers (visitors, laundry, mortuary, ...) are declared once and share one engine. Workflows where a mistake
  harms a patient or loses money (orders, results, dispensing, beds, billing, payroll) are written by hand.
- One open visit per patient and one bill per visit.
