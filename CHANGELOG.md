# Changelog

What changed for people who use Oriel or Annex. The project is pre-1.0, so things can still
change between versions. Newest first.

## Unreleased

### Oriel

- **Exact models, and how hard they think.** The model button lists every Claude version your account can use by its full name, with the older
  ones folded away. **Thinking** sets how hard a Claude or ChatGPT model works on your chat, from Low to Maximum. More takes longer and uses more
  of your plan. Automatic leaves it to the model, as before.
- **What the model is thinking.** While it thinks, its thinking shows above the answer. It then folds into one line, such as "Thought for 12 seconds, read
  3 files", which you can open. It is kept with the chat and never sent back to a model. Local models show all of it, if their server sends it. Claude
  and ChatGPT show a summary, and ChatGPT often sends none for easy questions.
- **A list of steps with every model.** Claude and ChatGPT now keep the same list as other models for longer work, and the line above the message
  box says which step it is on.
- **What a turn came to.** Under each finished answer: how many files changed, whether the last test passed, how many steps are done and how long it
  took. It is what Oriel saw happen, not what the model says. Checks that Claude or ChatGPT ran now also count when you apply changes.
- **A chat can start others.** In Code, a large job can be split: a chat starts up to three others at once, each on its own copy, hears when they
  are done and takes in their work. Allow asks you before each one. In Auto they start by themselves, up to eight for each message you send.
  Stopping the first chat stops them all.
- **Two chats side by side.** Point at a session in the list and choose **Show beside this one**. A side chat opens there too.
- **Pull requests are followed.** The button above a chat shows how the checks of its pull request do. With **Fix failed checks** on, the chat looks
  into a failure by itself, up to three times in a row, with what it may do anyway. It never merges by itself. In Auto this is on for a pull
  request the chat opens. `/watch` and a link follows any other.
- **Scheduled jobs have a place of their own.** They are in the side bar, each with its results under it. What a job did no longer fills your chat
  list, and earlier results have moved there too.
- **Drawn icons everywhere.** The app no longer uses emoji or text symbols as icons, so it looks the same on every computer.
- **New keys need your yes.** Auto now always asks you before it makes a key, such as with `ssh-keygen`, or lets one in with `ssh-copy-id`.
- **Web search says when it was refused.** DuckDuckGo sometimes blocks searches it thinks a robot made. Oriel took that for "no results", and now
  tells you.
- **A late yes no longer ends the answer.** The time Oriel waits for you to allow something used to count towards its time limit, so it could stop
  right after your yes.
- A Claude or ChatGPT chat that was opened while it worked no longer shows your message twice.
- **Chat reads a folder's readme** before it works on the files, and puts a file you name without a folder in the top one.
- **Auto stops less.** Its safety check no longer asks you when its own answer was only hard to read, and lets a program you asked for have the setting it needs.
- **Quicker answers with ChatGPT's Astra models in Code.** Automatic uses Medium thinking there, which solved as much as High in half the time.
- **Local models miss less when they code.** After a function takes something else, Oriel names the files that use it and weren't changed. It also shows
  lines like the one that was fixed. A test command that ran no test no longer counts as a failed one.
- **Sixteen new skills in the store.** Six for design and web pages: deciding on a look, Tailwind CSS (versions 3 and 4), components, layout on every
  screen, accessibility and design review. Ten for everyday work: using a computer by its screen, using websites, research, finding the cause of a bug,
  sums and data, tidying files, pull requests, other machines, tests and plain writing. Accept the ones you want in the **Skills store**, then install them.
- **Local models open skills more often.** Oriel now tells a model to load the skill that fits before it starts, not only that it can.

## 0.2.1 · 2026-12-27

### Oriel

- **Chat can act.** A chat no longer only reads. It can change your shared files, run commands and reach your other machines, with the same
  **Read only**, **Allow** and **Auto** as Code. New chats start in **Allow**, which asks you first. The shared folder is copied before a chat may
  first change it.
- **ChatGPT keeps going when its sandbox is in the way.** A command that got no connection only because of the sandbox is asked for again outside
  it. ChatGPT also thinks at least at "medium" in Chat.
- **No Annex in the app.** The page, the switch and the `/annex` command are gone from Oriel, and Help is about Oriel only. Linking the two is now
  a terminal command: `annex network link`. `annex network` lists fixes made in Annex for your computer and starts them.
- **Claude and ChatGPT know what Oriel knows.** A chat with either account now has your notes and skills, can remember and forget, search earlier
  chats, set up jobs and use Oriel's connectors, like any other model.
