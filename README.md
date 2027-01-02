# Hostel attendance

Newton School of Technology × Stanza Living. Students look at a tablet in their hostel and are marked. Wardens, teachers and management see on a website who is marked and who is not, and email the parents of those who are not.

| Part | Where | For |
| --- | --- | --- |
| Website | https://stanza-attendance-azure.vercel.app | Admins, management, teachers and wardens |
| Tablet app, "Hostel Cam" | `tablet/stanza-tablet.apk`, one tablet per hostel | Scanning, nothing else |
| Database | Neon Postgres, Singapore | Everything below |

## Who may do what

| Role | Sees | Does |
| --- | --- | --- |
| Admin | All hostels | Everything: students, faces, corrections, times, tablets, logins, the email text |
| Management, teacher | All hostels | Emails parents, downloads the month for Excel |
| Warden | One hostel | The same, for that hostel |

Add logins under Settings. People sign in with Google, using the address that was added, or with a password. An address that was not added cannot get in. Students cannot register themselves.

On a phone the website works like an app. iPhone: open it in Safari, tap Share (on newer iPhones in the menu beside the address), View More, Add to Home Screen. Android: tap the round button with your initials, Install as an app. Installed, it stays signed in for 30 days, in a browser for 12 hours.

## Every day

1. Tablets open and close by themselves at the times under Settings. A window has to start and end on the same day.
2. The first scan of the day counts. The tablet always shows its camera, and after a scan the student's face, name, room, date and time. Who is marked and who is not is only on the website.
3. After closing time everyone without a mark is absent. **Email parents** on the Attendance page shows the text and the list first, and nobody gets the same email twice. It warns when a tablet has been silent, because it may still hold marks.

Without internet a tablet goes on and sends its marks later.

## Tablets

Android 8 or newer with an ARM processor. Set a bypass code on the website first, then for each tablet:

1. Reset it, or use a new one. Skip every sign-in and set no screen lock. Join the Wi-Fi.
2. Under Settings, About tablet, tap Build number seven times, then turn on USB debugging.
3. Plug it into a computer with this folder, Node.js and Android's `platform-tools`, and run `npm run tablet`. This installs the app and locks the tablet.
4. On the website open Tablets, Connect a tablet, and hold the code in front of the tablet's camera.

Installed by hand instead, the app works too, but people can leave it. To leave a locked tablet, hold a finger on the screen for three seconds and type the bypass code. Holding the power button still restarts a tablet; the app then comes back by itself.

## What is stored

Name, room, hostel, parent's email, one face photo of about 26 KB, and 512 numbers that describe the face (2 KB). Attendance, refused scans (readings, no pictures) and emails sent. The tablet keeps names, rooms and face numbers of its hostel, no photos. Scans are never stored as pictures. Removing a student erases the photo, the face and the parent's email.

Neon's free plan keeps only six hours of history. For real use, move to a paid plan or export regularly.

## Server settings (Vercel, Environment Variables)

| Name | What |
| --- | --- |
| `DATABASE_URL` | Set by the Neon integration |
| `FIREBASE_PROJECT_ID` | Google sign-in. Not secret |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | The account that emails parents. For Gmail: `smtp.gmail.com`, `465`, the address, an app password |
| `SETUP_CODE` | Only for making the first admin in an empty database |

Deploy again after changing one. Google sign-in passes through a page on Firebase Hosting (folder `signin`, published with `cd signin && firebase deploy --project attendance-stanza`), because browsers often block sign-in windows. If the website's address changes, change it in `signin/site/signin.js`, in `MainActivity.kt` and in Firebase under Authentication, Settings, Authorized domains.

## Development

`npm start` runs everything on this computer at http://localhost:4600 with its own database in `data/`, and prints a setup code. `npm test` runs the tests. The app: `cd tablet && gradle assembleRelease` with JDK 17 and Android SDK 36. An update only installs over the old app if it is signed with the same key, so keep a private copy of `tablet/stanza.keystore` and `tablet/signing.properties`.

## How sure is it

The check for photos and phones, and the face recognition, were measured by the first author on recordings: of 178 photos, screens and cut-outs held up, 15 got through, all of them printed faces worn like a mask. 4,752 scans of 99 people were all recognised. It has not been measured yet on the hostels' own tablets and students. Models and licences: `models/README.txt`, `tablet/models/README.txt`.
