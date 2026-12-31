# Gmail newsletter fallback

## Plan and boundaries

The home reader already prepares the newest 100 articles and can display an Essence without saving the temporary source. Reuse that path for a matching newsletter in an existing Gmail account. Keep the single feed, the current reading mode and the paired browser protocol. The label is a deliberate selection of permitted newsletters. This fallback does not subscribe to publications, import correspondence or create a second copy of an article.

1. Connect a personal Google Desktop client on the Windows home PC. Bind a read-only grant to the existing installation and the exact user label **Reading Box**. Use a temporary loopback callback and Windows user encryption. No public listener, client secrets in the reader, additional service or paid provider.
2. Limit fallback requests to labelled messages, recheck membership, ignore conversations, links and attachments. Match an edition by headline plus publication evidence. Do not guess at ambiguous matches or use a headline, an access notice or a short teaser as evidence.
3. Use the existing local Qwen worker and checks. Keep the source in memory for one attempt. Save only a labelled paraphrase for the current edition. Preserve existing readings, publisher restrictions and warnings.
4. Validate with fictional Gmail responses and local model fixtures including a changed label, changed edition, competing work, rejection, restart and a cached browser read. Check the Windows consent flow independently on the deployment machine.

Google's read-only scope can read the mailbox. The fallback label is enforced by this application, not by the Google permission. Treat the grant and downloaded client file as private. A label applied to an entire conversation may select several messages. Choose individual newsletters and use narrowly scoped sender filters.

## Connect once on the home PC

This is optional. With no connection the service makes no Gmail requests. Use the existing Windows account and the same data directory as the running home installation. Follow the normal Windows backup, staging and rollback procedure before changing the live release. Only the home collector and its browser clients need this feature. A laptop using its own replica keeps its existing behaviour.

1. In Gmail, create the exact top-level label **Reading Box** if missing. Leave it empty during connection. After setup, label an individual complete newsletter whose text you may use. To automate future selection, [create a Gmail filter](https://support.google.com/mail/answer/6579) for the exact newsletter sender, narrow it by publication if needed, and select **Apply the label**. Check the matching messages first. Leave unrelated mail, sign-in messages, receipts and personal correspondence out.
2. For single-account use, create a new [Personal mode project and Desktop client](https://console.cloud.google.com/auth/overview/personal). Only the account that creates the project can authorise it. Enable the [Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com) in that project with the standard free quota. Keep billing off. Use a dedicated client and the single Gmail read-only scope. Download the Desktop JSON outside the release and the library. Never paste that file, a code or a token into chat. No service account, billing or public web endpoint is needed.
3. From the installed release in PowerShell with Node 24, set `READING_BOX_DATA_DIR` in this shell to the active feeds directory if customised. Run the following, replacing the path with the downloaded file's location.

```powershell
npm.cmd run gmail -- connect "C:\private\desktop-client.json"
npm.cmd run gmail -- status
```

Choose the correct Gmail account in the browser. Review the [read-only permission](https://developers.google.com/workspace/gmail/api/auth/scopes) before accepting. The callback listens only on a random loopback port during sign-in. The client and refresh grant are protected with Windows DPAPI in the current user's local application data under Reading Box/private-gmail. A copy of the database in another directory cannot use the grant. Keep the original download private.

Google limits refresh tokens for an external [Testing project](https://developers.google.com/identity/protocols/oauth2#expiration) using this scope to seven days. [Personal mode](https://support.google.com/cloud/answer/15544987?hl=en) removes that limit without publishing the app. The project type is permanent. An existing Testing project cannot be converted in place. Revocation and other token expiry rules still apply.

For an existing connection use `npm.cmd run gmail -- replace "C:\private\desktop-client.json"` with the new Desktop client. Choose the original account. The command verifies the exact label identifier, a new refresh exchange and the encrypted round trip before replacing the active grant. It checks for concurrent changes and leaves an encrypted .previous file outside the library for recovery. Verify `status` before and after a service restart. If needed, stop the collector and restore the matching previous encrypted file using the same Windows user and installation. Disconnect removes the active file only. Protect rollback copies until retired and revoke obsolete grants in Google when no longer needed.

## How to verify

- Keep local Qwen enabled with continuous preparation active and unpaused. Close the reading tabs and leave the home service running. It checks after 15 seconds and then every two minutes after a pass. The fallback contacts Gmail only for eligible gaps where the ordinary worker has stopped on the current revision. A full latest-100 window needs no fallback access.
- An empty list of matching messages can return HTTP 204. The worker waits for the next scheduled check without reading a message or requesting an Essence. A missing label or an access error still needs attention.
- Label an eligible newsletter, then check the existing article for **From email**. The floating update control can reveal it in an open feed. Reopen offline after syncing. The original article and its permissions stay unchanged. Existing cached Essences, including ones with warnings, take precedence. No mail-based passage links, paid inference or automated clicks.
- Each pass considers up to 100 labelled messages from the last 30 days, checks up to 20 new sets of headers and saves at most one Essence. It expects a mailing-list header, a matching subject within seven days of the article and either a matching publication sender or a direct article URL. Tracking redirects are never followed. Very short messages, oversized mail, replies, attachments, apparent teasers and conflicting notices are skipped. A digest or a changed headline might have no match. The fallback cannot use an unlabelled message. It requires an existing matching article.
- A feed response marked no-store remains uncached. On subsequent ordinary feed delivery, the service can record just the article ID and revision for a possible independent newsletter match. Explicit restrictions still take precedence. Only the final paraphrase and its review status go to the home library and its paired browsers. No email body, sender, Gmail message ID or authentication material is saved to the library or sent to the laptop replica.
- If a grant expires or the label is renamed, deleted or replaced, the mail check stops processing. Normal feeds keep running. Check `npm.cmd run gmail -- status`. Disconnect with `npm.cmd run gmail -- disconnect` and revoke the project under [Google account connections](https://myaccount.google.com/connections). Disconnecting or removing a label stops future use. Existing Essences remain. Reconnect deliberately to switch accounts or label identities.

## Optional automatic Substack subscriptions

Plan. Reuse the home service, Windows grant and normal feed collector. First validate publication identity with fictional message headers, then exercise the real subscription path including redirects, manual removal, restart and cancellation. Keep the paired protocol unchanged. Test on Windows with a new subscription after a verified backup.

This separate opt-in checks Gmail **outside the Reading Box label** for new Substack mail. It uses only message metadata. Newsletter bodies for Essence recovery remain label-only. No extra Google scope, Substack password, session cookie, private API or paid subscription is needed.

Run in the active home release using the same Windows account and data directory as above.

```powershell
npm.cmd run gmail -- substack-on
npm.cmd run gmail -- status
npm.cmd run gmail -- substack-off
```

Use the last command only to disable discovery. Enabling starts now. The collector checks every five minutes even with a full inbox or no browser. It looks back up to seven days after downtime, at most 500 recent matching messages. A welcome message or regular newsletter must have matching Substack sender and list identity, unsubscribe information and Gmail authentication. Existing newsletters arriving after activation can add their publications too. Email-disabled subscriptions, custom senders, follows, delayed mail or publications without a usable public feed can be missed. Add those manually.

The worker builds a public RSS address from the publication slug and ignores email links. Normal feed checks, limits and synchronisation apply. Removing a feed in Reading Box keeps it removed. Unsubscribing on Substack does not delete anything here. Turning discovery off, disconnecting or replacing the grant stops discovery and keeps existing feeds. Re-enable after grant replacement. Check for the new publication under Subscriptions. A successful Gmail status check alone does not prove feed delivery.