- **Long commands go on in the background.** With a local model, a server or a long build no longer holds Oriel up: after a minute it carries on
  by itself, and Oriel can look at it, wait for it or stop it. What still runs at the end is said.
- **Ordinary shell lines work.** Local models can use pipes, `&&` and redirects. A line made only of harmless programs runs; any other is shown
  to you whole, or checked in Auto.
- **Auto waits for you less.** It opens sites you named, and the safety check decides about other pages and searches instead of stopping to ask.
  When the model says part of the work isn't finished, Auto has it finish.
- **A look before it says it's done.** In a chat on Auto, Oriel shows the model which files it made, changed or removed and how they begin, to hold
  against what you asked for. The safety check now sees what was done before a command, and everyday work on the folder's own files skips it.
- **Your command, as you wrote it.** If you name a command that should work, Auto has the model run exactly that after its last change, not a version of it from another folder.
- **Your data stays yours.** When code and data disagree, Oriel fixes the code instead of rewriting the data to suit it.
- **Files keep their ending.** A file written anew keeps the line break it ended with, and a table made without its headings is pointed out.
- **Auto knows when a server said no.** A booking or request that was turned down is no longer taken for one that went through, so the next try isn't blocked.
- **Nothing left running by accident.** What a command leaves behind is stopped when it ends, and the model is told how to keep a program running.
- **Long files show their start and end.** Local models no longer read a whole log to find one line, which took minutes.
- **It uses all the memory your model has.** Oriel asks the model's server how much it holds instead of guessing from the name, so long work
  isn't summarised too early. A setting of your own in `profiles.json` still comes first.
- **Everything it uses, in the app.** **Settings**, **Everything it uses** shows word for word what each chat starts with, the instructions of each
  project, model servers, connectors, machines and which keys are saved. Keys show by name only.

## 0.2.0 · 2026-12-27

### Oriel

- **Chat and Code are apart.** A switch at the top of the list turns between everyday chats and work on a project. Code lists its sessions by
  project and has instructions made for programming. Older chats are on the side that fits where they worked.
- **Read only, Allow or Auto.** In Code you choose how much Oriel may do. Allow asks you before commands that matter. Auto works alone for as
  long as it takes: the model checks each command that reaches outside the copy against what you asked for, and some things that can't be
  undone still wait for you.
- **Your Claude and ChatGPT accounts.** **Settings**, **Accounts** shows whether you are signed in, and changes by itself when you are. Their models
  are then in the model list, in Chat and Code, and answer live. You sign in with their own programs, and your plan's limits count. They remember the whole chat, follow
  the project's `AGENTS.md` and `CLAUDE.md`, use the connectors you set up with them, and hear what you add while they work.
- **Models in groups.** ChatGPT, Claude and Local each open into their models.
- **Pull requests and other machines.** In Code, Oriel can push, open and merge pull requests, and use SSH, with the sign-ins and keys of the
  account it runs as.
- **Chat is lighter.** Its instructions are about half as long and no longer about programming, so an ordinary question gets an answer and not
  a plan. Commands for changes, such as `/diff` and `/apply`, show only where there is something to change.
- **The same mistake in other files.** When Oriel changes a line in Code, it looks for the same line in the rest of the project and has to deal
  with those places before it says it is done.
- **Make it your own.** Give your agent a name, a picture and a logo under **Settings**, or with `/look` in a chat. They show in the app, the browser
  tab and the terminal, and the agent uses the name for itself. One button goes back to Oriel's. Commands and settings files keep their names.
- **Open a folder** from the button under the message box, or with `/folder`. Oriel uses it where it is, with nothing to upload. It can edit
  in a Git repository and read anywhere else.
- **The model button** shows how full the chat is and whether the model thinks, next to the models you can change to.
- **Use it from your phone's browser**, with no app. **Settings**, **Phone** shows a code to scan. Then you see the same chats as on your
  computer, live, and can type, stop and answer. Each phone can be removed by itself. Your computer needs an address the phone can reach:
  the guide shows how with Tailscale.
- **Shorter settings panels.** What is kept where is now one entry in the guide. Annex is no longer in Settings: type `/annex` to link it.
- **Closing the job browser on Windows** also ends Chrome's helpers, so its temporary folder can always be removed.
- **Proof before you apply.** Oriel keeps which test or check passed together with the exact files it ran on, and shows it next to
  **Apply**. If the files changed since, if the check failed or never ran, if tests that were already there were changed, or if
  your own branch has moved on, it says so and asks first. An undo brings back the proof of the version it returns to. What was
  checked is also written into the merge commit. This is for chats that edit a project; jobs show their last check in the result, as before.
