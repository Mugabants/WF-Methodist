# User guide

The system has two parts:
- The **member app**, for every member, on a phone or a computer.
- The **administration dashboard**, for leaders, treasurers and administrators.

Both use the same account. A leader can sign in to both.

---

## Part 1: Member app (`/app/`)

### Without an account

On the sign-in page, **Continue without signing in** opens News, Events and Documents for anyone, with no account needed. Choose your branch at the top of each list. Only items a leader has marked **Show without sign-in** appear here.

To sign up for an event, open it and enter your name and an email address or phone number. You get a cancellation link, which is saved on that phone. Keep a copy if you might cancel from another device. If your email or phone matches your member record, leaders will see that you are a member.

### Getting started

1. Open the member app link your branch shared and choose **Create an account**.
2. Enter your name, email, optional phone, your **branch**, and a password (at least 8 characters, with letters and numbers).
3. Your membership starts as **pending** until a leader at your branch confirms it. Until then you can sign in and edit your profile, but you won't receive branch announcements and you can't use the directory or prayer wall.

**Install it like an app.** On Android or Chrome, use the browser menu and choose *Add to Home screen* or *Install app*. On iPhone, open it in Safari and choose *Share → Add to Home Screen*.

**Forgot your password?** On the sign-in screen, choose *Forgot your password?* and enter your email. The link we send works for one hour. Resetting your password signs you out on all other devices.

### The five tabs

| Tab | What it is for |
|---|---|
| **Home** | A greeting, the latest news and upcoming events |
| **News** | All announcements for your branch and the levels above it. Filter by category. Urgent items are marked. |
| **Events** | Upcoming events you are invited to. Register or cancel; the app shows when an event is full or cancelled. *My event history* lists past events and your attendance. |
| **My card** | Your digital membership card with a QR code. Anyone who scans it sees only your first name, surname initial, branch and status. |
| **More** | Prayer requests, member directory, financial summaries, documents, information about the Federation, leadership, and your profile |

The **bell** at the top shows your notifications: new announcements, event reminders, and replies about your prayer requests.

### Prayer requests (More → Prayer requests)

- **Branch wall**: requests from your branch that a leader has reviewed. Tap **I prayed** to let the person know (tap again to undo).
- **My requests**: everything you have sent and its status:
  - *Waiting for review*
  - *Shared* (on the wall)
  - *Read by leaders* (for leaders-only requests)
  - *Not shared*

**To send a request:** choose **New request**, write it, then choose who it is for:
- **My branch prayer wall** is shown to your branch after a leader reviews it.
- **My leaders only** is never shown to other members.

Tick **Do not show my name to other members** to post anonymously. The leaders who review requests can always see who sent them.

When your prayer is answered, choose **Mark answered** so others can rejoice with you. You can **Withdraw** a request at any time, and it disappears for everyone.

### Member directory (More → Member directory)

The directory helps members of the same branch and district find each other. **Nobody is listed unless they choose to be.**

- To be listed, go to **More → My profile → Member directory**, tick **List me in the member directory**, choose whether to show your phone number and email address, and choose **Save directory choices**.
- Your address, date of birth and membership number are never shown in the directory.
- Switch between **My branch** and **My district**, and search by name. Tap a phone number to call or **Email** to write.
- To leave the directory, untick the box and save. You disappear straight away.

Only members whose membership is **active** can see the directory.

### Sharing news, events and documents (More → Share)

Anyone with an account can share with their branch:

- **News**: a title and message. Also from the **Submit news** button on the News tab.
- **Event**: title, start and end, place, number of places. Also from **Submit an event** on the Events tab.
- **Document**: a PDF, Word, Excel or image file up to 15 MB. Also from **Upload a document** under Documents.

