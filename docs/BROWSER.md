# A browser for a coding job

A coding job can have a web browser of its own: it opens pages, reads them,
clicks, types, scrolls, looks at a picture of the page and saves a page into
its checkout. It is off unless you turn it on, and each job gets it only when
you ask for it. This is not the browser of the chats, which has its own profile
where you may be signed in; a job never gets that one.

## Turn it on

You need Chrome or Chromium on the machine the core runs on. Nothing is
downloaded. The core looks in the usual places; set `ANNEX_BROWSER` to the
program's path if it is somewhere else.

```yaml
browser:
  jobs:
    enabled: true
```

Then ask for it with the job, and name the sites it may read:

```bash
annex code "Read the release notes on docs.example and update our config" \
  --browser --site docs.example
```

| Option | What it does |
|---|---|
| `--browser` | Gives the job a browser. Every address is put to you |
| `--site <name>` | Pages of this site open without a question. Repeat it for more |
| `--local-site <host[:port]>` | A host on your own network the job may open. Repeat it for more, at most 10 |

A site covers its subdomains too: `docs.example` also opens `api.docs.example`.
`--site "*"` is every public site, so nothing the job reads is put to you; its
links and addresses that seem to do something still are.

`--site` and `--local-site` turn the browser on by themselves. Over HTTP the job
takes a `browser` field; see [the API](API.md#start-a-task).

Only the owner token can start such a job. It must be a coding job with the
tier `commands` or `ask`, on a model that uses Annex's own tools: a
[subscription](SUBSCRIPTIONS.md) runs its own. If a named token writes to the
job later, the job loses its browser. With `container: true` the commands run in
the container and the browser runs on the host.

## What it asks you

| The job wants to | You are asked |
|---|---|
| read a page of a listed site or host, scroll, take a picture | no |
| save a page or a picture as a new file in its checkout | no, it is part of the changes you review |
| open any other address | every time, with the whole address |
| open a new address in a `local-only` job, also on a listed site or host | every time it is new, with the whole address |
| open a link or address that reads as if it does something (`Delete`, `/logout`) | every time |
| press a button, tick a box, type or choose something | every time, with the address of the page, all the words on the control and the text |
| send a form | in the same question: where it goes, every value in it (a password only as "a password"), and whether cookies go along |
| send anything else after a step you allowed (a script's `POST`, a redirect that sends the form on) | every time, with the method, the address, what is sent as far as [it can be shown](#passwords-in-a-question), its type, the headers the page added and whether cookies go along, at most 5 per step |
| fill in a password, a code or a card number, or upload a file | it cannot |

These questions are at the `publish` [tier](API.md#safety-tiers-and-approvals):
a named token cannot answer them, and "always" counts as once. If the page or
the control changes while you decide, nothing is done and the job has to read
the page again. A question too long to show whole is not asked, and the step is
refused.

**Nothing is sent without a yes for exactly that.** To send is any request but
`GET` and `HEAD`. A page that sends when nobody pressed anything, from a frame
or a worker, or as it is left, is refused without a question. If a form changes
after you said yes, you are asked again about what it really sends. A file or a
long text is refused. This also stops the
statistics many sites send. Pages that load their content with `POST` or ask
the server first with `OPTIONS` stay partly empty; that is accepted.

So a button whose script sends something asks twice: for the press, and for
what is then sent. That is on purpose, because the first question cannot know
what the script will do.

**A yes is for one exact request.** A form goes without a second question only
if everything in it is what you were shown, its passwords too, and if it takes
no cookies when the question said there were none.

### Passwords in a question

Everyone who may read the job can read its questions, so they are written like
this:

- **What a password field held is hidden**, whatever the field is called: in
  the address, the names of headers, the type and the body, and in the words of
  the page. This counts for every password field the core saw on any page of
  the job, also when it was a text field later, and for what the job typed into
  a field that became one. A field that by its name or label is for a password,
  a code or a card number counts too. The core looks each time it reads a page,
  and before each question. It also knows the value in capitals, percent
  encoding, base64 and hex, and with characters in it that nobody sees. One of
  three characters or fewer is hidden only where it stands by itself.
- **What you have to judge is always written out**: the words on the button or
  field, the values and the address of the form you are shown, the text the job
  types and the address it opens. A page could otherwise hide the amount from
  you by putting the same text into a password field nobody sees. If the page
  does hold such a text as a password, the question says so behind it: `(the
  page holds this, or a part of it, as a password)`. Only the fields that are
  for a password themselves stay hidden.
- **After the press, a value is written out only if it belongs to the form you
  were shown**: a field of that form, sent to the site that form goes to. If
  a script changed it to a known password, it is hidden.
- **Every other value is described**, with its name:
  `note=(text, 16 characters)`. That is what a script sends, what goes on to
  another site, and everything the core could not check against the
  password fields at the moment it was sent.
- **A script's JSON is a line for each value**, such as
  `items[0].id: (a number, 1 character)`: ten at most, then how many more.
- **A value whose name says password is hidden too**, in a question about sending
  and in an address on the timeline, also after its `#`: `pwd`, `pass`, `pw`,
  `pin`, `otp`, `code`, `secret`, `token`, `key` and names made with them, such
  as `apiKey`, `login_code`, `oauth_code` or `gift_code`. Whole words count, so `postcode`, `product_code`
  and `passengers` are shown. In a form the type of the field goes first: a
  password field is always hidden, and a choice, a tick, a date or an email
  address is not hidden for its name.

If what is hidden is not what the page held when you were asked, the question
says so: `(a password, but not one the page held when you were asked: 16
characters)`. A page can put anything there, so say no unless you know why.
Headers the page added are shown by name and length. Of cookies you are told
only that they go along, yes or no; in the question about a form, yes means that
the browser has some for that address.

A site whose name holds a known password is not asked about, because you could
not see where it goes. After more than 500 different passwords, or 16 KB of
them, in one job nothing more is asked, and what the job reads and the timeline
shows is only a kind and a length. The same passwords are hidden in what
the job reads of a page and on the timeline. For this the core keeps them in
memory while the job's browser lives, and never on disk.

**What this does not cover.** Names of fields and the path of an address are
always shown, so a page that puts a password there is caught only if a field
held it. That is also so for a field of the shown form that a script fills with a
password from somewhere else. A password in a frame from another site, in a
closed shadow root, or in a field that a script filled and emptied again between
two looks is not seen. Nor is one that a page writes in some other way, such as
in pieces or encrypted. The names that say password are mostly English ones, and
a code with an unknown word beside it is shown. The question before
`browser open` shows the whole address, and a text field the job reads is shown with its value
whatever it is called. Pictures and saved pages are as the page made them.

The words of a page come to the model as data between two marks that are new
each time, on one line and without hidden characters where they could pass for
something else. Addresses a page was refused are between the marks too. A page cannot answer a question: only your answer does. A page's own
question box ("Are you sure?") is always answered no.

**A listed site can still receive things.** Opening an address sends that
address to the site, so list only sites you would trust with what the job
knows. Pages also load pictures, scripts and frames from other public sites, as
in any browser, and those are not put to you, also not in a `local-only` job. A
page could put what it knows into the address of a picture. In a `local-only`
job a page does not go on to another address by itself: the job has to ask.

## The gate

All traffic of the browser goes through a small proxy inside the core, on this
machine only: every page, frame, window and worker. For each request it looks
the name up once, refuses private, local and reserved addresses, connects to
the address it checked, and checks the address it is really connected to. A
name that leads to your router is refused, whatever the name is.

To see what is sent over `https` as well, the gate opens those connections
itself. This browser, and no other, trusts a certificate the gate makes for it
in memory at each start; the gate checks the certificate of the real site, and
refuses the site if it is not good. It knows the public certificate authorities
that come with Node, so a site with a certificate of your own is refused unless
`NODE_EXTRA_CA_CERTS` names it for the core. There is no other way to allow
one: `NODE_TLS_REJECT_UNAUTHORIZED=0` in the core's environment changes nothing
here.

The gate speaks HTTP/1.1 to sites. A site that speaks only HTTP/2 does not
open, and the job is told "it speaks only HTTP/2, which this browser cannot".

A host you list with `--local-site` answers only its own pages, and only while
the job is on them. Each such host gets a browser session of its own that ends,
with its cookies and open connections, when the job goes elsewhere; the
public sites share another one. A page from elsewhere, a frame, a redirect or a
page already left does not reach the host, and frames from elsewhere are not
shown on its pages. The core itself is never reached.

The gate also refuses live connections (WebSockets), because what goes over
them cannot be put to you, and service workers, because they go on after their
page. It takes at most 64 KB of headers, waits 30 seconds for an answer and 60
for more of it, and ends a request after 10 minutes.

Addresses that would start another program (`mailto:`, `tel:`, `vscode:` and
every kind but `http` and `https`) are blocked in the browser, also when they
are pressed; the page may be gone after one. There are no extensions. Chrome's
own calls to its maker are switched off where there is a switch, and the gate
refuses any other it sees over `https`, without telling the job. That includes
the check behind Chrome's warnings about dangerous sites, so there are none.

Each browser starts with an empty profile in the core's data folder, with no
sign-ins, and with a home folder of its own. On Linux the browsers share one
thing, the list of the machine's fonts, because making it takes seconds. The
profile and a small folder for Chrome's temporary files are deleted when the
job's work ends, also when you stop the job or when Chrome crashes.

When you stop a job, or the core closes, its browser is over at once, in the
middle of a page too: the gate closes first, then Chrome, and every question the
browser still had waiting is refused. After that nothing can be asked, answered
or sent for that job. A job whose time or budget is used up ends after the step
it is in, and its browser is gone before the job counts as over. A browser that
does not start, or reaches one of its own limits, ends the same way while the
job goes on.

While [a secret is stored](SECRETS.md), the browser runs behind the shield like every other program of an
agent. One that was open when you stored the first secret is closed at its next step, and the job goes on
without it.

On a Mac, and on Ubuntu with its AppArmor rules for user namespaces, Chrome can't start behind the shield:
the system doesn't allow Chrome's own sandbox inside another one. There a job has no browser while a secret is
stored, and the job is told so. Annex doesn't switch Chrome's sandbox off to get around that.

If the core is killed, Chrome stops with it, and the core deletes what is left
at its next start.

## Limits

| `browser.jobs` | Default | From, to |
|---|---|---|
| `pages` | 50 pages opened | 1 to 1000 |
| `minutes` | 15 minutes open, not counting the time it waits for you | 1 to 240 |
| `memoryMB` | 1500 MB for Chrome and all its processes | 300 to 32768 |
| `megabytes` | 200 MB of traffic with the sites, both ways, headers included | 1 to 10000 |

At a limit the browser closes and the timeline says which one it was. The job
goes on without it. The limits count again when you send the job a message and
it does another round. On Windows the memory limit is not enforced.

Chrome has 20 seconds to answer each thing the core asks of it, not counting the
time a question waits for you. On a busy machine its start may take longer: the
core waits as long as Chrome is at work, and gives up when it does next to
nothing for 20 seconds. On Windows it gives up after the first 20 seconds.

## Watch it

Each page is a step on the task's timeline, in the web app and in the terminal.
While the browser is open, the task's page in the web app shows the address and
a picture that is renewed every few seconds. You can only watch. The picture is
for the owner token only. There is none of a page that holds [a stored
secret](SECRETS.md#hiding-what-comes-back), and the page of the task says so.

## What it cannot do

- Sign in, upload, download, or agree to a page's own question box.
- Keep a live connection open, or run a service worker.
- Open a site that speaks only HTTP/2.
- List the controls inside a frame or a shadow root. A picture shows them.
- Tell every risky link from its words: the words it knows are mostly English.
  A site that changes something on a plain visit to an ordinary address would
  not be put to you.
- Start from the web app. Use the terminal or the API.