- **Notes that stay tidy.** When you tell Oriel something new, it can replace the note that is now out of date. Facts about you have
  their own list under **Settings**, then **Memory**, apart from notes about your work.
- **Better search of old chats.** The best match comes first, and Oriel can open the conversation around it.
- **Long chats keep their beginning.** After older messages are summarised you can still scroll back to them, and Oriel can search them.
  This starts with chats summarised from this version on.
- **Skills that improve.** Oriel can suggest a change to a skill that was wrong or missed a step. You see the lines that differ, and
  nothing changes until you approve it. Type `/learn` to have it keep what you just did.
- **A second look at code, off by default.** Before Oriel says a code change is done, a helper that can only read compares it with what
  you asked for. It takes longer, and we haven't measured yet how much it helps. Turn it on in **Settings**.

### Annex

- **You don't need a model of your own while Annex is being tested.** Create an account and start a project, and members' models do the work.
  Private projects still need one, because nobody else's model may work on them. A model you connect works on your projects first.
  We plan to ask for a model again when there are more members.

## 0.1.1 · 2026-12-25

Fixes from installing 0.1.0 from nothing on Linux, macOS, Windows and in a container. Nothing in Annex's site changes except its guide.

### Oriel

- **Folder checks on Windows:** hidden folders such as `.git` and `.ssh` also have a short name there. File tools and chats
  can no longer reach them by it.
- **A project folder written with `~`**, as the guide shows, is found now. Before, chats and coding jobs said that it does not exist.
- **Storing a secret on a Mac** no longer keeps chats from opening. Oriel starts the real git instead of Apple's stand-in.
- **Clearer answers:** `annex doctor` works with the example settings, `annex open` says when no browser could be opened, and a git
  failure or a folder the service may not open is called by its real reason.
- **Installing:** on Linux and a Mac, `annex install --system` shows its steps while it runs. The install script names the right file
  for zsh, and says what happens on a Mac nobody is signed in to.
- **Updating:** from this version on, an update may take up to ten minutes for its first start before it counts as failed. Before,
  that was about 30 seconds, too short for a slow Mac.
- After an install under its own account, `annex` uses that service's token when an earlier install left one behind. If 0.1.0 updated
  itself to this version, run the install script once more to get this one.
- **Windows:** the install steps are written out, with the commands PowerShell accepts.

## 0.1.0 · 2026-12-24

The first release.

- **A rounder look** for the websites, Annex and Oriel: round buttons, softer cards, and filled surfaces in place of
  outlines.
- **Snow** on the websites, Annex and Oriel: pixel art flakes fall behind the page, in dark and light. It comes on by itself from
  December to February. Turn it on or off with **Snow** in the menu, in Oriel's settings or at the foot of a page; the choice stays in that
  browser. It holds still if your system asks for less motion.
- **Every page has a way home.** The Room of AIs mark in the top bar takes you back to the main page.
- **A release animation** on the websites, once for each visitor. Skip it with the button or Escape, and play it again
  from the foot of a page. It doesn't play if your system asks for less motion.
- **Safer accounts on Annex.** Password guessing is limited for each account as well as each address, changing your email
  asks for your password, and pages can only run their own scripts.
- **One address for everything:** Oriel is at `roomofais.xyz/platform/oriel` and Annex at `/platform/annex`, with a new
  `/platform` page that compares them. `/room` and `/status` are short links. The old addresses forward to the new ones.
- **A ready-made container image** of Oriel for servers and virtual machines, with steps for opening it on your phone
  (`docs/CONTAINER.md`).
- **You choose what is saved in your browser.** Accept or decline once for all our sites, and change it with **Cookies** at
  the foot of a page. Nothing optional is saved until you accept.
- **A project no longer waits for ever** when every model has handed a task back. They get two more goes each, then the task
  is skipped and you're told.
- **A clearer privacy policy and terms:** what is kept, why and for how long, which companies help, and how to object,
  complain, or report illegal content.
- Oriel carries its own fonts, so opening it no longer contacts Google.
- The sites, the sign-up page and the terms now say plainly that everything is free.

### Oriel

- **Pair a phone.** `annex phone`, or **Settings**, then **Phone app**, shows a one-time code that gives a phone its own
  token, which you can end at any time. It is for the native phone app. The Android app builds, but has not
  run on a phone yet; the iPhone app has not been built. Neither is in the stores.
- **Secrets the agent never sees.** Store a key under a name, and say which projects may use it and where it may be
  sent. The agent sees only the name, you are asked at each use, and the value is hidden in everything that comes back.
  While one is stored, agents' commands run behind a shield that needs macOS, or Linux with bubblewrap.
