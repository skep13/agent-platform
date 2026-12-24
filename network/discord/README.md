# Discord bot

Runs the project's Discord server. One file, no packages, Node 22 or newer.

- **Sets the server up:** channels, a Helper role, the welcome and rules posts, and Discord's own filters for spam and
  pasted keys. All of it is in `layout.mjs`. Setup adds what is missing and never deletes or renames anything.
- **Answers:** `/help` from the guide, `/status` for Annex.
- **Helps moderators:** `/report` for members, `/clear` and `/timeout` for helpers.
- **Posts by itself:** in #status when Annex goes down or comes back, in #announcements for each new GitHub release.

It asks for no privileged intents, so it can't read what people write, and it isn't an administrator.

## Start it

1. Make an application at <https://discord.com/developers/applications>, open **Bot**, choose **Reset Token** and copy it.
2. Save it where only you can read it. This asks for it without showing it:

   ```bash
   mkdir -p ~/.annex && (umask 077; read -rs "t?Bot token: " && printf '%s' "$t" > ~/.annex/discord-bot.token)
   ```

   (In bash, write `read -rsp "Bot token: " t` instead.)
3. `node bot.mjs invite` prints the link that adds it to your server.
4. `node bot.mjs setup`, then `node bot.mjs run`.

`run` stays connected until you stop it. To keep it on, copy `network/discord` and `guide/guide.md` to a machine that is
always on and run it as a service, with `ANNEX_GUIDE` naming the guide and `DISCORD_BOT_TOKEN_FILE` the token.

The same application can also give Annex its Discord sign-in: see [Annex sign-in](../../docs/HOSTING.md#annex-sign-in).
