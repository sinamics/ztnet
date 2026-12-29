# What the Claude review looks for

Rules for the automatic review in `.github/workflows/claude-review.yml`. `AGENTS.md` describes the code and its rules: read its Rules section, and report code that breaks one of them.

The review is public, and ZTNET runs in production in many places. Say what is wrong and how to fix it. For a security problem, leave out the steps to abuse it, and don't write in the summary that a change closes a security hole.

## Report

Everything that goes wrong because of this pull request, or that it leaves wrong in the code it changes. Most serious first:

1. **Access to someone else's data.**
   - A procedure, REST route or socket event that takes a network, member, organization, user, webhook, token or invitation id and doesn't check it against the caller: a missing `checkNetworkAccess`, `checkNetworkConfigAccess`, `checkMemberUpdateAccess`, `checkUserOrganizationRole` or `adminRoleProtectedRoute`, or a role that is too low.
   - An id that is checked in one query and used in another without the network or organization it belongs to, or an `organizationId` from the client that is trusted instead of the one in the database.
   - A check that comes after the write, the log line, the webhook or the call to the controller. The same action allowed over REST but refused in the web UI, or the other way round.
   - A live update or notification that reaches more people than those who may see it.
2. **Login, sessions and tokens.** An account that is disabled, expired, or must still change its password or set up two factor, and gets in anyway. A session, API token, reset link or invitation that works after it should have ended, for more uses, or for another purpose than it was made for. A public endpoint without a rate limit.
3. **Secrets and what the server can be made to do.** Password hashes, two factor secrets, API tokens, the controller secret or SMTP passwords in a response, log, error or file others can read. A URL a user can type in that is requested without `ssrfGuard.ts`. User input that ends up in a shell command, a file path, raw SQL or an email template. A workflow that gives secrets to code from a pull request.
4. **Lost data.** A migration that drops or rewrites what users have, fails on rows that already exist, locks out a downgrade, or edits a migration already on `main`. A backup that leaves something out, a restore that stops halfway, a delete that cascades further than intended or removes from the database what is still on the controller.
5. **Wrong network or member settings.**
   - The controller and the database left with different answers: one is written and the other fails, or a sync overwrites what the user just changed.
   - A device that is authorized without anyone asking for it, or that keeps its access after it was deauthorized, stashed or deleted.
   - Routes, IP assignment, DNS, flow rules, tags or capabilities that are dropped, merged wrongly or sent as a whole when only one part changed.
   - A failed controller call that is shown as a success. ZeroTier Central and the local controller mixed up: they have different fields and credentials.
6. **Crashes and hangs.** An unhandled rejection that stops the server, one user or one unreachable controller that blocks everyone else, a sync, timer or socket that is never stopped, a query for every member of a large network, memory that grows over days.
7. **Install and upgrade.** A change to the Dockerfile, `docker-compose.yml`, `init-db.sh` or an environment variable that breaks an existing install on its next update. `install.ztnet/bash` runs as root on users' servers, and is live as soon as it is on `main`.
8. **Ordinary bugs.** Wrong logic, race conditions, an effect or listener that isn't cleaned up, a tRPC query that isn't refreshed after a change, a REST response that no longer matches its documentation in `docs/docs/Rest Api`, text for users that isn't translated.
9. **Odd behaviour.** What a user would call wrong or confusing: a control that is hidden, covered or cut off, a button the user's role can't use, a state that stays after it should be gone, a message that says something else than what happened, a setting that has no effect, a case the author's description promises but the code doesn't do.
10. **Missing tests.** New logic with branches, parsing, sums or timing that no test covers, a change about access without a test for the rejected case, and a test that would still pass if the code were broken. Name the case to test. One finding for each piece of logic, not one for each function.

## Sure or maybe

Mark every finding:

- **sure**: you followed the code and can name the input, state or order of events that makes it fail.
- **maybe**: it looks wrong and the failure is realistic, but it depends on something you couldn't check here, such as timing, what the controller answers, or a library's behaviour. Say what it depends on.

Report both. A maybe costs the author a minute, a missed bug reaches a user. Leave a maybe out only when you looked and found the code that prevents it.

## Where the bugs usually are

Go through this list for each changed piece of code before you finish:

- Two things at once: a switch, disconnect, unmount, retry or second click while a call is waiting. An old answer that overwrites a newer one. A check and the action it guards with something in between.
- The second one: another user, organization, network, member or tab that shares the same record, id, room or cache.
- After it fails: a flag that was cleared before the work succeeded, a half-written file, a retry that never happens, a wait without a limit.
- The edges: empty, zero, none, negative, the first and the last, the largest value of the type, a missing field, a user without a group or organization, a member that never came online, IPv6 next to IPv4.
- The other places: every other caller, the tRPC and the REST version, personal and organization networks, local and Central, every install method, screen size and theme that needs the same change. Search for them.
- What was there before: something the old code did that the new code no longer does.

## Leave out

- Style, naming, formatting, and "consider" or "might be nicer" remarks.
- Problems in code this pull request doesn't touch, unless the change makes them reachable.
- Anything Biome, the type check or the existing tests in CI already catch, such as a missing translation key.