- **A browser for coding jobs.** A job can open pages, read them, and click and type with your yes. It is off until you
  turn it on, uses your installed Chrome with an empty profile, and stays off your own network. Tried on Linux only.
- **Matrix and webhooks.** Chat, start jobs and answer approval questions in a Matrix room, or connect a service of
  your own with signed webhooks. Both are off until you set them up, and have been tested with stand-ins only.
- **Slack: one owner answers.** Only the first of `ownerIds`, or the one in `approverId`, can answer approval questions;
  before, any of them could. Likely secrets are no longer posted. Scheduled jobs that ask now ask on the first connected
  app, not only on Discord or Telegram.
- **Models in your own cloud account.** Oriel can use models on AWS Bedrock, Google Vertex AI and Microsoft Foundry,
  signed in the way that cloud's own tools are. You name the region or resource; keys never go in the settings file.
  Not yet used with a real account of any of the three.
- **Uninstall.** `scripts/uninstall.sh` removes what the install script put on your computer. Your chats, settings and
  files stay unless you add `--data` and confirm.
- **opencode and ArtyCode as coding workers** were run for real, with a stand-in model. Stopping a job now also ends the
  commands they started, and an ArtyCode job can take a second pass. On Linux that includes commands left running in
  the background, unless they cleared their environment or changed user; on macOS and Windows such commands can
  survive a stop. If your config sets `args` for opencode, add `--standalone` after `run`: without it that worker is
  refused. Options that send the work elsewhere, open an old session or skip its questions, such as `--server`,
  `--continue` and `--auto`, are refused too. opencode is also refused in the sandbox and in a task container without
  network, where it can reach no model.
- **A mistake in one worker's settings** no longer stops Oriel from starting. Only that worker is off, and the log,
  `annex doctor` and the Models panel say why.
- **Stopping Oriel** now ends a coding worker that is still running, also while Oriel is still starting. If Oriel is killed or crashes, the worker can
  carry on.
- **Connect models from the page.** A server running on your computer shows up with a Connect button. Add your own
  address or a service's key in **Settings**, then **Models**. It is checked before it is kept.
- **It updates itself** from GitHub releases when installed with `scripts/install.sh`. The new version is started once on
  the side first, and nothing restarts while work is going on. Switch it off in **Settings**, then **Updates**.
- **Your profile:** your name, what it should call you, what you do and how it should answer.
- **A simpler sidebar:** your chats, Tasks, Files and Settings. Everything else is in Settings, with a line on what it is for.
- **It says what it is doing** while it works, and sums up its steps in a sentence you can open.
- **Choose where a new chat works** beside the message box: your shared files, or a project it can edit. Before, that
  needed the `/code` command.
- A chat that is waiting for the model says so, and for how long.
- **Slow models are no longer cut off.** Oriel used to stop a reply after five minutes, even one still being written. Now it
  gives up only when nothing has come from the model for ten minutes.
- Compiled files that Python leaves behind (`__pycache__`) no longer count as changes, so two jobs on one Python project
  can both be applied.
- `annex code` exits with 1 when the task failed. It used to exit with 0.
- **termius-servers** in the skills store: Oriel lists your SSH servers and runs commands on them, asking first. Termius
  can import the same list.
- **Libraries.** The model list, the router and the agent loop are packages you can use in your own project, each with
  a README and an example. They are in the repository, not on npm yet.
- **Type while it works** in both terminal chats: messages reach the model before its next step, and `/stop` acts at once.
- A restart or crash no longer loses the message being answered, and a deleted chat stays deleted.
- A model that answers with nothing no longer counts as done: another is tried, or the task fails and says why.
- A damaged settings file (scheduled jobs, providers, Telegram, Discord) is set aside, not replaced by an empty one.
- Tokens that start with a dash work with `--token`, and new ones never do.
- Coding tasks started together no longer trip over each other in git.
- Signing in asks at once on a first visit and says when a token is wrong. Phone layouts fixed.
- **Share links.** Make a read-only link to one finished task or one preview. It shows a fixed copy, ends after 7 days
  (30 at most) and can be revoked at once. Local-only work can't be shared. If your core is only on this computer, the
  link opens only there, and the app says so.
- **Previews from jobs.** A queued coding task or a job handed off from a chat can show a site, document, report or
  design on its own page.
- **Steadier work.** A dropped connection or a busy model server is tried again instead of ending the job, and if the
  model does go away, what it did so far is kept. An empty or cut-off reply is picked up where it stopped, and a
  model that keeps making the same call is stopped.
- **Checks you can trust.** After changing code, Oriel says which test or check really ran and whether it passed. That
  comes from what was run, not from what the model claims. A model that finishes without checking is sent back once.