Nothing is shown to anyone else until a leader approves it. **More → My submissions** shows what is waiting, published or not published (with the leader's reason). You can withdraw an item while it is still waiting. You get a notification when it is reviewed.

### Your profile (More → My profile)

Update your name, phone, address and date of birth, change your photo (it appears on your card), choose your directory settings, and change your password. Changing your password signs you out on your other devices.

---

## Part 2: Administration dashboard (`/admin/`)

### Scope: what you can see

Everything in the dashboard is limited to **your scope**, which is shown at the top right. Your scope is the unit where you were given a role and every unit below it. For example:
- A **Branch Administrator** sees only their branch.
- A **District Administrator** sees every branch in the district.
- A **National Administrator** sees everything.

The menu shows only the sections your role allows.

### Overview

Member totals by status, finance figures (if you can see finance), monthly and annual trends, and outstanding contributions, all for your scope.

### Members

- **Search and filter** by name, number, status or unit.
- **Add** a member, or **Import** a CSV file (up to 2 MB). The file needs the columns `first_name`, `last_name` and `unit_code`, and may include `email`, `phone` and `status`. Every row is checked before anything is saved.
- **Export** the filtered list to CSV.
- Open a member to edit details, change their **status** (pending, active, inactive, suspended, deceased), upload a photo, or **reissue the card**. Reissuing cancels the old QR code.
- **Confirming new members:** filter by *Pending* and set each member's status to *Active*.

### Announcements

Write a title and message and pick a category. Mark it *urgent* if needed. Then choose the **audience**: one or more units in your scope. You can save it as a draft, publish it now, or schedule it for later. For each announcement the list shows how many members it was **delivered** to and what share have **read** it. You can attach files of up to 8 MB.

### Events

Create an event with a date, time, location, optional capacity and the units invited. Members invited are notified and can register. On the day, open the event to **check in** attendees, then view the **attendance report**.

### Sharing with people who are not signed in

News, events and documents are for members only unless you tick **Show without sign-in**:

- **Announcements**: on the form, or later in the announcement's details (even after it is published).
- **Events**: on the event form. People without an account can then also sign up. They appear in the registrations list marked **No account**, with their email or phone, and can be checked in like anyone else. Their sign-ups use the same places as members' sign-ups.
- **Documents**: when uploading, or with the **Without sign-in** box in the documents list.
- **Approvals**: tick **Also show without sign-in** next to **Approve and publish**.

Anyone with the member app link can read these items, so never tick the box for internal notices, finances or personal details.

### Approvals

Lists news, events and documents members have sent in from branches in your scope; the number next to **Approvals** in the sidebar is how many are waiting. Check the details (open documents with the download button), then **Approve and publish** or **Reject**. A rejection needs a reason, which is sent to the person so they can fix it and send it again. Approved news and events notify the branch just like ones you post yourself.

To let someone approve without other admin rights, give them the **Content approver** role (see Accounts and roles).

### Prayer requests

This screen appears for anyone with the *Moderate prayer requests* permission (all administrator roles by default).

- The list opens on **Waiting for review**. A badge in the menu shows how many requests are waiting.
- **Branch wall** requests:
  - **Share on wall** publishes the request to the member's branch.
  - **Do not share** keeps it off the wall. You can add a kind note for the member, such as "I'll call you this week."
  - **Remove from wall** takes down a request that was already shared.
- **Leaders only** requests are never shown to members. Choose **Mark as read** so the member knows their leaders have seen it.
- You always see who sent a request, even when it is anonymous to members. Please keep requests confidential.
- The member is notified of every decision, and every decision is recorded in the audit log.

### Finance

The finance module follows a **maker-checker** process:
1. A treasurer **records** a transaction: income or expense, category, amount, date, reference, and optionally the member and the contribution it pays. They can attach a proof of payment (up to 6 MB).
2. A **different** authorised person **approves** or **rejects** it. Rejections need a reason. Nobody can approve their own entry.
3. Approved entries can never be edited or deleted. To fix a mistake, choose **Correct**. This creates a reversal entry, which also needs approval.

Other finance tools:
- **Statement**: income, expenditure and net for a period and unit (approved entries only). **Export** as CSV, Excel (XLSX) or PDF.
- **Obligations**: expected contributions (for example annual subscriptions) with due dates. Payments recorded against an obligation reduce what is outstanding once they are approved, and overdue obligations are flagged.
- **Publish summary**: shares totals by category for a period with the members of a unit. Individual contributions are never shown. You can unpublish a summary.

### Documents and information

Upload documents (PDF, Word .docx, Excel .xlsx, PNG or JPG; up to 15 MB) to a category and a unit. Members of that unit and the units below it can download them. Holders of *Edit organisation information pages* can edit the **About** pages (history, vision, mission, objectives, contact).

### Organisation

Add units (provinces, districts, branches) under the units you manage, edit them, or move them to another parent.

### Accounts and roles

- Create login accounts and give them a **role at a unit**. A person can hold several roles at different units. The new person gets a temporary password, shown once, which they must change at first sign-in.
- To let someone approve member submissions, choose **Content approver** when creating the account, or open an existing account's roles and add **Content approver** at their branch (or a district, to cover every branch in it).
- Deactivate an account to block sign-in immediately.
- Super Administrators can change which permissions each role has.

### Audit log

A permanent record of sign-ins (including failed ones), member changes, announcements, finance actions, prayer moderation and other changes: who did what, when, from which IP, with before and after values. Nobody can edit or delete it.

---

## Getting help

- **Members**: contact your branch leader.
- **Leaders**: contact the administrator at the level above you. Technical problems go to the system administrator, who can check the server logs (`APP_LOG_DIR`).
