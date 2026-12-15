# Adding to Marginalia from the Share menu and the Home Screen

Two Apple Shortcuts, built once on the iPhone (or the Mac). iCloud copies them to every
device signed in to the same Apple Account, so they appear on both.

| Shortcut | Where it shows | What it does |
|---|---|---|
| **Add to Marginalia** | the Share menu, on iPhone and Mac | the page or link you're looking at becomes a source |
| **Marginalia note** | a Home Screen widget, the Mac's menu bar, Siri | asks *Idea or Note?*, then for the words, and adds it |

Both send what you give them to `POST /api/add` on the Worker
([`worker/src/add.js`](worker/src/add.js)), carrying the sync key. A source is looked up
just as pasting the link into the page looks it up, and filed as **Unfiled** at the top of
Sources. Anything the lookup could not confirm is marked **Check**, as usual. A link that
is already a source is not added twice. Every open page picks the new item up on its next
pull, within 30 seconds.

You'll need the sync key: the same one you put after `#key=` when you set up a browser.

> The key is stored inside these shortcuts. Don't share them with anyone: whoever has
> them can read and change your notebook.

---

## 1. Add to Marginalia (the Share menu)

In the **Shortcuts** app, tap **+** to start a new shortcut, and name it
**Add to Marginalia** (tap the name at the top).

1. Tap the **ⓘ** (or the shortcut's name, then **Details**) and turn on
   **Show in Share Sheet**. On a Mac, also tick **Use as Quick Action → Share Menu**
   if it's offered. Close the details.
2. At the top a line now reads *Receive **Any** input from **Share Sheet***. Tap **Any**
   and leave only **URLs**, **Safari web pages** and **Text** ticked. On the same line
   *If there's no input*, choose **Get Clipboard**, so it also works on a copied link.
3. Add **Get URLs from Input** (*Get URLs from **Shortcut Input***). Without it Safari
   hands over the page's text instead of its address.
4. Add the action **Get Contents of URL**.
   - URL: `https://marginalia.liambwin02.workers.dev/api/add`
   - Tap the arrow (**Show More**):
     - **Method**: `POST`
     - **Headers** → **Add new header**: key `Authorization`, value `Bearer ` followed
       by your key (one space after *Bearer*).
     - **Request Body**: `JSON`. Add two **Text** fields:
       - `kind` = `source`
       - `url` = the **URLs** variable from step 3 (tap the field, then choose
         *URLs* from the variables above the keyboard, not *Shortcut Input*)
5. Add **Get Dictionary Value**: *Get **Value** for **message** in **Contents of URL***.
6. Add **Show Notification** and put the **Dictionary Value** variable in it.

### Optional: choose the idea, the type and "for later" as you share

Between steps 3 and 4, add:

- **Get Contents of URL** `https://marginalia.liambwin02.workers.dev/api/ideas`, method GET,
  with the same `Authorization` header. It answers with your idea names, then `Unfiled`.
- **Choose from List** on its result, prompt `Which idea?`.
- **Choose from Menu**, prompt `What is it?`, options `Essay`, `Paper`, `Book`, `Talk`,
  each holding a **Text** action with the same word. Save the **Menu Result**
  (**Set Variable** `Type`).
- **Choose from Menu**, prompt `When?`, options `Now` and `For later`, each holding a
  **Text** action with the same words.

Then add three more Text fields to the JSON body: `idea` = **Chosen Item**, `type` =
**Type**, `later` = the second **Menu Result**. The notification then reads *Added "…" to
Legibility, for later*. Sharing a source that is already there files it as chosen.

That's it. In Safari (or any app with a Share button) tap **Share → Add to Marginalia**.
A notification says *Added "The Use of Knowledge in Society"*, or what went wrong.

On iPhone, if it isn't in the row of apps, scroll the Share sheet down: it's in the list
of actions; **Edit Actions** can move it to the top as a favourite. On Mac it's under
**Share** in Safari's toolbar and File menu.

## 2. Marginalia note (the widget)

New shortcut, named **Marginalia note**.

1. Add **Choose from Menu**. Set the prompt to `Add to Marginalia`, and the two options
   to `Idea` and `Note`.
2. Under **Idea**, add a **Text** action that says `idea`.
   Under **Note**, add a **Text** action that says `note`.
3. After **End Menu**, add **Ask for Input**: *Ask for **Text*** with the prompt
   `What's the idea or note?` (Optional: in **Show More** turn on **Allow Multiple Lines**
   for notes.)
4. Add **Get Contents of URL**, set up exactly as in step 4 above, except the JSON body:
   - `kind` = the **Menu Result** variable
   - `text` = the **Provided Input** variable
5. Add **Get Dictionary Value** (*Value* for `message`) and **Show Notification**, as
   before.

An idea lands at the bottom of Contents, named with what you typed. A note goes on the
Notes page; a blank line in what you type starts a new paragraph.

### Putting it on the Home Screen

- **iPhone**: touch and hold the Home Screen → **Edit** → **Add Widget** → **Shortcuts**.
  Pick the single-shortcut size, add it, then touch and hold it → **Edit Widget** →
  choose **Marginalia note**. One tap opens the menu.
  It can also go on the Lock Screen, in Control Centre (**Add a Control → Shortcuts**),
  or on the Action button (**Settings → Action Button → Shortcut**).
- **Mac**: open the shortcut's details (ⓘ) and tick **Pin in Menu Bar**, so it's one click
  from any app. Or right-click the desktop → **Edit Widgets** → **Shortcuts**.
- **Siri**: "Hey Siri, Marginalia note".

## If something goes wrong

| The notification says | What to do |
|---|---|
| *Not added: no link in what was shared* | The shortcut sent the page's text. Add **Get URLs from Input** first and send its *URLs* as `url`. |
| *Marginalia did not accept the key* | The header must read `Bearer ` then the key, nothing else. |
| *Not added: …* | It says what was missing, e.g. an idea with no words. |
| *Added "…" (check it)* | The lookup couldn't confirm it (or it's a PDF link, which only the page can read). Open it under Sources and fix it, or drop the PDF on it. |
| nothing, or the whole web page appears | The URL in **Get Contents of URL** is wrong, or **Method** is still GET. |

## The endpoint

```
POST /api/add
Authorization: Bearer <SYNC_TOKEN>
Content-Type: application/json

{"kind": "source", "url": "https://…"}        a link, DOI, arXiv id, ISBN or title
   optional: "idea": "<title or id>" | "Unfiled", "type": "essay|paper|book|talk",
             "later": "For later" | "Now" | true
{"kind": "idea",   "text": "Maps that forget"}
{"kind": "note",   "text": "…", "title": "…"}  title is optional

→ 200 {"ok": true, "kind": "source", "id": "n…", "title": "…", "message": "Added “…”"}
   (with "already": true when that source was there before)

GET /api/ideas   (with the key)  →  ["Legibility", "Old maps", "Unfiled"]
```