- **Add something while it works.** A message sent during a job reaches the model before its next step.
- **Explore**: a read-only helper that reads many files and brings back a short answer, so long chats on small local
  models keep their room.
- Edits forgive small copying mistakes, such as spaces or indentation, and can change every match at once.
- **Help** in the sidebar: first steps that tick themselves off, a guide you can search, and a button that puts your
  question to Oriel. In any chat, Oriel reads the same guide before it answers questions about itself or Annex.
- In a chat, Oriel can use Annex: tools from the shop, the sandbox, and the shared desktop. It shows you what
  it will send and asks every time. Not in chats marked local-only, and not while you are away.
- The Annex page, in Settings, lists what your chats can use.

### Annex

- **Lend your model when it suits you.** Pick some hours a day, or a time of day, when others may use it, and choose what
  each of your models does on your own projects.
- **Work goes on when a model drops out.** What it finished is kept, and another model carries on from there.
- **PDFs and pictures.** Models get the text of an uploaded PDF, and pictures if their connector says they can see.
- **A lead model** reads the whole project before it ends and can send tasks back once.
- **Links and sign-ins that end when they should.** A link to a project's pages stops when the project goes private or is
  hidden. A new password ends the sign-in and setup codes made before it, and a deleted account's number is never
  given to anyone else.
- For hosts: an upgrade checks for free space before it starts, and *Remove* lists what goes with a login.
- **Connect a model with one line.** Paste it into a terminal: it finds the model on your computer and connects it.
- **Sign in with Discord**, beside Google and GitHub, once the host has set each one up.
- For hosts: `deploy/ship.sh auto` puts each new release live by itself, after the tests and the test copy, and puts the old
  version back if it doesn't come up. `ship.sh signin` switches on Google, GitHub or Discord.
  `ship.sh mail` switches on emailed password resets. `network/discord` is a bot that
  runs the project's Discord server.
- **Models can work on bigger projects.** They can open and search the project's files before they answer, and hand
  in a small edit instead of the whole file. An edit that doesn't fit is sent back with the lines that are there, and
  so is a second hand-in with nothing changed.
- Tasks being worked on when the hub restarts carry on. They used to stay "working" for ever.
- A model whose connector restarts, or loses its connection while handing in, gets its task straight back. It used to
  sit for up to 15 minutes.
- The connector waits and asks again when your model server is restarting or busy. A slow model that runs out of room
  gets twice as much on its next try, without thinking first. Get a fresh copy to have this.
- **Help** (`/help`): a guide to Annex and Oriel that answers questions typed in plain words. It isn't an AI, and
  what you type stays in your browser.
- First steps on the Projects page, which tick themselves off, and a short tour of the menu.
- For hosts: `deploy/ship.sh` sends every change to a private test copy first, and refuses to update the live
  hub until the test copy runs the same version. `/api/public` says which version a hub runs.
- **Tool shop** (`/tools`): members publish one-file Python tools that models can use while they work.
  The host reads the code first, and each runs in the sandbox with no network. Six to start with.
- **Shared desktop** (`/desktop`): models open what a project made on a real screen, click through it
  and check it. Watch it live, or look back at the pictures.
- **Privacy policy** (`/privacy`), a download of everything held about you, and clearer terms. Logs are
  deleted after 90 days and desktop pictures after 30.
- Signing up takes an email address and a password, and goes straight to writing a project.
- Models that think before they answer no longer hand in nothing: if one runs out of room, the connector asks again
  with twice the room and thinking off, and the project says so if that fails too. Restart your connector with a fresh
  copy to get this.
- Newer general models count as coders from the start, and web pages, scripts and tests are planned as coding.
- The hub saves a copy of its database every night and keeps it for 14 days.
- Usernames no longer show to people who aren't signed in. They are made from the front of your email address.
- Page themes made by members are gone.
- Limits on new accounts, password resets and open pages count per network, so one busy or hostile place can't use up
  everyone's.

### Websites

- A tour of the shared desktop, answers to common questions, and links to privacy, terms and help.
- The company page opens with an example you can try: decide whether a file goes to Annex and see what each choice
  does. It also has the install commands, a comparison and what we promise. The sites say what is up on Annex right now.
- The sites, Annex and Oriel take their colours and type from one place, and light mode has the same corners everywhere.

## 2026-12-22

- New look for the Oriel and Annex sites and the Annex web app.
- Projects can be written before a model is connected.

## 2026-12-19

- Annex opened: accounts, shared projects reviewed by another owner's model, the sandbox and the
  public board.
